// index.mjs - Express + WebSocket server for Claude Workflow Studio.
//
// Responsibilities:
//   - serve overlay load/save (REST)
//   - accept a WS connection per client; relay run events out and control in
//   - own one active run at a time (mock or live), wired to the PermissionGate

import express from "express";
import { WebSocketServer } from "ws";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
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

wss.on("connection", (ws) => {
  let active = null; // { gate, abort }

  const send = (obj) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
  };

  send({ type: "hello", mode: MOCK ? "mock" : "live", workflowDir });

  ws.on("message", async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === "run:start") {
      if (active) return send({ type: "error", message: "A run is already in progress." });
      const abort = new AbortController();
      const gate = new PermissionGate({ emit: send, baseDir: repoRoot });
      active = { gate, abort };
      const overlay = msg.overlay || loadDefaultOverlay();
      const prompt = msg.prompt || "/upwork-proposal";

      const finish = () => {
        active = null;
      };

      try {
        if (MOCK) {
          await runMock({ emit: send, gate, overlay, signal: abort.signal });
        } else {
          await runLive({
            emit: send,
            gate,
            overlay,
            workflowDir,
            prompt,
            signal: abort.signal,
            mergeOverlay,
          });
        }
      } catch (e) {
        send({ type: "error", message: String(e?.message || e) });
        send({ type: "run:finished", runId: "n/a", status: "error" });
      } finally {
        finish();
      }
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
    if (active) {
      active.abort.abort();
      active.gate.denyAllPending("Client disconnected.");
      active = null;
    }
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
