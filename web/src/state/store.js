import { create } from "zustand";
import { applyNodeChanges, applyEdgeChanges } from "@xyflow/react";
import { defaultOverlay, NODE_COLORS } from "../graph/defaultOverlay";

let logSeq = 0;

function overlayToFlow(overlay) {
  const nodes = overlay.nodes.map((n) => ({
    id: n.id,
    type: n.kind === "agent" ? "agent" : n.kind,
    position: n.position || { x: 0, y: 0 },
    data: {
      label: n.label || n.agent || n.id,
      agent: n.agent,
      kind: n.kind,
      tools: n.tools || [],
      model: n.model || "inherit",
      note: n.note,
      from: n.from,
      to: n.to,
      color: NODE_COLORS[n.id] || "#3a3848",
      runState: "idle",
    },
  }));
  const edges = overlay.edges.map((e) => ({
    id: e.id || `${e.from}-${e.to}`,
    source: e.from,
    target: e.to,
    label: e.label,
    className: "",
  }));
  return { nodes, edges };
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
      from: n.data.from,
      to: n.data.to,
      position: n.position,
    })),
    edges: edges.map((e) => ({ id: e.id, from: e.source, to: e.target, label: e.label })),
  };
}

const init = overlayToFlow(defaultOverlay);

export const useStore = create((set, get) => ({
  mode: "mock",
  runState: "idle", // idle | running | finished
  nodes: init.nodes,
  edges: init.edges,
  logs: [],
  approvals: [],
  selectedId: null,
  prompt: "/upwork-proposal",
  posting: "",
  usageByNode: {},
  usageTotal: { input: 0, output: 0, costUsd: 0 },
  resumable: false,
  sessionId: null,

  setPrompt: (prompt) => set({ prompt }),
  setPosting: (posting) => set({ posting }),
  setMode: (mode) => set({ mode }),

  onNodesChange: (changes) => set({ nodes: applyNodeChanges(changes, get().nodes) }),
  onEdgesChange: (changes) => set({ edges: applyEdgeChanges(changes, get().edges) }),
  onConnect: (conn) =>
    set({
      edges: [
        ...get().edges,
        { id: `${conn.source}-${conn.target}-${Date.now()}`, source: conn.source, target: conn.target, className: "" },
      ],
    }),

  setSelected: (id) => set({ selectedId: id }),

  patchNode: (id, patch) =>
    set({
      nodes: get().nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)),
    }),

  addNode: (node) => set({ nodes: [...get().nodes, node] }),

  addReflection: () => {
    const id = `reflection-${Date.now()}`;
    const node = {
      id,
      type: "reflection",
      position: { x: 700, y: 700 },
      data: { label: "Reflection", kind: "reflection", tools: ["Read"], note: "", color: "#e8b820", runState: "idle" },
    };
    set({ nodes: [...get().nodes, node], selectedId: id });
  },

  addComm: () => {
    const id = `comm-${Date.now()}`;
    const node = {
      id,
      type: "comm",
      position: { x: 180, y: 700 },
      data: { label: "Agent Channel", kind: "comm", from: "planner", to: "demo-builder", note: "", color: "#f0186e", runState: "idle" },
    };
    set({ nodes: [...get().nodes, node], selectedId: id });
  },

  deleteSelected: () => {
    const id = get().selectedId;
    if (!id) return;
    set({
      nodes: get().nodes.filter((n) => n.id !== id),
      edges: get().edges.filter((e) => e.source !== id && e.target !== id),
      selectedId: null,
    });
  },

  toOverlay: () => flowToOverlay(get().nodes, get().edges),

  // Rebuild state from a buffered run after a reconnect / page refresh.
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

  // ── live run event handling ───────────────────────────────
  applyEvent: (ev) => {
    const s = get();
    switch (ev.type) {
      case "hello":
        set({ mode: ev.mode, resumable: !!ev.resumable });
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
        get()._pushLog({
          channel: "tool",
          nodeId: ev.nodeId,
          text: ev.text || `${ev.name || "tool"} ${shortInput(ev.input)}`,
        });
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
        // Keep the accumulated per-node sums so the chips and the toolbar total
        // always agree; only adopt the SDK's authoritative cost figure.
        set({ usageTotal: { ...s.usageTotal, costUsd: ev.costUsd ?? s.usageTotal.costUsd } });
        break;
      case "approval:request": {
        const activeNode = s.nodes.find((n) => n.data.runState === "running")?.id || "gate";
        set({ approvals: [...s.approvals, ev] });
        get()._pushLog({
          channel: "approval",
          nodeId: activeNode,
          text: `Approval needed: ${ev.toolName} (${ev.reason})`,
          approvalId: ev.approvalId,
          pending: true,
        });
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
      logs: [
        ...st.logs.slice(-499),
        { id: ++logSeq, ts: Date.now(), channel, nodeId: nodeId || "-", text: text || "", ...extra },
      ],
    })),

  _flashEdge: (from, to) => {
    set((st) => ({
      edges: st.edges.map((e) => (e.source === from && e.target === to ? { ...e, className: "active" } : e)),
    }));
    setTimeout(() => {
      set((st) => ({
        edges: st.edges.map((e) => (e.source === from && e.target === to ? { ...e, className: "" } : e)),
      }));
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
