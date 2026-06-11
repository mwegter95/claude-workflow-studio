// runner.mjs - live run via the Claude Agent SDK.
//
// Streams the real workflow's thinking, text, and tool calls as cockpit events,
// maps subagent activity to graph nodes (heuristic, via the Task tool), and
// routes tool permissions through the PermissionGate.
//
// The SDK is imported lazily so mock mode and `npm install --omit=optional`
// never require the native binary.

import path from "node:path";

const SUBAGENT_NODES = new Set([
  "intake", "planner", "researcher", "demo-builder",
  "media-capture", "proposal-writer", "evaluator",
]);

export async function runLive({ emit, gate, overlay, workflowDir, prompt, signal, mergeOverlay }) {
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
  emit({ type: "run:started", runId });
  emit({ type: "node:enter", nodeId: "orchestrator", label: "Orchestrator" });
  emit({
    type: "log",
    channel: "system",
    nodeId: "orchestrator",
    text: "Models -> " + (modelSummary?.length ? modelSummary.join(", ") : "Claude Code defaults"),
  });

  // Node stack: streamed deltas are attributed to the top node.
  const stack = ["orchestrator"];
  const top = () => stack[stack.length - 1];
  const taskNodeByToolId = new Map(); // Task tool_use id -> subagent node

  const options = {
    cwd: workflowDir,
    settingSources: ["project"], // load the existing .claude agents + slash command + CLAUDE.md
    includePartialMessages: true, // stream thinking/text deltas
    canUseTool: gate.canUseTool, // the auto-accept-unless-dangerous gate
    ...(model ? { model } : {}), // top-level model from the Orchestrator node
    ...(Object.keys(agents).length ? { agents } : {}),
    ...(appendSystemPrompt ? { appendSystemPrompt } : {}),
    abortController: toAbortController(signal),
  };

  try {
    const stream = query({ prompt, options });
    for await (const msg of stream) {
      if (signal?.aborted) break;
      route(msg, { emit, stack, top, taskNodeByToolId });
    }
    emit({ type: "node:exit", nodeId: "orchestrator", status: "ok" });
    emit({ type: "run:finished", runId, status: signal?.aborted ? "aborted" : "completed" });
  } catch (e) {
    emit({ type: "error", message: String(e?.message || e) });
    emit({ type: "run:finished", runId, status: "error" });
  } finally {
    gate.denyAllPending("Run ended.");
  }
}

function toAbortController(signal) {
  const ac = new AbortController();
  if (signal) signal.addEventListener("abort", () => ac.abort(), { once: true });
  return ac;
}

function route(msg, ctx) {
  const { emit, stack, taskNodeByToolId } = ctx;

  if (msg.type === "stream_event") {
    const ev = msg.event;
    if (ev?.type === "content_block_delta") {
      const d = ev.delta || {};
      if (d.type === "thinking_delta" && d.thinking) {
        emit({ type: "log", channel: "thinking", nodeId: ctx.top(), text: d.thinking });
      } else if (d.type === "text_delta" && d.text) {
        emit({ type: "log", channel: "text", nodeId: ctx.top(), text: d.text });
      }
    }
    return;
  }

  if (msg.type === "assistant") {
    for (const block of msg.message?.content || []) {
      if (block.type === "tool_use") {
        if (block.name === "Task") {
          const node = subagentNodeFrom(block.input);
          if (node) {
            taskNodeByToolId.set(block.id, node);
            stack.push(node);
            emit({ type: "edge:active", from: ctx.stack[ctx.stack.length - 2] || "orchestrator", to: node });
            emit({ type: "node:enter", nodeId: node, label: node });
          }
        } else {
          emit({ type: "tool:use", nodeId: ctx.top(), toolId: block.id, name: block.name, input: block.input });
        }
      } else if (block.type === "text" && block.text?.trim()) {
        emit({ type: "log", channel: "text", nodeId: ctx.top(), text: block.text });
      } else if (block.type === "thinking" && block.thinking?.trim()) {
        emit({ type: "log", channel: "thinking", nodeId: ctx.top(), text: block.thinking });
      }
    }
    if (msg.message?.usage) {
      const us = msg.message.usage;
      emit({
        type: "usage",
        nodeId: ctx.top(),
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
        const node = taskNodeByToolId.get(block.tool_use_id);
        if (node) {
          taskNodeByToolId.delete(block.tool_use_id);
          const idx = stack.lastIndexOf(node);
          if (idx > 0) stack.splice(idx, 1);
          emit({ type: "node:exit", nodeId: node, status: block.is_error ? "error" : "ok" });
        } else {
          emit({
            type: "tool:result",
            nodeId: ctx.top(),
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

function subagentNodeFrom(input) {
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
