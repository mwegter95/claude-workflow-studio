// index.mjs - Express + WebSocket server for Claude Workflow Studio.
//
// Responsibilities:
//   - serve overlay load/save (REST)
//   - accept a WS connection per client; relay run events out and control in
//   - own one active run at a time (mock or live), wired to the PermissionGate

import express from "express";
import { WebSocketServer } from "ws";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { PermissionGate } from "./permission.mjs";
import { loadBaseAgents } from "./overlay-merge.mjs";
import { runGraph } from "./engine.mjs";
import { mockNode } from "./node-mock.mjs";
import { makeLiveNode } from "./node-live.mjs";
import { makeInterjectionHub } from "./interject.mjs";

function slugify(s) {
  let t = String(s || "").replace(/^\/upwork-proposal/i, "").trim().split("\n")[0].toLowerCase();
  // Drop common filler lead-ins so the run name isn't "looking-for-a-developer...".
  t = t.replace(/^(looking for|seeking|need|i need|hiring|wanted|want to hire|we need|build|create|develop|please|help)\b[\s:_-]*/i, "");
  t = t.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const words = t.split("-").filter(Boolean).slice(0, 5).join("-");
  return words.slice(0, 40) || "proposal-run";
}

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

// Per-run records: a manifest + the full event stream, so a run survives a
// crash / credit limit and can be browsed and resumed later.
const recordsDir = path.join(runsDir, "records");
if (!existsSync(recordsDir)) mkdirSync(recordsDir, { recursive: true });
let curRec = null; // { dir, eventsPath, manifest }
function recDirFor(slug) {
  const safe = String(slug || "run").replace(/[^a-z0-9_-]/gi, "-").slice(0, 64) || "run";
  return path.join(recordsDir, safe);
}
function writeManifest(rec) {
  try { writeFileSync(path.join(rec.dir, "manifest.json"), JSON.stringify(rec.manifest, null, 2)); } catch {}
}

// Build a compact tail of a prior run's event log: the LAST slice of activity
// (assistant text, tool calls, step markers), most recent at the bottom. Used by
// "Run from … + include logs" so the re-run step can see where work left off
// without ingesting the whole (huge) log. Capped by char budget, not all events.
function buildLogTail(eventsPath, { maxChars = 3500 } = {}) {
  let lines;
  try { lines = readFileSync(eventsPath, "utf8").split("\n").filter(Boolean); } catch { return null; }
  if (!lines.length) return null;
  const kept = [];
  let total = 0;
  for (let i = lines.length - 1; i >= 0 && total < maxChars; i--) {
    const ev = safeJson(lines[i]);
    if (!ev) continue;
    let s = null, marker = false;
    if (ev.type === "log" && ev.text && (ev.channel === "text" || ev.channel === "system")) s = ev.text;
    else if (ev.type === "tool:use" && ev.name) { s = `[tool] ${ev.name}`; marker = true; }
    else if (ev.type === "node:enter") { s = `=== ${ev.label || ev.nodeId} ===`; marker = true; }
    else continue;
    kept.push({ s, marker });
    total += s.length;
  }
  if (!kept.length) return null;
  kept.reverse();
  let out = "";
  for (const k of kept) out += k.marker ? `\n${k.s}\n` : k.s;
  return out.trim().slice(-maxChars) || null;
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

// List saved runs (most recent first) for the Load run picker.
app.get("/api/runs", (_req, res) => {
  try {
    const dirs = existsSync(recordsDir) ? readdirSync(recordsDir) : [];
    const runs = dirs
      .map((d) => {
        try {
          const m = JSON.parse(readFileSync(path.join(recordsDir, d, "manifest.json"), "utf8"));
          return { slug: m.slug, status: m.status, mode: m.mode, startedAt: m.startedAt, finishedAt: m.finishedAt };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
    res.json({ runs });
  } catch {
    res.json({ runs: [] });
  }
});

// List saved layouts (overlay names) for the studio's layout picker.
app.get("/api/overlays", (_req, res) => {
  try {
    const names = readdirSync(overlaysDir).filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, "")).sort();
    res.json({ overlays: names.length ? names : ["default"] });
  } catch {
    res.json({ overlays: ["default"] });
  }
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
  const data = JSON.stringify(obj);
  if (curRec) {
    try { appendFileSync(curRec.eventsPath, data + "\n"); } catch {}
    if (obj.type === "run:finished") {
      curRec.manifest.status = obj.status;
      curRec.manifest.finishedAt = Date.now();
      if (obj.sessionId) curRec.manifest.sessionId = obj.sessionId;
      writeManifest(curRec);
      persistLastRun();
    } else if (obj.type === "run:meta" && obj.sessionId) {
      curRec.manifest.sessionId = obj.sessionId;
      writeManifest(curRec);
      persistLastRun();
    }
  }
  for (const ws of sockets) if (ws.readyState === ws.OPEN) ws.send(data);
}

async function startRun(overlay, prompt, resume, runDirOverride, mock = MOCK, featureLevel, improve = false, runFrom = null, includeLogs = false) {
  if (active) {
    broadcast({ type: "error", message: "A run is already in progress." });
    return;
  }
  const useMock = !!mock; // per-run choice (UI toggle); env only sets the default
  eventLog = []; // fresh buffer for this run
  const slug = (resume || improve) && lastRun?.slug ? lastRun.slug : slugify(prompt) || "proposal-run";
  // Live writes real artifacts into the workflow's run dir; mock uses scratch.
  const runDir = runDirOverride || (useMock ? path.join(runsDir, "mock-" + slug) : path.join(workflowDir, "upwork-runs", slug));
  try { mkdirSync(runDir, { recursive: true }); } catch {}

  // Per-run record (manifest + appended events) for Load run / resume.
  const dir = recDirFor(slug);
  try { mkdirSync(dir, { recursive: true }); } catch {}
  const manifest = {
    slug, prompt, overlay, mode: useMock ? "mock" : "live", runDir,
    featureLevel: typeof featureLevel === "number" ? featureLevel : 7,
    improve: !!improve,
    status: "running", startedAt: Date.now(), finishedAt: null,
    sessionId: typeof resume === "string" ? resume : null,
  };
  const eventsPath = path.join(dir, "events.jsonl");
  // "Run from … + include logs": snapshot the prior run's log and build a short
  // tail BEFORE we truncate events.jsonl for this fresh run, so the run-from step
  // can see where work left off. The full prior log is preserved alongside.
  let logTail = null, prevLogPath = null;
  if (runFrom && includeLogs && existsSync(eventsPath)) {
    prevLogPath = path.join(dir, "events.prev.jsonl");
    try { copyFileSync(eventsPath, prevLogPath); } catch { prevLogPath = null; }
    logTail = buildLogTail(eventsPath);
  }
  try { writeFileSync(eventsPath, ""); } catch {}
  curRec = { dir, eventsPath, manifest };
  writeManifest(curRec);
  curRunMeta = manifest;
  persistLastRun(); // persist up front so we can resume even if the run dies

  const abort = new AbortController();
  const gate = new PermissionGate({ emit: broadcast, baseDir: repoRoot });
  // Live runs can receive mid-run interjections (typed into the Logs panel) that
  // are delivered to whichever node is running. Mock runs are canned, so they
  // get no hub.
  const interjections = useMock ? null : makeInterjectionHub(broadcast);
  active = { gate, abort, interject: interjections ? (t) => interjections.push(t) : null };

  const runNode = useMock ? mockNode : makeLiveNode({ workflowDir, agentBodies: loadBaseAgents(workflowDir) });
  // Skip any node whose output already exists — for BOTH Run and Resume in live
  // mode. This makes re-running a finished/loaded run a no-op (the incident: Run
  // re-fired the whole Opus pipeline). Improve must NOT skip (it versions outputs
  // and re-runs intentionally); mock never skips (no cost, demos the full flow).
  const skip = (!useMock && !improve)
    ? (_node, outPath) => { try { return existsSync(outPath); } catch { return false; } }
    : undefined;

  try {
    await runGraph({ overlay, emit: broadcast, gate, signal: abort.signal, runNode, prompt, runDir, skip, featureLevel: manifest.featureLevel, improve: !!improve, runFrom: runFrom || null, includeLogs: !!includeLogs, logTail, logPath: prevLogPath, interjections });
  } catch (e) {
    broadcast({ type: "error", message: String(e?.message || e) });
    broadcast({ type: "run:finished", runId: "n/a", status: "error" });
  } finally {
    active = null;
    if (curRec && curRec.manifest.status === "running") {
      curRec.manifest.status = "stopped";
      curRec.manifest.finishedAt = Date.now();
      writeManifest(curRec);
    }
    curRec = null;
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
      startRun(overlay, prompt, undefined, undefined, typeof msg.mock === "boolean" ? msg.mock : MOCK, typeof msg.featureLevel === "number" ? msg.featureLevel : 7);
    } else if (msg.type === "run:improve") {
      if (active) return;
      if (!lastRun) {
        ws.send(JSON.stringify({ type: "error", message: "No base run to improve. Run or load one first." }));
        return;
      }
      // Reuse the base run's dir + overlay; re-run the agents incrementally with
      // the new requirements (msg.prompt), writing versioned outputs (id2.out).
      startRun(
        msg.overlay || lastRun.overlay || loadDefaultOverlay(),
        msg.prompt || "(no improvement notes given)",
        false,
        lastRun.runDir,
        typeof msg.mock === "boolean" ? msg.mock : lastRun.mode === "mock",
        typeof msg.featureLevel === "number" ? msg.featureLevel : (typeof lastRun.featureLevel === "number" ? lastRun.featureLevel : 7),
        true
      );
    } else if (msg.type === "run:from") {
      // Re-run from a chosen step forward, even if it (and later steps) already
      // finished. Reuses the run's dir; upstream cached outputs are kept.
      if (active) return;
      if (!lastRun) {
        ws.send(JSON.stringify({ type: "error", message: "No run loaded. Load or run one first, then Run from a step." }));
        return;
      }
      if (!msg.fromNode) {
        ws.send(JSON.stringify({ type: "error", message: "Pick a step to run from." }));
        return;
      }
      startRun(
        msg.overlay || lastRun.overlay || loadDefaultOverlay(),
        msg.prompt || lastRun.prompt || "/upwork-proposal",
        true,
        lastRun.runDir,
        typeof msg.mock === "boolean" ? msg.mock : lastRun.mode === "mock",
        typeof msg.featureLevel === "number" ? msg.featureLevel : (typeof lastRun.featureLevel === "number" ? lastRun.featureLevel : 7),
        false,
        String(msg.fromNode),
        !!msg.includeLogs
      );
    } else if (msg.type === "run:resume") {
      if (active) return;
      if (!lastRun) {
        ws.send(JSON.stringify({ type: "error", message: "No previous run to resume." }));
        return;
      }
      if (lastRun.status === "completed") {
        ws.send(JSON.stringify({ type: "error", message: "That run already completed — nothing to resume (resuming would re-run trailing steps and spend usage). Use Run for a fresh pass, or Improve to revise it." }));
        return;
      }
      startRun(
        msg.overlay || lastRun.overlay || loadDefaultOverlay(),
        msg.prompt || lastRun.prompt || "/upwork-proposal",
        true,
        lastRun.runDir,
        typeof msg.mock === "boolean" ? msg.mock : lastRun.mode === "mock",
        typeof msg.featureLevel === "number" ? msg.featureLevel : (typeof lastRun.featureLevel === "number" ? lastRun.featureLevel : 7)
      );
    } else if (msg.type === "run:load") {
      const slug = sanitize(msg.slug || "");
      try {
        const dir = recDirFor(slug);
        const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8"));
        let events = [];
        try {
          events = readFileSync(path.join(dir, "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
        } catch {}
        if (events.length > 5000) events = events.slice(-5000);
        lastRun = manifest;
        curRunMeta = manifest;
        persistLastRun();
        ws.send(JSON.stringify({ type: "load", overlay: manifest.overlay, events, slug: manifest.slug, status: manifest.status }));
      } catch {
        ws.send(JSON.stringify({ type: "error", message: "Could not load run: " + slug }));
      }
    } else if (msg.type === "run:interject") {
      if (active && active.interject) active.interject(msg.text);
      else ws.send(JSON.stringify({ type: "error", message: "No live run is active to interject into." }));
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
