import { useStore } from "../state/store";

const TOOL_PALETTE = [
  "Read", "Write", "Edit", "Grep", "Glob", "Bash",
  "WebSearch", "mcp__workspace__web_fetch", "Task", "Skill", "NotebookEdit",
];
const MODELS = ["inherit", "opus", "sonnet", "haiku"];

export default function Inspector() {
  const id = useStore((s) => s.selectedId);
  const nodes = useStore((s) => s.nodes);
  const patchNode = useStore((s) => s.patchNode);
  const deleteSelected = useStore((s) => s.deleteSelected);

  const node = nodes.find((n) => n.id === id);
  if (!node) return null;
  const d = node.data;
  const agentIds = nodes.filter((n) => n.data.kind === "agent" || n.data.kind === "orchestrator").map((n) => n.id);

  const toggleTool = (t) => {
    const has = (d.tools || []).includes(t);
    patchNode(id, { tools: has ? d.tools.filter((x) => x !== t) : [...(d.tools || []), t] });
  };

  return (
    <div
      className="panel"
      style={{ position: "absolute", top: 72, right: 16, bottom: 16, width: 300, zIndex: 18 }}
    >
      <div className="panel-head" style={{ cursor: "default" }}>
        <span className="panel-title">Inspector</span>
        {(d.kind === "reflection" || d.kind === "comm") && (
          <button className="chip-toggle" onClick={deleteSelected}>delete</button>
        )}
      </div>
      <div className="panel-body inspector">
        <h3>{d.label}</h3>
        <div className="sub">{d.kind}{d.agent ? ` · ${d.agent}` : ""}</div>

        <label>Label</label>
        <input className="field" value={d.label} onChange={(e) => patchNode(id, { label: e.target.value })} />

        {(d.kind === "agent" || d.kind === "orchestrator") && (
          <>
            <label>Model</label>
            <select value={d.model} onChange={(e) => patchNode(id, { model: e.target.value })}>
              {MODELS.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>

            <label>Tools (swap in / out)</label>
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

        {d.kind === "reflection" && (
          <>
            <label>After step</label>
            <input className="field" value={d.after || ""} placeholder="e.g. demo-builder"
                   onChange={(e) => patchNode(id, { after: e.target.value })} />
            <label>Focus / note</label>
            <textarea rows={3} value={d.note || ""} placeholder="What should this reflection check?"
                      onChange={(e) => patchNode(id, { note: e.target.value })} />
          </>
        )}

        {d.kind === "comm" && (
          <>
            <label>From agent</label>
            <select value={d.from} onChange={(e) => patchNode(id, { from: e.target.value })}>
              {agentIds.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
            <label>To agent</label>
            <select value={d.to} onChange={(e) => patchNode(id, { to: e.target.value })}>
              {agentIds.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
            <label>About</label>
            <textarea rows={3} value={d.note || ""} placeholder="What should they exchange?"
                      onChange={(e) => patchNode(id, { note: e.target.value })} />
          </>
        )}
      </div>
    </div>
  );
}
