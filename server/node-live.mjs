// node-live.mjs - runs one graph node as a focused Claude Agent SDK query.
//
// Because each node is its own query, attribution is exact: every log, tool
// call, and token belongs to that node (no subagent guessing). The node's
// .claude agent body becomes its system prompt; it is told its input files and
// where to write its output. eval/gate/reflection nodes end their output with a
// VERDICT line that drives conditional routing.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { outPathFor } from "./engine.mjs";

const COND = new Set(["eval", "gate", "reflection", "supervisor"]);
// Only a bare input/start node is a pass-through. The orchestrator now runs a
// real startup-planning query (see .claude/agents/orchestrator.md).
const START = new Set(["input", "start"]);
// Hard per-node turn cap so a single agent can't run an unbounded tool-use loop
// and quietly burn usage. Override the default with LIVE_MAX_TURNS; the
// build-heavy agents (lots of file edits / web searches) get a higher cap so they
// don't hit "max turns" mid-build. Per-node `maxTurns` in the overlay wins.
const MAX_TURNS = Number(process.env.LIVE_MAX_TURNS) || 40;
const HEAVY_AGENTS = new Set(["researcher", "demo-builder", "deploy-test", "image-analyzer", "image-fixer", "image-eval"]);
const HEAVY_MAX_TURNS = Number(process.env.LIVE_MAX_TURNS_HEAVY) || 100;
const turnsFor = (node) =>
  Number(node.maxTurns) || ((HEAVY_AGENTS.has(node.agent) || HEAVY_AGENTS.has(node.id)) ? HEAVY_MAX_TURNS : MAX_TURNS);

// Programmatic (zero-token) check for gate/eval nodes that declare a `check` in
// the overlay. Runs a deterministic predicate instead of an LLM query. Two types:
//   { type: "script", cmd, timeoutMs? }  — shell cmd, cwd = workflow dir, env has
//     RUN_DIR + INPUT_FILES; exit 0 => pass, nonzero => fail.
//   { type: "regex", pattern, flags?, path?, pass? } — tests the pattern against
//     the node's input files (or a ${runDir}-substituted `path`); match => pass
//     (set pass: "no-match" to invert).
// Convention: design checks so PASS = run the guarded work. On any check error we
// pass through (do the work) — the safe direction.
function runCheck(check, { inputs, runDir, workflowDir }) {
  const sub = (s) => String(s || "").replaceAll("${runDir}", runDir);
  try {
    if (check.type === "script") {
      const r = spawnSync(sub(check.cmd), {
        shell: true, cwd: workflowDir, timeout: Number(check.timeoutMs) || 30000,
        env: { ...process.env, RUN_DIR: runDir, INPUT_FILES: inputs.join(":") },
        encoding: "utf8",
      });
      const verdict = r.status === 0 ? "pass" : "fail";
      const detail = [`$ ${check.cmd} (exit ${r.status})`, (r.stdout || "").trim(), (r.stderr || "").trim()].filter(Boolean).join("\n");
      return { verdict, summary: `exit ${r.status}`, detail };
    }
    if (check.type === "regex") {
      const files = check.path ? [sub(check.path)] : inputs;
      const text = files.map((p) => { try { return readFileSync(p, "utf8"); } catch { return ""; } }).join("\n");
      const matched = new RegExp(check.pattern, check.flags || "im").test(text);
      const verdict = (check.pass === "no-match" ? !matched : matched) ? "pass" : "fail";
      return { verdict, summary: `/${check.pattern}/ ${matched ? "matched" : "no match"}`, detail: `regex check: /${check.pattern}/ against ${files.join(", ")} => ${matched ? "matched" : "no match"}` };
    }
    return { verdict: "pass", summary: `unknown check type "${check.type}" — passing through`, detail: `unknown check type "${check.type}" — passing through` };
  } catch (e) {
    const m = String(e?.message || e);
    return { verdict: "pass", summary: "check errored — passing through: " + m, detail: "check errored — passing through (safe default): " + m };
  }
}

function abortFrom(signal) {
  const ac = new AbortController();
  if (signal) signal.addEventListener("abort", () => ac.abort(), { once: true });
  return ac;
}

export function makeLiveNode({ workflowDir, agentBodies }) {
  let query;
  return async function liveNode(node, { inputs, runDir, outPath: outPathArg, improve, emit, gate, signal, prompt, featureLevel, injectedNote, nodeIds, logContext, interjectSink }) {
    const id = node.id;
    const outPath = outPathArg || outPathFor(id, runDir);
    const isSupervisor = node.kind === "supervisor";

    if (START.has(node.kind)) {
      try { writeFileSync(outPath, prompt || ""); } catch {}
      emit({ type: "log", channel: "system", nodeId: id, text: "Input ready." });
      return { verdict: "pass", outPath };
    }

    // The prompt-optimizer is an expensive (opus) AND side-effecting step — it
    // edits agent prompts and commits. Never fire its query when there is nothing
    // to optimize: this saves usage and prevents stray commits. Writing a marker
    // output also lets resume skip it instead of retrying it on every run.
    if (node.agent === "prompt-optimizer") {
      let hasWork = false;
      try {
        const imp = `${runDir}/improvements.md`;
        hasWork = existsSync(imp) && readFileSync(imp, "utf8").trim().length > 0;
      } catch {}
      if (!hasWork) {
        try { if (!existsSync(outPath)) writeFileSync(outPath, "(no improvements.md to apply; optimizer skipped)\n"); } catch {}
        emit({ type: "log", channel: "system", nodeId: id, text: "prompt-optimizer skipped: no improvements.md to apply (no query spent)." });
        return { verdict: "pass", outPath };
      }
    }
    if (node.kind === "end") {
      emit({ type: "log", channel: "system", nodeId: id, text: "Reached end." });
      return { verdict: "pass" };
    }

    // Programmatic gate: a conditional node with a `check` decides the route
    // deterministically — no LLM query, zero tokens.
    if (node.check && COND.has(node.kind)) {
      const res = runCheck(node.check, { inputs, runDir, workflowDir });
      try { writeFileSync(outPath, `${res.detail}\n\nVERDICT: ${res.verdict}\n`); } catch {}
      emit({ type: "log", channel: "system", nodeId: id, text: `check gate (${node.check.type}): ${res.verdict} — ${res.summary} (no query spent)` });
      return { verdict: res.verdict, outPath };
    }

    if (!query) {
      try {
        ({ query } = await import("@anthropic-ai/claude-agent-sdk"));
      } catch (e) {
        emit({ type: "error", message: "Claude Agent SDK not installed. Run `npm install`, or use mock mode. (" + e.message + ")" });
        return { verdict: "fail", error: true };
      }
    }

    const base = agentBodies[node.agent] || {};
    const agentBody = base.prompt || `You are the "${node.label || id}" step of a modular workflow.`;
    const resolvedModel =
      node.model && node.model !== "inherit" ? node.model
        : base.model && base.model !== "inherit" ? base.model
          : undefined;
    const isCond = COND.has(node.kind);

    const note = (node.note || "").trim();
    const fl = typeof featureLevel === "number" ? featureLevel : 7;
    // Only the steps that scale ambition (or judge it) need the feature-richness
    // spiel; deploy/capture/writer steps don't — one less paragraph each.
    const FEATURE_AGENTS = new Set(["orchestrator", "planner", "demo-builder"]);
    const wantsFeatureLevel = isCond || FEATURE_AGENTS.has(node.agent);
    const userPrompt = [
      `You are the "${node.label || id}" step in a modular workflow graph${node.agent ? ` (agent role: ${node.agent})` : ""}.`,
      inputs.length
        ? `Your upstream inputs are these files (read what you need):\n${inputs.map((p) => `- ${p}`).join("\n")}`
        : `There are no upstream input files; work from the request below.`,
      improve
        ? `IMPROVE PASS — the prior run already produced everything (the inputs above are its latest versions; the original brief lives in those artifacts). Do NOT rebuild from scratch. The user's NEW improvement requirements for THIS pass:\n${prompt || "(none)"}\nApply the SMALLEST change that satisfies them: read the existing artifact and its "## handoff" block, Edit files in place (never rewrite a whole file for a small change), and only redo work the new requirements actually touch. If this step is unaffected, write one line saying so and pass through. Be extremely token-frugal — no re-exploration, no restating context, no regenerating unchanged content.`
        : `The original request / posting:\n${prompt || "(none)"}`,
      logContext && logContext.tail
        ? `RESUMING WITH PRIOR-RUN CONTEXT — you are being re-run from this step, and the previous run already made some progress. Below is the TAIL of that run's log (most recent activity at the bottom) so you can orient where work left off and what was already done:\n\n${logContext.tail}\n\nUse this ONLY to orient where to pick up; it is the last slice of the log, not the whole story. Do not assume anything beyond it — gather the rest of your context as you go from your input files and the repo. The full prior log is at ${logContext.path} if you genuinely need to look further back, but read only the little you need (it is long, so reading it all would waste context).`
        : "",
      wantsFeatureLevel
        ? `Target feature richness: ${fl} out of 10. Scale the app's scope, number of real working features, and polish to match. 10 = a genuinely full-featured, production-quality app with several working features; 5 = a solid focused app; 1 = a minimal prototype. Build to this level.`
        : "",
      injectedNote ? `Updated direction from the CEO (incorporate this — it is why you are running again): ${injectedNote}` : "",
      note && !isCond ? `Extra instructions for THIS step (set in the studio) — follow them: ${note}` : "",
      `Write your step's output to: ${outPath}`,
      `Do ONLY this step. Do not perform other steps of the pipeline, and do not spawn subagents or use the Task/Agent tool — a separate workflow engine runs the next step after you. When your output file is written, stop.`,
      `Be token-efficient: ultra-concise, high-density, no preamble, filler, or narration of what you are about to do. To change a file, edit only the changed lines (use Edit; never rewrite a whole file for a small change). Read each upstream input's "## handoff" block first and open the full file only if you need more. Do not echo file contents back in your messages.`,
      isCond
        ? ""
        : `End your output file with a short "## handoff" block (4 to 6 bullets: produced / decisions / next needs / risks) so the next step can act on it without re-reading everything.`,
      `Self-improvement: only if you hit something concrete worth fixing next run, append up to 3 one-line suggestions to "${runDir}/improvements.md" under "### ${id}", tagged [adherence], [tokens], or [reuse]. Otherwise write nothing there.`,
      isCond
        ? [
            `You are a CHECK node${isSupervisor ? " acting as the CEO / supervising partner" : ""}. Actually verify the upstream output(s) — run whatever tools you need (build, tests, scripts); do not assume.`,
            note
              ? `Your review criteria (use these):\n${note}`
              : `No explicit criteria were given, so review rigorously for this point: is the work correct, and does it match the target feature richness (${fl}/10) and the brief? State what you checked.`,
            isSupervisor && nodeIds && nodeIds.length
              ? `If a fix genuinely needs an EARLIER step redone (e.g. the plan is too thin for ${fl}/10, or research missed something), you may delegate: add a line "REDIRECT: <stepId>" and a line "NOTE: <exactly what to change>". The engine re-runs that one step with your note, then resumes here. Use this sparingly, only for a real course-correction. Valid stepIds: ${nodeIds.join(", ")}.`
              : "",
            `List any problems, then end your output file with exactly one line: "VERDICT: pass" or "VERDICT: fail".`,
          ].filter(Boolean).join("\n")
        : "",
    ].filter(Boolean).join("\n\n");

    // Each node runs exactly one step. The engine is the only dispatcher, so a
    // node must never spawn subagents (strip Task/Agent). Always allow Read/Write
    // so the node can read inputs and write its output.
    const toolset = Array.from(new Set(["Read", "Write", ...(node.tools || [])])).filter((t) => t !== "Task" && t !== "Agent");
    const options = {
      cwd: workflowDir,
      settingSources: ["project"],
      includePartialMessages: true,
      canUseTool: gate.canUseTool,
      allowedTools: toolset,
      maxTurns: turnsFor(node),
      ...(resolvedModel ? { model: resolvedModel } : {}),
      appendSystemPrompt: agentBody,
      abortController: abortFrom(signal),
    };

    try {
      if (interjectSink) {
        // Streaming-input mode: yield the step's instruction prompt first, then
        // deliver any human interjections as additional user messages. When one
        // arrives while the agent is mid-turn we call interrupt() so it stops the
        // current turn and picks the interjection up immediately, then continues
        // its task with the new input. We close the mailbox once every expected
        // turn (the initial one plus one per interjection) has completed, which
        // ends the node.
        const sink = interjectSink;
        const inputGen = (async function* () {
          yield userMsg(userPrompt);
          while (true) {
            const { value, done } = await sink.pull();
            if (done) return;
            emit({ type: "log", channel: "system", nodeId: id, text: "processing interjection: " + String(value).replace(/\s+/g, " ").trim().slice(0, 120) });
            yield userMsg(value);
          }
        })();
        const stream = query({ prompt: inputGen, options });

        let busy = true;       // a turn is in progress as soon as the query starts
        let turnOpen = true;   // the current turn has not yet reported completion
        let completed = 0;     // turns that have finished
        let closed = false;
        const reset = () => { turnOpen = true; busy = true; };
        const turnOver = () => {
          if (!turnOpen) return;
          turnOpen = false;
          busy = false;
          completed++;
          // Expected turns = the initial prompt (1) plus one per interjection.
          if (!closed && completed >= 1 + sink.pushedCount) { closed = true; sink.close(); }
        };
        // Interrupt the running turn the moment an interjection lands so the
        // agent acts on it now instead of at its natural turn boundary.
        sink.setNotify(() => { if (busy && !closed) { try { Promise.resolve(stream.interrupt?.()).catch(() => {}); } catch {} } });

        try {
          for await (const msg of stream) {
            if (signal?.aborted) break;
            emitMsg(msg, id, emit);
            if (msg.type === "assistant") reset();
            else if (msg.type === "system" && msg.subtype === "session_state_changed") {
              if (msg.state === "running") reset();
              else if (msg.state === "idle") turnOver();
            } else if (msg.type === "result") turnOver();
          }
        } finally {
          sink.setNotify(null);
          sink.close();
          try { await stream.return?.(); } catch {}
        }
      } else {
        const stream = query({ prompt: userPrompt, options });
        for await (const msg of stream) {
          if (signal?.aborted) break;
          emitMsg(msg, id, emit);
        }
      }
    } catch (e) {
      const m = String(e?.message || e);
      const limit = /session limit|usage limit|rate limit|quota|insufficient|credit balance/i.test(m);
      emit({ type: "log", channel: "system", nodeId: id, text: "node query error: " + m });
      return { verdict: "fail", error: true, limit, outPath };
    }

    // Ensure an output marker exists so resume can skip this node next time.
    try { if (!existsSync(outPath)) writeFileSync(outPath, "(step completed)\n"); } catch {}

    let verdict = "pass", redirect, redirectNote;
    if (isCond && existsSync(outPath)) {
      try {
        const txt = readFileSync(outPath, "utf8");
        const v = txt.match(/VERDICT:\s*(pass|fail)/i);
        if (v) verdict = v[1].toLowerCase();
        if (isSupervisor) {
          const r = txt.match(/REDIRECT:\s*([a-z0-9_-]+)/i);
          if (r) redirect = r[1].toLowerCase();
          const n = txt.match(/NOTE:\s*(.+)/i);
          if (n) redirectNote = n[1].trim();
        }
      } catch {}
    }
    return { verdict, outPath, redirect, note: redirectNote };
  };
}

// A minimal SDK user message for streaming input mode.
function userMsg(text) {
  return { type: "user", message: { role: "user", content: String(text) }, parent_tool_use_id: null };
}

// Map one SDK message to cockpit events, all attributed to this node.
function emitMsg(msg, nodeId, emit) {  if (msg.type === "stream_event") {
    const ev = msg.event;
    if (ev?.type === "content_block_delta") {
      const d = ev.delta || {};
      if (d.type === "thinking_delta" && d.thinking) emit({ type: "log", channel: "thinking", nodeId, text: d.thinking });
      else if (d.type === "text_delta" && d.text) emit({ type: "log", channel: "text", nodeId, text: d.text });
    }
    return;
  }
  if (msg.type === "assistant") {
    for (const block of msg.message?.content || []) {
      if (block.type === "tool_use") emit({ type: "tool:use", nodeId, toolId: block.id, name: block.name, input: block.input });
      else if (block.type === "text" && block.text?.trim()) emit({ type: "log", channel: "text", nodeId, text: block.text });
      else if (block.type === "thinking" && block.thinking?.trim()) emit({ type: "log", channel: "thinking", nodeId, text: block.thinking });
    }
    return;
  }
  if (msg.type === "user") {
    for (const block of msg.message?.content || []) {
      if (block.type === "tool_result") {
        emit({ type: "tool:result", nodeId, toolId: block.tool_use_id, isError: !!block.is_error, preview: previewOf(block.content) });
      }
    }
    return;
  }
  if (msg.type === "result") {
    const us = msg.usage || {};
    emit({
      type: "usage",
      nodeId,
      input: us.input_tokens || 0,
      output: us.output_tokens || 0,
      costUsd: typeof msg.total_cost_usd === "number" ? msg.total_cost_usd : undefined,
    });
  }
}

function previewOf(content) {
  if (typeof content === "string") return content.slice(0, 240);
  if (Array.isArray(content)) return content.map((c) => (c?.text ? c.text : "")).join(" ").slice(0, 240);
  return "";
}
