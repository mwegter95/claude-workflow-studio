// index.mjs - Express + WebSocket server for Claude Workflow Studio.
//
// Responsibilities:
//   - serve overlay load/save (REST)
//   - accept a WS connection per client; relay run events out and control in
//   - own one active run at a time (mock or live), wired to the PermissionGate

import express from "express";
import { WebSocketServer } from "ws";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { PermissionGate } from "./permission.mjs";
import { mergeOverlay } from "./overlay-merge.mjs";
import { runMock } from "./mock-runner.mjs";
import { runLive } from "./runner.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const workflowDir = path.resolve(repoRoot, "..", "upwork-agentic-workflow");
const overlaysDir = path.join(repoRoot, "overlays");
const PORT = process.env.PORT || 5174;
const MOCK = !!process.env.MOCK;

if (!existsSync(overlaysDir)) mkdirSync(overlaysDir, { recursive: true });

// Last-run manifest so a run can be resumed after a credit limit / restart.
const runsDir = path.join(repoRoot, "runs");
if (!existsSync(runsDir)) mkdirSync(runsDir, { recursive: true });
const lastRunFile = path.join(runsDir, "last.json");
function safeJson(s) { try { return JSON.parse(s); } catch { return null; } }
let lastRun = existsSync(lastRunFile) ? safeJson(readFileSync(lastRunFile, "utf8")) : null;
let curRunMeta = null;
function persistLastRun() {
  if (!curRunMeta) return;
  try {
    writeFileSync(lastRunFile, JSON.stringify(curRunMeta, null, 2));
    lastRun = { ...curRunMeta };
  } catch {}
}

const app = express();
app.use(express.json({ limit: "2mb" }));

app.get("/api/health", (_req, res) =>
  res.json({ ok: true, mode: MOCK ? "mock" : "live", workflowDir })
);

app.get("/api/overlay/:name", (req, res) => {
  const name = sanitize(req.params.name);
  const file = path.join(overlaysDir, `${name}.json`);
  if (!existsSync(file)) return res.status(404).json({ error: "not found" });
  res.json(JSON.parse(readFileSync(file, "utf8")));
});

app.post("/api/overlay/:name", (req, res) => {
  const name = sanitize(req.params.name);
  writeFileSync(path.join(overlaysDir, `${name}.json`), JSON.stringify(req.body, null, 2));
  res.json({ ok: true });
});

// Serve the built UI in production (after `npm run build`).
const dist = path.join(repoRoot, "web", "dist");
if (existsSync(dist)) app.use(express.static(dist));

const server = createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

// ── Server-level run state ──────────────────────────────────────────────────
// The run lives on the server, not on a single socket, so a browser refresh
// re-attaches to it instead of killing it. A run ends only on run:stop or when
// it finishes. Events are buffered and replayed to any (re)connecting client.
const sockets = new Set();
let active = null; // { gate, abort }
let eventLog = []; // buffered events for the current / most-recent run
const EVENT_CAP = 6000;

function broadcast(obj) {
  eventLog.push(obj);
  if (eventLog.length > EVENT_CAP) eventLog = eventLog.slice(-EVENT_CAP);
  if (curRunMeta) {
    if (obj.type === "run:meta" && obj.sessionId) {
      curRunMeta.sessionId = obj.sessionId;
      persistLastRun();
    } else if (obj.type === "run:finished") {
      curRunMeta.status = obj.status;
      if (obj.sessionId) curRunMeta.sessionId = obj.sessionId;
      persistLastRun();
    }
  }
  const data = JSON.stringify(obj);
  for (const ws of sockets) if (ws.readyState === ws.OPEN) ws.send(data);
}

async function startRun(overlay, prompt, resume) {
  if (active) {
    broadcast({ type: "error", message: "A run is already in progress." });
    return;
  }
  eventLog = []; // fresh buffer for this run
  curRunMeta = { sessionId: resume || null, prompt, overlay, status: "running", startedAt: Date.now() };
  persistLastRun(); // persist prompt+overlay up front so we can resume even if it dies
  const abort = new AbortController();
  const gate = new PermissionGate({ emit: broadcast, baseDir: repoRoot });
  active = { gate, abort };
  // Raw message trace for debugging attribution (runs/live-debug.jsonl).
  const debugFile = path.join(runsDir, "live-debug.jsonl");
  try { writeFileSync(debugFile, ""); } catch {}
  const debug = (line) => { try { appendFileSync(debugFile, JSON.stringify(line) + "\n"); } catch {} };
  try {
    if (MOCK) {
      await runMock({ emit: broadcast, gate, overlay, signal: abort.signal });
    } else {
      await runLive({ emit: broadcast, gate, overlay, workflowDir, prompt, signal: abort.signal, mergeOverlay, resume, debug });
    }
  } catch (e) {
    broadcast({ type: "error", message: String(e?.message || e) });
    broadcast({ type: "run:finished", runId: "n/a", status: "error" });
  } finally {
    active = null;
  }
}

wss.on("connection", (ws) => {
  sockets.add(ws);
  ws.send(JSON.stringify({ type: "hello", mode: MOCK ? "mock" : "live", workflowDir, running: !!active, resumable: !!lastRun }));
  // Replay the current / most-recent run so a refreshed page rebuilds its state
  // (graph highlight, logs, usage, pending approvals) without spending tokens.
  if (eventLog.length) {
    ws.send(JSON.stringify({ type: "replay", running: !!active, events: eventLog }));
  }

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === "run:start") {
      const overlay = msg.overlay || loadDefaultOverlay();
      const prompt = msg.prompt || "/upwork-proposal";
      startRun(overlay, prompt); // not awaited: the run outlives this socket
    } else if (msg.type === "run:resume") {
      if (active) return;
      if (!lastRun) {
        ws.send(JSON.stringify({ type: "error", message: "No previous run to resume." }));
        return;
      }
      startRun(
        msg.overlay || lastRun.overlay || loadDefaultOverlay(),
        msg.prompt || lastRun.prompt || "/upwork-proposal",
        lastRun.sessionId || undefined
      );
    } else if (msg.type === "run:stop") {
      if (active) {
        active.abort.abort();
        active.gate.denyAllPending("Run stopped by user.");
      }
    } else if (msg.type === "approval:decision") {
      if (active) active.gate.resolveApproval(msg.approvalId, msg.decision, msg.note);
    }
  });

  ws.on("close", () => {
    sockets.delete(ws);
    // Intentionally do NOT stop the run on disconnect; only run:stop ends it.
  });
});

function loadDefaultOverlay() {
  const file = path.join(overlaysDir, "default.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { nodes: [], edges: [] };
}

function sanitize(name) {
  return String(name).replace(/[^a-z0-9_-]/gi, "").slice(0, 64) || "default";
}

server.listen(PORT, () => {
  console.log(`[cws] server on :${PORT}  mode=${MOCK ? "MOCK" : "LIVE"}`);
  console.log(`[cws] workflow dir: ${workflowDir}`);
});
