// runner.mjs - live run via the Claude Agent SDK.
//
// Streams thinking/text/tool calls as cockpit events and attributes each one to
// the right graph node using `parent_tool_use_id` (every SDK message carries it;
// it is the id of the spawning subagent tool call, or null for the main session).
// Permissions go through the PermissionGate, and the session id is captured so a
// run can be resumed later.
//
// The SDK is imported lazily so mock mode and `npm install --omit=optional`
// never require the native binary.

const SUBAGENT_NODES = new Set([
  "intake", "planner", "researcher", "demo-builder",
  "media-capture", "proposal-writer", "evaluator",
]);
// The subagent-spawning tool is "Task" in Claude Code and "Agent" in the SDK
// docs; accept either so attribution does not depend on the name.
const SPAWN_TOOLS = new Set(["Task", "Agent"]);

export async function runLive({ emit, gate, overlay, workflowDir, prompt, signal, mergeOverlay, resume }) {
  let query;
  try {
    ({ query } = await import("@anthropic-ai/claude-agent-sdk"));
  } catch (e) {
    emit({
      type: "error",
      message:
        "Claude Agent SDK not installed. Run `npm install` (it includes the SDK), " +
        "or use mock mode with `npm run dev:mock`. (" + e.message + ")",
    });
    emit({ type: "run:finished", runId: "n/a", status: "error" });
    return;
  }

  const { agents, appendSystemPrompt, model, modelSummary } = mergeOverlay(overlay, workflowDir);
  const runId = "live-" + Date.now();
  emit({ type: "run:started", runId, resumed: !!resume });
  emit({ type: "node:enter", nodeId: "orchestrator", label: "Orchestrator" });
  emit({
    type: "log",
    channel: "system",
    nodeId: "orchestrator",
    text: (resume ? "Resuming session. " : "") +
      "Models -> " + (modelSummary?.length ? modelSummary.join(", ") : "Claude Code defaults"),
  });

  const ctx = {
    emit,
    subagentByToolId: new Map(), // spawn tool_use id -> subagent node
    openSubagents: new Set(),    // subagent nodes currently running
    meta: { sessionId: null },
  };

  const options = {
    cwd: workflowDir,
    settingSources: ["project"], // load the existing .claude agents + slash command + CLAUDE.md
    includePartialMessages: true, // stream thinking/text deltas
    canUseTool: gate.canUseTool, // the auto-accept-unless-dangerous gate
    ...(model ? { model } : {}), // top-level model from the Orchestrator node
    ...(resume ? { resume } : {}), // continue a previous session
    ...(Object.keys(agents).length ? { agents } : {}),
    ...(appendSystemPrompt ? { appendSystemPrompt } : {}),
    abortController: toAbortController(signal),
  };

  try {
    const stream = query({ prompt, options });
    for await (const msg of stream) {
      if (signal?.aborted) break;
      captureSession(msg, ctx);
      route(msg, ctx);
    }
    for (const n of ctx.openSubagents) emit({ type: "node:exit", nodeId: n, status: "ok" });
    emit({ type: "node:exit", nodeId: "orchestrator", status: "ok" });
    emit({ type: "run:finished", runId, status: signal?.aborted ? "aborted" : "completed", sessionId: ctx.meta.sessionId });
  } catch (e) {
    emit({ type: "error", message: String(e?.message || e) });
    emit({ type: "run:finished", runId, status: "error", sessionId: ctx.meta.sessionId });
  } finally {
    gate.denyAllPending("Run ended.");
  }
}

function toAbortController(signal) {
  const ac = new AbortController();
  if (signal) signal.addEventListener("abort", () => ac.abort(), { once: true });
  return ac;
}

function captureSession(msg, ctx) {
  if (msg && typeof msg.session_id === "string" && !ctx.meta.sessionId) {
    ctx.meta.sessionId = msg.session_id;
    ctx.emit({ type: "run:meta", sessionId: msg.session_id });
  }
}

// Which graph node does this message belong to?
function nodeFor(msg, ctx) {
  const p = msg?.parent_tool_use_id;
  if (p && ctx.subagentByToolId.has(p)) return ctx.subagentByToolId.get(p);
  return "orchestrator";
}

function route(msg, ctx) {
  const { emit } = ctx;

  if (msg.type === "stream_event") {
    const ev = msg.event;
    if (ev?.type === "content_block_delta") {
      const d = ev.delta || {};
      const node = nodeFor(msg, ctx);
      if (d.type === "thinking_delta" && d.thinking) {
        emit({ type: "log", channel: "thinking", nodeId: node, text: d.thinking });
      } else if (d.type === "text_delta" && d.text) {
        emit({ type: "log", channel: "text", nodeId: node, text: d.text });
      }
    }
    return;
  }

  if (msg.type === "assistant") {
    const node = nodeFor(msg, ctx);
    for (const block of msg.message?.content || []) {
      if (block.type === "tool_use") {
        const sub = SPAWN_TOOLS.has(block.name) ? subNode(block.input) : null;
        if (sub) {
          ctx.subagentByToolId.set(block.id, sub);
          if (!ctx.openSubagents.has(sub)) {
            ctx.openSubagents.add(sub);
            emit({ type: "edge:active", from: node, to: sub });
            emit({ type: "node:enter", nodeId: sub, label: sub });
          }
        } else {
          emit({ type: "tool:use", nodeId: node, toolId: block.id, name: block.name, input: block.input });
        }
      } else if (block.type === "text" && block.text?.trim()) {
        emit({ type: "log", channel: "text", nodeId: node, text: block.text });
      } else if (block.type === "thinking" && block.thinking?.trim()) {
        emit({ type: "log", channel: "thinking", nodeId: node, text: block.thinking });
      }
    }
    if (msg.message?.usage) {
      const us = msg.message.usage;
      emit({
        type: "usage",
        nodeId: node,
        input: us.input_tokens || 0,
        output: us.output_tokens || 0,
        cacheRead: us.cache_read_input_tokens || 0,
        cacheCreation: us.cache_creation_input_tokens || 0,
      });
    }
    return;
  }

  if (msg.type === "user") {
    const node = nodeFor(msg, ctx);
    for (const block of msg.message?.content || []) {
      if (block.type === "tool_result") {
        if (ctx.subagentByToolId.has(block.tool_use_id)) {
          const sub = ctx.subagentByToolId.get(block.tool_use_id);
          ctx.subagentByToolId.delete(block.tool_use_id);
          ctx.openSubagents.delete(sub);
          emit({ type: "node:exit", nodeId: sub, status: block.is_error ? "error" : "ok" });
          emit({ type: "edge:active", from: sub, to: "orchestrator" });
        } else {
          emit({
            type: "tool:result",
            nodeId: node,
            toolId: block.tool_use_id,
            isError: !!block.is_error,
            preview: previewOf(block.content),
          });
        }
      }
    }
    return;
  }

  if (msg.type === "result") {
    const us = msg.usage || {};
    emit({
      type: "usage:total",
      input: us.input_tokens || 0,
      output: us.output_tokens || 0,
      costUsd: typeof msg.total_cost_usd === "number" ? Number(msg.total_cost_usd.toFixed(4)) : undefined,
    });
    emit({ type: "log", channel: "system", nodeId: "orchestrator", text: "Run result received." });
  }
}

function subNode(input) {
  const t = (input?.subagent_type || input?.subagentType || "").toLowerCase();
  return SUBAGENT_NODES.has(t) ? t : null;
}

function previewOf(content) {
  if (typeof content === "string") return content.slice(0, 240);
  if (Array.isArray(content)) {
    return content.map((c) => (c?.text ? c.text : "")).join(" ").slice(0, 240);
  }
  return "";
}
