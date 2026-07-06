import { create } from "zustand";
import { applyNodeChanges, applyEdgeChanges } from "@xyflow/react";
import { defaultOverlay, colorFor } from "../graph/defaultOverlay";
import { autoLayout, computeSteps } from "../graph/layout";

let logSeq = 0;
let nodeSeq = 0;
const LOG_CAP = 5000; // how many log rows to keep (was 500)

function toFlowNodes(overlay) {
  return overlay.nodes.map((n) => ({
    id: n.id,
    type: "wf",
    position: n.position || { x: 0, y: 0 },
    data: {
      label: n.label || n.agent || n.id,
      agent: n.agent,
      kind: n.kind === "comm" ? "gate" : n.kind || "agent",
      tools: n.tools || [],
      model: n.model || "inherit",
      note: n.note,
      check: n.check,
      maxTurns: n.maxTurns,
      from: n.from,
      to: n.to,
      color: colorFor(n),
      runState: "idle",
      tokens: 0,
      step: 1,
    },
  }));
}

function toFlowEdges(overlay) {
  return overlay.edges.map((e) => ({
    id: e.id || `${e.from}-${e.to}`,
    source: e.from,
    target: e.to,
    type: "wf",
    label: e.label,
    data: { kind: e.kind || (e.label && /fail|retry/i.test(e.label) ? "fail" : "always") },
  }));
}

function withSteps(nodes, edges) {
  const steps = computeSteps(nodes, edges);
  return nodes.map((n) => ({ ...n, data: { ...n.data, step: steps[n.id] || 1 } }));
}

function flowToOverlay(nodes, edges) {
  return {
    name: "default",
    nodes: nodes.map((n) => ({
      id: n.id,
      kind: n.data.kind,
      agent: n.data.agent,
      label: n.data.label,
      tools: n.data.tools,
      model: n.data.model,
      note: n.data.note,
      check: n.data.check,
      maxTurns: n.data.maxTurns,
      from: n.data.from,
      to: n.data.to,
      position: n.position,
    })),
    edges: edges.map((e) => ({ id: e.id, from: e.source, to: e.target, kind: e.data?.kind || "always", label: e.label })),
  };
}

const init = (() => {
  const nodes = withSteps(toFlowNodes(defaultOverlay), toFlowEdges(defaultOverlay));
  return { nodes, edges: toFlowEdges(defaultOverlay) };
})();

export const useStore = create((set, get) => ({
  mode: "live",
  runState: "idle",
  nodes: init.nodes,
  edges: init.edges,
  logs: [],
  approvals: [],
  selectedId: null,
  selectedEdgeId: null,
  prompt: "/upwork-proposal",
  posting: "",
  featureLevel: 10,
  usageByNode: {},
  usageTotal: { input: 0, output: 0, costUsd: 0 },
  resumable: false,
  sessionId: null,
  currentOverlayName: "default",
  helloCount: 0,
  runsOpen: false,

  setRunsOpen: (runsOpen) => set({ runsOpen }),
  markRunLoaded: () => set({ runState: "finished", resumable: true }),
  setCurrentOverlayName: (currentOverlayName) => set({ currentOverlayName }),
  loadFromOverlay: (overlay, name) => {
    const safe = overlay && overlay.nodes ? overlay : { nodes: [], edges: [] };
    const edges = toFlowEdges(safe);
    set({ nodes: withSteps(toFlowNodes(safe), edges), edges, currentOverlayName: name || "default", selectedId: null, selectedEdgeId: null });
  },

  setPrompt: (prompt) => set({ prompt }),
  setPosting: (posting) => set({ posting }),
  setFeatureLevel: (featureLevel) => set({ featureLevel }),
  setMode: (mode) => set({ mode }),
  toggleMode: () => set((s) => ({ mode: s.mode === "mock" ? "live" : "mock" })),

  onNodesChange: (changes) => set({ nodes: applyNodeChanges(changes, get().nodes) }),
  onEdgesChange: (changes) => set({ edges: applyEdgeChanges(changes, get().edges) }),
  onConnect: (conn) => {
    const id = `${conn.source}-${conn.target}-${++nodeSeq}`;
    const edges = [...get().edges, { id, source: conn.source, target: conn.target, type: "wf", data: { kind: "always" } }];
    set({ edges, nodes: withSteps(get().nodes, edges) });
  },

  setSelected: (id) => set({ selectedId: id, selectedEdgeId: null }),
  setSelectedEdge: (id) => set({ selectedEdgeId: id, selectedId: null }),

  patchNode: (id, patch) =>
    set({ nodes: get().nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)) }),

  setNodeKind: (id, kind) => {
    get().patchNode(id, { kind, color: colorFor({ id, kind }) });
    set({ nodes: withSteps(get().nodes, get().edges) });
  },

  setEdgeKind: (id, kind) =>
    set({ edges: get().edges.map((e) => (e.id === id ? { ...e, data: { ...e.data, kind } } : e)) }),

  addNode: (kind) => {
    const id = `${kind}-${++nodeSeq}`;
    const label = { agent: "New Agent", eval: "Eval", reflection: "Reflection", gate: "Gate", end: "End", input: "Input" }[kind] || kind;
    const node = {
      id,
      type: "wf",
      position: { x: 200 + ((nodeSeq * 40) % 240), y: 160 + ((nodeSeq * 50) % 360) },
      data: {
        label,
        agent: undefined,
        kind,
        tools: kind === "agent" ? ["Read", "Write"] : ["Read"],
        model: "inherit",
        note: "",
        color: colorFor({ id, kind }),
        runState: "idle",
        tokens: 0,
        step: 1,
      },
    };
    const nodes = withSteps([...get().nodes, node], get().edges);
    set({ nodes, selectedId: id, selectedEdgeId: null });
  },

  // Splice a new node onto an edge: A -> new -> B.
  insertOnEdge: (edgeId, kind = "eval") => {
    const edge = get().edges.find((e) => e.id === edgeId);
    if (!edge) return;
    const id = `${kind}-${++nodeSeq}`;
    const src = get().nodes.find((n) => n.id === edge.source);
    const tgt = get().nodes.find((n) => n.id === edge.target);
    const pos = src && tgt
      ? { x: (src.position.x + tgt.position.x) / 2, y: (src.position.y + tgt.position.y) / 2 }
      : { x: 300, y: 300 };
    const label = { agent: "New Agent", eval: "Eval", reflection: "Reflection", gate: "Gate" }[kind] || kind;
    const node = {
      id,
      type: "wf",
      position: pos,
      data: {
        label,
        agent: undefined,
        kind,
        tools: kind === "agent" ? ["Read", "Write"] : ["Read"],
        model: "inherit",
        note: "",
        color: colorFor({ id, kind }),
        runState: "idle",
        tokens: 0,
        step: 1,
      },
    };
    const edges = get().edges.filter((e) => e.id !== edgeId);
    edges.push({ id: `${edge.source}-${id}-${++nodeSeq}`, source: edge.source, target: id, type: "wf", data: { kind: edge.data?.kind || "always" } });
    edges.push({ id: `${id}-${edge.target}-${++nodeSeq}`, source: id, target: edge.target, type: "wf", data: { kind: "always" } });
    const nodes = withSteps([...get().nodes, node], edges);
    set({ nodes, edges, selectedId: id, selectedEdgeId: null });
  },

  deleteSelected: () => {
    const { selectedId, selectedEdgeId } = get();
    if (selectedEdgeId) {
      const edges = get().edges.filter((e) => e.id !== selectedEdgeId);
      set({ edges, nodes: withSteps(get().nodes, edges), selectedEdgeId: null });
      return;
    }
    if (selectedId) {
      const edges = get().edges.filter((e) => e.source !== selectedId && e.target !== selectedId);
      set({
        nodes: withSteps(get().nodes.filter((n) => n.id !== selectedId), edges),
        edges,
        selectedId: null,
      });
    }
  },

  relayout: () => {
    const nodes = autoLayout(get().nodes, get().edges);
    set({ nodes: withSteps(nodes, get().edges) });
  },

  toOverlay: () => flowToOverlay(get().nodes, get().edges),

  // ── run event handling ────────────────────────────────────
  applyReplay: (events) => {
    set((st) => ({
      logs: [],
      approvals: [],
      usageByNode: {},
      usageTotal: { input: 0, output: 0, costUsd: 0 },
      nodes: st.nodes.map((n) => ({ ...n, data: { ...n.data, runState: "idle", tokens: 0 } })),
    }));
    for (const ev of events) get().applyEvent(ev);
  },

  applyEvent: (ev) => {
    const s = get();
    switch (ev.type) {
      case "hello":
        set({ mode: ev.mode, resumable: !!ev.resumable, helloCount: s.helloCount + 1 });
        break;
      case "run:meta":
        set({ sessionId: ev.sessionId || s.sessionId, resumable: true });
        break;
      case "run:started":
        set({
          runState: "running",
          logs: [],
          approvals: [],
          usageByNode: {},
          usageTotal: { input: 0, output: 0, costUsd: 0 },
          nodes: s.nodes.map((n) => ({ ...n, data: { ...n.data, runState: "idle", tokens: 0 } })),
        });
        break;
      case "node:enter":
        get().patchNode(ev.nodeId, { runState: "running" });
        break;
      case "node:exit":
        get().patchNode(ev.nodeId, { runState: ev.status === "error" ? "error" : "done" });
        break;
      case "edge:active":
        get()._flashEdge(ev.from, ev.to);
        break;
      case "log":
        get()._pushLog({ channel: ev.channel || "text", nodeId: ev.nodeId, text: ev.text });
        break;
      case "tool:use":
        get()._pushLog({ channel: "tool", nodeId: ev.nodeId, text: ev.text || `${ev.name || "tool"} ${shortInput(ev.input)}` });
        break;
      case "tool:result":
        get()._pushLog({ channel: ev.isError ? "system" : "result", nodeId: ev.nodeId, text: ev.preview || "(result)" });
        break;
      case "usage": {
        const cur = s.usageByNode[ev.nodeId] || { input: 0, output: 0 };
        const next = { input: cur.input + (ev.input || 0), output: cur.output + (ev.output || 0) };
        set({
          usageByNode: { ...s.usageByNode, [ev.nodeId]: next },
          usageTotal: {
            input: s.usageTotal.input + (ev.input || 0),
            output: s.usageTotal.output + (ev.output || 0),
            costUsd: s.usageTotal.costUsd + (ev.costUsd || 0),
          },
        });
        get().patchNode(ev.nodeId, { tokens: next.input + next.output });
        break;
      }
      case "usage:total":
        set({ usageTotal: { ...s.usageTotal, costUsd: ev.costUsd ?? s.usageTotal.costUsd } });
        break;
      case "approval:request": {
        const activeNode = s.nodes.find((n) => n.data.runState === "running")?.id || "gate";
        set({ approvals: [...s.approvals, ev] });
        get()._pushLog({ channel: "approval", nodeId: activeNode, text: `Approval needed: ${ev.toolName} (${ev.reason})`, approvalId: ev.approvalId, pending: true });
        break;
      }
      case "approval:resolved":
        set({
          approvals: s.approvals.filter((a) => a.approvalId !== ev.approvalId),
          logs: s.logs.map((l) =>
            l.approvalId === ev.approvalId
              ? { ...l, pending: false, text: `${l.text}  ${ev.decision === "allow" ? "ALLOWED" : "DENIED"}` }
              : l
          ),
        });
        break;
      case "run:finished":
        set({ runState: "finished", resumable: true });
        get()._pushLog({ channel: "system", nodeId: "orchestrator", text: `Run ${ev.status}.` });
        break;
      case "error":
        get()._pushLog({ channel: "system", nodeId: "orchestrator", text: `Error: ${ev.message}` });
        break;
      default:
        break;
    }
  },

  _pushLog: ({ channel, nodeId, text, ...extra }) =>
    set((st) => ({
      logs: [...st.logs.slice(-(LOG_CAP - 1)), { id: ++logSeq, ts: Date.now(), channel, nodeId: nodeId || "-", text: text || "", ...extra }],
    })),

  _flashEdge: (from, to) => {
    set((st) => ({ edges: st.edges.map((e) => (e.source === from && e.target === to ? { ...e, data: { ...e.data, active: true } } : e)) }));
    setTimeout(() => {
      set((st) => ({ edges: st.edges.map((e) => (e.source === from && e.target === to ? { ...e, data: { ...e.data, active: false } } : e)) }));
    }, 1400);
  },
}));

function shortInput(input) {
  if (!input) return "";
  try {
    const s = JSON.stringify(input);
    return s.length > 100 ? s.slice(0, 100) + "…" : s;
  } catch {
    return "";
  }
}
