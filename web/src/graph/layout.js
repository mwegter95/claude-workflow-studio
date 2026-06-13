import dagre from "@dagrejs/dagre";

// Tidy auto-layout (top-to-bottom). Loop-back (fail) edges are ignored for
// layout so the main flow reads cleanly downward.
export function autoLayout(nodes, edges, dir = "TB") {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: dir, nodesep: 70, ranksep: 110, marginx: 60, marginy: 60 });
  const W = 200, H = 116;
  nodes.forEach((n) => g.setNode(n.id, { width: W, height: H }));
  edges.forEach((e) => {
    if ((e.data?.kind || "always") !== "fail") g.setEdge(e.source, e.target);
  });
  dagre.layout(g);
  return nodes.map((n) => {
    const p = g.node(n.id);
    return p ? { ...n, position: { x: p.x - W / 2, y: p.y - H / 2 } } : n;
  });
}

// Back-edge-aware longest-path step numbers (1-based) for display.
export function computeSteps(nodes, edges) {
  const ids = nodes.map((n) => n.id);
  const kindOf = (id) => nodes.find((n) => n.id === id)?.data?.kind;
  const adj = new Map(ids.map((id) => [id, []]));
  edges.forEach((e) => { if (adj.has(e.source)) adj.get(e.source).push(e); });
  const color = new Map(ids.map((id) => [id, 0]));
  const back = new Set();
  function dfs(u) {
    color.set(u, 1);
    for (const e of adj.get(u) || []) {
      const c = color.get(e.target);
      if (c === 1) back.add(e);
      else if (c === 0) dfs(e.target);
    }
    color.set(u, 2);
  }
  const starts = ids.filter(
    (id) => !edges.some((e) => e.target === id) || ["input", "orchestrator", "start"].includes(kindOf(id))
  );
  starts.forEach((s) => { if (color.get(s) === 0) dfs(s); });
  ids.forEach((id) => { if (color.get(id) === 0) dfs(id); });

  const fwd = edges.filter((e) => !back.has(e));
  const rank = new Map(ids.map((id) => [id, 0]));
  for (let i = 0; i < ids.length; i++) {
    let changed = false;
    for (const e of fwd) {
      const nr = (rank.get(e.source) ?? 0) + 1;
      if ((rank.get(e.target) ?? 0) < nr) { rank.set(e.target, nr); changed = true; }
    }
    if (!changed) break;
  }
  const steps = {};
  ids.forEach((id) => (steps[id] = (rank.get(id) ?? 0) + 1));
  return steps;
}
