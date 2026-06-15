import { useStore } from "../state/store";

const TOOL_PALETTE = [
  "Read", "Write", "Edit", "Grep", "Glob", "Bash",
  "WebSearch", "mcp__workspace__web_fetch", "Task", "Skill", "NotebookEdit",
];
const MODELS = ["inherit", "opus", "sonnet", "haiku"];
const KINDS = ["agent", "eval", "reflection", "gate", "supervisor", "input", "end"];
const KNOWN_AGENTS = ["intake", "planner", "researcher", "demo-builder", "media-capture", "proposal-writer", "evaluator", "orchestrator"];
const EDGE_KINDS = ["always", "pass", "fail"];

export default function Inspector() {
  const selectedId = useStore((s) => s.selectedId);
  const selectedEdgeId = useStore((s) => s.selectedEdgeId);
  const nodes = useStore((s) => s.nodes);
  const edges = useStore((s) => s.edges);
  const patchNode = useStore((s) => s.patchNode);
  const setNodeKind = useStore((s) => s.setNodeKind);
  const setEdgeKind = useStore((s) => s.setEdgeKind);
  const deleteSelected = useStore((s) => s.deleteSelected);

  // ── Edge inspector ──────────────────────────────────────
  if (selectedEdgeId) {
    const edge = edges.find((e) => e.id === selectedEdgeId);
    if (!edge) return null;
    const kind = edge.data?.kind || "always";
    return (
      <div className="panel" style={panelStyle}>
        <div className="panel-head" style={{ cursor: "default" }}>
          <span className="panel-title">Edge</span>
          <button className="chip-toggle" onClick={deleteSelected}>delete</button>
        </div>
        <div className="panel-body inspector">
          <h3>{edge.source} → {edge.target}</h3>
          <div className="sub">handoff</div>
          <label>Routing</label>
          <select value={kind} onChange={(e) => setEdgeKind(edge.id, e.target.value)}>
            {EDGE_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
          <p style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--text-muted)", marginTop: 10, lineHeight: 1.5 }}>
            always: always taken · pass/fail: taken on the source check's verdict (use fail for loop-backs).
          </p>
        </div>
      </div>
    );
  }

  // ── Node inspector ──────────────────────────────────────
  const node = nodes.find((n) => n.id === selectedId);
  if (!node) return null;
  const d = node.data;
  const isAgent = d.kind === "agent" || d.kind === "orchestrator";
  const isCheck = d.kind === "eval" || d.kind === "reflection" || d.kind === "gate" || d.kind === "supervisor";

  const toggleTool = (t) => {
    const has = (d.tools || []).includes(t);
    patchNode(selectedId, { tools: has ? d.tools.filter((x) => x !== t) : [...(d.tools || []), t] });
  };

  return (
    <div className="panel" style={panelStyle}>
      <div className="panel-head" style={{ cursor: "default" }}>
        <span className="panel-title">Inspector</span>
        <button className="chip-toggle" onClick={deleteSelected}>delete</button>
      </div>
      <div className="panel-body inspector">
        <h3>{d.label}</h3>
        <div className="sub">step {d.step} · {d.kind}</div>

        <label>Label</label>
        <input className="field" value={d.label} onChange={(e) => patchNode(selectedId, { label: e.target.value })} />

        <label>Kind</label>
        <select value={d.kind} onChange={(e) => setNodeKind(selectedId, e.target.value)}>
          {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>

        {isAgent && (
          <>
            <label>Runs which agent (.claude)</label>
            <select value={d.agent || ""} onChange={(e) => patchNode(selectedId, { agent: e.target.value })}>
              <option value="">(none)</option>
              {KNOWN_AGENTS.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>

            <label>Model</label>
            <select value={d.model} onChange={(e) => patchNode(selectedId, { model: e.target.value })}>
              {MODELS.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </>
        )}

        {(isAgent || isCheck) && (
          <>
            <label>Tools</label>
            <div className="tool-edit">
              {[...new Set([...TOOL_PALETTE, ...(d.tools || [])])].map((t) => (
                <span
                  key={t}
                  className={`tool-chip ${(d.tools || []).includes(t) ? "on" : ""}`}
                  onClick={() => toggleTool(t)}
                >
                  {t.replace(/^mcp__[^_]+__/, "")}
                </span>
              ))}
            </div>
          </>
        )}

        {isCheck && (
          <>
            <label>Check focus / note</label>
            <textarea rows={3} value={d.note || ""} placeholder="What should this check look for?"
                      onChange={(e) => patchNode(selectedId, { note: e.target.value })} />
            <p style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--text-muted)", marginTop: 8, lineHeight: 1.5 }}>
              A check emits a pass/fail verdict. Wire a <b>fail</b> edge back to an earlier node to retry.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

const panelStyle = { position: "absolute", top: 72, right: 16, bottom: 16, width: 300, zIndex: 18 };
