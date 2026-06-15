// Bundled copy of the shipped pipeline so the canvas renders instantly.
// The server's overlays/default.json is the persisted source of truth; the
// studio loads that over the top on connect and writes edits back to it.
export const defaultOverlay = {
  name: "default",
  description: "The Upwork Proposal Engine: orchestrator + 7 subagents.",
  nodes: [
    { id: "orchestrator", kind: "orchestrator", agent: "orchestrator", label: "Orchestrator", tools: ["Task", "Read", "Bash"], model: "inherit", position: { x: 460, y: 40 } },
    { id: "intake", kind: "agent", agent: "intake", label: "Intake", tools: ["Read", "Write"], model: "haiku", position: { x: 120, y: 240 } },
    { id: "planner", kind: "agent", agent: "planner", label: "Planner", tools: ["Read", "Write"], model: "inherit", position: { x: 460, y: 240 } },
    { id: "researcher", kind: "agent", agent: "researcher", label: "Researcher", tools: ["Read", "Grep", "Glob", "WebSearch", "mcp__workspace__web_fetch", "Write"], model: "sonnet", position: { x: 820, y: 240 } },
    { id: "demo-builder", kind: "agent", agent: "demo-builder", label: "Demo Builder", tools: ["Read", "Write", "Edit", "Grep", "Glob", "Bash"], model: "inherit", position: { x: 820, y: 460 } },
    { id: "media-capture", kind: "agent", agent: "media-capture", label: "Media Capture", tools: ["Bash", "Read", "Write"], model: "haiku", position: { x: 460, y: 460 } },
    { id: "proposal-writer", kind: "agent", agent: "proposal-writer", label: "Proposal Writer", tools: ["Read", "Write", "Bash", "Skill"], model: "inherit", position: { x: 120, y: 460 } },
    { id: "evaluator", kind: "agent", agent: "evaluator", label: "Evaluator", tools: ["Read", "Grep", "Bash", "Write"], model: "sonnet", position: { x: 460, y: 680 } },
  ],
  edges: [
    { id: "e-orch-intake", from: "orchestrator", to: "intake" },
    { id: "e-intake-planner", from: "intake", to: "planner" },
    { id: "e-planner-research", from: "planner", to: "researcher" },
    { id: "e-research-build", from: "researcher", to: "demo-builder" },
    { id: "e-build-media", from: "demo-builder", to: "media-capture" },
    { id: "e-media-writer", from: "media-capture", to: "proposal-writer" },
    { id: "e-writer-eval", from: "proposal-writer", to: "evaluator" },
    { id: "e-eval-orch", from: "evaluator", to: "orchestrator", label: "reflect / retry" },
  ],
};

// Per-node accent colors for the canvas (known agents).
export const NODE_COLORS = {
  orchestrator: "#e8b820",
  intake: "#3a8fcc",
  planner: "#12b4c8",
  researcher: "#6ed46a",
  "demo-builder": "#e8b820",
  "media-capture": "#f0186e",
  "proposal-writer": "#e83828",
  evaluator: "#12b4c8",
};

// Color by node kind (for non-agent / new nodes).
export const KIND_COLORS = {
  input: "#3a8fcc",
  orchestrator: "#e8b820",
  agent: "#12b4c8",
  eval: "#12b4c8",
  reflection: "#e8b820",
  gate: "#f0186e",
  supervisor: "#e83828",
  end: "#6ed46a",
};

export function colorFor(node) {
  if (node.kind === "agent" || node.kind === "orchestrator") {
    return NODE_COLORS[node.id] || KIND_COLORS[node.kind] || "#3a3848";
  }
  return KIND_COLORS[node.kind] || "#3a3848";
}

export const EDGE_COLORS = { always: "#3a3848", pass: "#6ed46a", fail: "#e83828" };

