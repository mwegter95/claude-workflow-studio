// runner.mjs - live run via the Claude Agent SDK.
//
// Attributes every streamed message to the right graph node. Subagents run while
// the main thread is blocked, so any message between an Agent/Task dispatch and
// its tool_result belongs to that subagent. We track that with a dispatch stack
// (robust even when `parent_tool_use_id` is null on older sessions) and still
// prefer `parent_tool_use_id` when the SDK provides it (handles parallel agents).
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

export async function runLive({ emit, gate, overlay, workflowDir, prompt, signal, mergeOverlay, resume, debug }) {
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
    debug,
    subagentByToolId: new Map(), // spawn tool_use id -> subagent node (for parent_tool_use_id)
    stack: [],                   // [{ id, node }] active dispatches, innermost last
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
      trace(msg, ctx);
      route(msg, ctx);
    }
    // Close out any subagents still marked active.
    for (const { node } of ctx.stack) emit({ type: "node:exit", nodeId: node, status: "ok" });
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

// One compact line per raw SDK message, written to runs/live-debug.jsonl, so we
// can confirm exactly what the session sends (message type, parent id, tools).
function trace(msg, ctx) {
  if (!ctx.debug) return;
  const tools = [];
  let sub = null;
  if (msg.type === "assistant") {
    for (const b of msg.message?.content || []) {
      if (b.type === "tool_use") {
        tools.push(b.name);
        if (SPAWN_TOOLS.has(b.name)) sub = b.input?.subagent_type || b.input?.subagentType || "?";
      }
    }
  }
  ctx.debug({
    type: msg.type,
    parent: msg.parent_tool_use_id ?? null,
    tools,
    sub,
    stack: ctx.stack.map((s) => s.node),
  });
}

// Which graph node does this message belong to?
function nodeFor(msg, ctx) {
  const p = msg?.parent_tool_use_id;
  if (p && ctx.subagentByToolId.has(p)) return ctx.subagentByToolId.get(p);
  if (ctx.stack.length) return ctx.stack[ctx.stack.length - 1].node; // active dispatch
  return "orchestrator";
}

function enterSubagent(block, parentNode, ctx) {
  const sub = subNode(block.input);
  if (!sub) return false;
  ctx.subagentByToolId.set(block.id, sub);
  ctx.stack.push({ id: block.id, node: sub });
  ctx.emit({ type: "edge:active", from: parentNode, to: sub });
  ctx.emit({ type: "node:enter", nodeId: sub, label: sub });
  return true;
}

function exitSubagent(toolUseId, isError, ctx) {
  if (!ctx.subagentByToolId.has(toolUseId)) return false;
  const sub = ctx.subagentByToolId.get(toolUseId);
  ctx.subagentByToolId.delete(toolUseId);
  const i = ctx.stack.findIndex((s) => s.id === toolUseId);
  if (i >= 0) ctx.stack.splice(i, 1);
  ctx.emit({ type: "node:exit", nodeId: sub, status: isError ? "error" : "ok" });
  ctx.emit({ type: "edge:active", from: sub, to: "orchestrator" });
  return true;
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
    const node = nodeFor(msg, ctx); // node BEFORE any new dispatch in this message
    for (const block of msg.message?.content || []) {
      if (block.type === "tool_use") {
        if (SPAWN_TOOLS.has(block.name) && enterSubagent(block, node, ctx)) {
          // handled as a subagent dispatch
        } else {
          emit({ type: "tool:use", nodeId: nodeFor(msg, ctx), toolId: block.id, name: block.name, input: block.input });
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
    for (const block of msg.message?.content || []) {
      if (block.type === "tool_result") {
        if (!exitSubagent(block.tool_use_id, block.is_error, ctx)) {
          emit({
            type: "tool:result",
            nodeId: nodeFor(msg, ctx),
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
