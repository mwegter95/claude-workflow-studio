// engine.mjs - walks a DAG and runs each node via a provided runNode().
//
// Supports: fan-out, fan-in (joins), conditional pass/fail edges from
// eval/gate/reflection nodes, and bounded loop-backs (retries). Emits the same
// cockpit event protocol the UI already consumes.

const COND_KINDS = new Set(["eval", "gate", "reflection"]);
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

export async function runGraph({ overlay, emit, gate, signal, runNode, prompt, runDir, maxIterations = 3, skip }) {
  const shouldSkip = typeof skip === "function" ? skip : () => false;
  const runId = "run-" + Date.now();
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
  const joinReady = (id) => forwardIns(id).every((e) => completed.has(e.from));

  const iter = new Map();
  const completed = new Set();
  const active = new Set(starts.length ? starts : ids.slice(0, 1));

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

      const route = (verdict, isError) => {
        completed.add(candidate);
        emit({ type: "node:exit", nodeId: candidate, status: isError ? "error" : "ok" });
        for (const e of out(candidate)) {
          if (!shouldTake(e, verdict, isBack(e), node.kind)) continue;
          emit({ type: "edge:active", from: e.from, to: e.to });
          if (isBack(e)) {
            if ((iter.get(e.to) || 0) < maxIterations) {
              clearForwardFrom(e.to);
              active.add(e.to);
            } else {
              emit({ type: "log", channel: "system", nodeId: candidate, text: `loop cap reached for "${e.to}"; continuing forward.` });
            }
          } else {
            active.add(e.to);
          }
        }
      };

      // Resume: if this node's output already exists, skip running it.
      if (attempt === 1 && shouldSkip(node, outPathFor(candidate, runDir))) {
        emit({ type: "log", channel: "system", nodeId: candidate, text: "skipped (output already exists)" });
        route("pass", false);
        continue;
      }

      let result = { verdict: "pass" };
      try {
        const inputs = forwardIns(candidate).map((e) => outPathFor(e.from, runDir));
        result = (await runNode(node, { inputs, runDir, emit, gate, signal, prompt, attempt })) || { verdict: "pass" };
      } catch (e) {
        emit({ type: "log", channel: "system", nodeId: candidate, text: "node error: " + (e?.message || e) });
        result = { verdict: "fail", error: true };
      }
      if (signal?.aborted) break;
      route(result.verdict || "pass", !!result.error);
    }
    emit({ type: "run:finished", runId, status: signal?.aborted ? "aborted" : "completed" });
  } catch (e) {
    emit({ type: "error", message: String(e?.message || e) });
    emit({ type: "run:finished", runId, status: "error" });
  } finally {
    gate.denyAllPending?.("Run ended.");
  }
}
