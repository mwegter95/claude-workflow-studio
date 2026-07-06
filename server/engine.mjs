// engine.mjs - walks a DAG and runs each node via a provided runNode().
//
// Supports: fan-out, fan-in (joins), conditional pass/fail edges from
// eval/gate/reflection nodes, and bounded loop-backs (retries). Emits the same
// cockpit event protocol the UI already consumes.

import { existsSync, readFileSync } from "node:fs";
import { makeMailbox } from "./interject.mjs";

const COND_KINDS = new Set(["eval", "gate", "reflection", "supervisor"]);
const START_KINDS = new Set(["input", "orchestrator", "start"]);

function edgeKind(e) {
  if (e.kind) return e.kind;
  const l = (e.label || "").toLowerCase();
  if (/fail|retry|reject/.test(l)) return "fail";
  if (/pass|accept|ok/.test(l)) return "pass";
  return "always";
}

function analyze(ids, edges, starts) {
  const adj = new Map(ids.map((id) => [id, []]));
  for (const e of edges) (adj.get(e.from) || []).push(e);
  const back = new Set();
  const color = new Map(ids.map((id) => [id, 0])); // 0 white, 1 gray, 2 black
  function dfs(u) {
    color.set(u, 1);
    for (const e of adj.get(u) || []) {
      const c = color.get(e.to);
      if (c === 1) back.add(e); // edge to an ancestor => loop-back
      else if (c === 0) dfs(e.to);
    }
    color.set(u, 2);
  }
  for (const s of starts) if (color.get(s) === 0) dfs(s);
  for (const id of ids) if (color.get(id) === 0) dfs(id);

  const fwd = edges.filter((e) => !back.has(e));
  const rank = new Map(ids.map((id) => [id, 0]));
  for (let i = 0; i < ids.length; i++) {
    let changed = false;
    for (const e of fwd) {
      const nr = (rank.get(e.from) ?? 0) + 1;
      if ((rank.get(e.to) ?? 0) < nr) { rank.set(e.to, nr); changed = true; }
    }
    if (!changed) break;
  }
  return { back, rank };
}

function shouldTake(e, verdict, isBack, sourceKind) {
  if (e.kind === "pass") return verdict === "pass";
  if (e.kind === "fail") return verdict === "fail";
  // unlabeled / always: from a conditional node, infer by direction.
  if (COND_KINDS.has(sourceKind)) return isBack ? verdict === "fail" : verdict === "pass";
  return true;
}

export function outPathFor(id, runDir) {
  return `${runDir}/${id}.out`;
}

// Improve mode keeps prior outputs and writes new versions: id.out -> id2.out ...
export function latestOutPath(id, runDir) {
  let best = `${runDir}/${id}.out`;
  if (!existsSync(best)) return best; // nothing yet
  for (let n = 2; n < 100; n++) {
    const c = `${runDir}/${id}${n}.out`;
    if (existsSync(c)) best = c; else break;
  }
  return best;
}
export function nextOutPath(id, runDir) {
  if (!existsSync(`${runDir}/${id}.out`)) return `${runDir}/${id}.out`;
  for (let n = 2; n < 100; n++) {
    const c = `${runDir}/${id}${n}.out`;
    if (!existsSync(c)) return c;
  }
  return `${runDir}/${id}.out`;
}

export async function runGraph({ overlay, emit, gate, signal, runNode, prompt, runDir, maxIterations = 3, skip, featureLevel, improve = false, runFrom = null, includeLogs = false, logTail = null, logPath = null, interjections = null, maxLiveSteps = Number(process.env.LIVE_MAX_STEPS) || 60 }) {
  const shouldSkip = typeof skip === "function" ? skip : () => false;
  const runId = "run-" + Date.now();
  let liveSteps = 0; // actual node executions (not skips) — a usage runaway backstop
  emit({ type: "run:started", runId });

  const nodes = new Map((overlay.nodes || []).map((n) => [n.id, n]));
  const ids = [...nodes.keys()];
  const edges = (overlay.edges || [])
    .filter((e) => nodes.has(e.from) && nodes.has(e.to))
    .map((e) => ({ from: e.from, to: e.to, kind: edgeKind(e) }));

  const out = (id) => edges.filter((e) => e.from === id);
  const inc = (id) => edges.filter((e) => e.to === id);
  const starts = ids.filter((id) => inc(id).length === 0 || START_KINDS.has(nodes.get(id).kind));

  const { back, rank } = analyze(ids, edges, starts.length ? starts : ids.slice(0, 1));
  const isBack = (e) => back.has(e);
  const forwardIns = (id) => inc(id).filter((e) => !isBack(e));

  // "Run from here": force the chosen node + everything reachable forward from it
  // to re-run, even if their outputs already exist. Upstream nodes still skip
  // (their cached outputs are reused). Simple forward reachability over fwd edges.
  const forced = new Set();
  if (runFrom && nodes.has(runFrom)) {
    const stack = [runFrom];
    while (stack.length) {
      const x = stack.pop();
      if (forced.has(x)) continue;
      forced.add(x);
      for (const e of out(x)) if (!isBack(e)) stack.push(e.to);
    }
  }
  // A join waits only for sources still live on a taken path: a source counts
  // if it has completed, or if it is active / reachable forward from an active
  // node (it may yet run). Sources on branches a gate routed AROUND are ignored,
  // so conditional branch-merges (e.g. skip-the-image-section straight to
  // media-capture) do not deadlock the join.
  const liveSet = () => {
    const seen = new Set(active);
    const stack = [...active];
    while (stack.length) {
      const x = stack.pop();
      for (const e of out(x)) {
        if (isBack(e) || seen.has(e.to)) continue;
        seen.add(e.to);
        stack.push(e.to);
      }
    }
    return seen;
  };
  const joinReady = (id) => {
    const live = liveSet();
    return forwardIns(id).every((e) => completed.has(e.from) || !live.has(e.from));
  };

  const iter = new Map();
  const completed = new Set();
  const active = new Set(starts.length ? starts : ids.slice(0, 1));
  const injectedNotes = new Map(); // nodeId -> extra direction for its next run (from a CEO redirect)
  const detourReturn = new Map();  // detour target nodeId -> where to resume after it (the supervisor's continuation)

  function clearForwardFrom(id) {
    const stack = [id];
    const seen = new Set();
    while (stack.length) {
      const x = stack.pop();
      if (seen.has(x)) continue;
      seen.add(x);
      completed.delete(x);
      for (const e of out(x)) if (!isBack(e)) stack.push(e.to);
    }
  }

  let steps = 0;
  const maxSteps = ids.length * (maxIterations + 1) + 12;

  try {
    while (active.size && !signal?.aborted && steps < maxSteps) {
      const candidate = [...active]
        .filter((id) => joinReady(id))
        .sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0))[0];
      if (!candidate) break; // waiting on a join that cannot complete
      active.delete(candidate);
      steps++;

      const node = nodes.get(candidate);
      const attempt = (iter.get(candidate) || 0) + 1;
      iter.set(candidate, attempt);
      emit({ type: "node:enter", nodeId: candidate, label: node.label || candidate });

      // Follow this node's outgoing edges for a given verdict (normal routing).
      const followForward = (verdict) => {
        let added = 0;
        let cappedBack = false;
        for (const e of out(candidate)) {
          if (!shouldTake(e, verdict, isBack(e), node.kind)) continue;
          if (isBack(e)) {
            if ((iter.get(e.to) || 0) < maxIterations) {
              // Hand the loop-back target the failing check's feedback so it
              // actually integrates it (e.g. build-ceo / deploy-test -> demo-builder).
              if (COND_KINDS.has(node.kind) && !injectedNotes.has(e.to)) {
                injectedNotes.set(e.to, `The "${candidate}" check returned FAIL. Open "${candidate}.out" (its latest version) in your run directory, and fix EVERY issue it lists before you finish — that feedback is the reason you are running again.`);
              }
              emit({ type: "edge:active", from: e.from, to: e.to });
              clearForwardFrom(e.to);
              active.add(e.to);
              added++;
            } else {
              cappedBack = true;
              emit({ type: "log", channel: "system", nodeId: candidate, text: `loop cap reached for "${e.to}"; forcing forward.` });
            }
          } else {
            emit({ type: "edge:active", from: e.from, to: e.to });
            active.add(e.to);
            added++;
          }
        }
        // If the only edges that matched were loop-backs that hit the cap, force
        // forward progress along this node's forward edges so the run never stalls.
        if (added === 0 && cappedBack) {
          for (const e of out(candidate)) {
            if (isBack(e)) continue;
            emit({ type: "edge:active", from: e.from, to: e.to });
            active.add(e.to);
          }
        }
      };

      // After a node finishes: if it ran as a detour target, resume at the caller's
      // continuation (ignore its own edges); otherwise route normally.
      const resumeAfter = () => {
        if (detourReturn.has(candidate)) {
          const targets = detourReturn.get(candidate);
          detourReturn.delete(candidate);
          for (const t of targets) { emit({ type: "edge:active", from: candidate, to: t }); active.add(t); }
          return true;
        }
        return false;
      };

      // Resume: skip a node whose output already exists — unless it is in the
      // forced "run from here" set (then always re-run it).
      if (attempt === 1 && !forced.has(candidate) && shouldSkip(node, outPathFor(candidate, runDir))) {
        // Re-derive a conditional node's verdict from its saved output so a
        // resume routes the same way the original run did (a previously FAILED
        // check should not silently route "pass").
        let savedVerdict = "pass";
        if (COND_KINDS.has(node.kind)) {
          try {
            const m = readFileSync(outPathFor(candidate, runDir), "utf8").match(/VERDICT:\s*(pass|fail)/i);
            if (m) savedVerdict = m[1].toLowerCase();
          } catch {}
        }
        emit({ type: "log", channel: "system", nodeId: candidate, text: `skipped (output already exists${savedVerdict === "fail" ? "; saved verdict: fail" : ""})` });
        completed.add(candidate);
        emit({ type: "node:exit", nodeId: candidate, status: "ok" });
        if (!resumeAfter()) followForward(savedVerdict);
        continue;
      }

      // Runaway backstop: cap the number of real node executions per run so a
      // loop or an accidental full re-run can never spend unbounded usage.
      if (++liveSteps > maxLiveSteps) {
        emit({ type: "log", channel: "system", nodeId: candidate, text: `Hit the per-run live-execution cap (${maxLiveSteps}) — halting to protect usage. Raise LIVE_MAX_STEPS if this was intentional.` });
        emit({ type: "run:finished", runId, status: "halted" });
        return;
      }

      let result = { verdict: "pass" };
      let sink = null;
      try {
        const inputs = forwardIns(candidate).map((e) => improve ? latestOutPath(e.from, runDir) : outPathFor(e.from, runDir));
        const outPath = improve ? nextOutPath(candidate, runDir) : outPathFor(candidate, runDir);
        const injectedNote = injectedNotes.get(candidate);
        injectedNotes.delete(candidate);
        // Only the node you "run from" gets the prior-run log tail, so it can see
        // where work left off; downstream nodes orient from its fresh output.
        let logContext;
        if (includeLogs && logTail && candidate === runFrom) {
          logContext = { tail: logTail, path: logPath };
          emit({ type: "log", channel: "system", nodeId: candidate, text: "including prior-run log tail for resume context" });
        }
        // Open this node's interjection mailbox so a human can inject a message
        // mid-run; the live node consumes it via streaming input.
        if (interjections) { sink = makeMailbox(); interjections.attach(candidate, sink); }
        result = (await runNode(node, { inputs, runDir, outPath, improve, emit, gate, signal, prompt, attempt, featureLevel, injectedNote, nodeIds: ids, logContext, interjectSink: sink })) || { verdict: "pass" };
      } catch (e) {
        emit({ type: "log", channel: "system", nodeId: candidate, text: "node error: " + (e?.message || e) });
        result = { verdict: "fail", error: true };
      } finally {
        if (interjections) interjections.detach(candidate);
      }
      if (signal?.aborted) break;

      // A usage/session/credit limit means every further query would also fail (or
      // worse, spend). Halt the whole run immediately instead of walking the rest.
      if (result.limit) {
        emit({ type: "node:exit", nodeId: candidate, status: "error" });
        emit({ type: "log", channel: "system", nodeId: candidate, text: "Usage/session limit reached — halting the run so it does not waste more usage." });
        emit({ type: "run:finished", runId, status: "halted" });
        return;
      }

      completed.add(candidate);
      emit({ type: "node:exit", nodeId: candidate, status: result.error ? "error" : "ok" });

      // 1. If this node ran as a detour target, resume at the supervisor's continuation.
      if (resumeAfter()) continue;

      // 2. Redirect (detour): a supervisor re-triggers any node out of order with a new
      //    direction; run just that node, then resume here (the supervisor's forward path).
      const redir = result.redirect;
      if (redir && nodes.has(redir) && redir !== candidate && (iter.get(redir) || 0) < maxIterations) {
        const returnTargets = out(candidate).filter((e) => !isBack(e)).map((e) => e.to);
        detourReturn.set(redir, returnTargets);
        if (result.note) injectedNotes.set(redir, result.note);
        completed.delete(redir);
        emit({ type: "edge:active", from: candidate, to: redir });
        emit({ type: "log", channel: "system", nodeId: candidate, text: `CEO detour: re-running "${redir}" with new direction, then resuming.` });
        active.add(redir);
        continue;
      }

      // 3. Normal pass / fail routing.
      followForward(result.verdict || "pass");
    }
    emit({ type: "run:finished", runId, status: signal?.aborted ? "aborted" : "completed" });
  } catch (e) {
    emit({ type: "error", message: String(e?.message || e) });
    emit({ type: "run:finished", runId, status: "error" });
  } finally {
    gate.denyAllPending?.("Run ended.");
  }
}
