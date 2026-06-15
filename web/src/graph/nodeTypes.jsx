import { Handle, Position } from "@xyflow/react";
import { fmtTokens } from "../util";

const KIND_LABEL = {
  input: "input",
  orchestrator: "start",
  agent: "agent",
  eval: "eval · check",
  reflection: "reflection · check",
  gate: "gate · check",
  supervisor: "CEO · supervisor",
  end: "end",
};

function ToolList({ tools }) {
  if (!tools?.length) return null;
  return (
    <div className="node-tools">
      {tools.slice(0, 6).map((t) => (
        <span className="tool-chip" key={t}>{t.replace(/^mcp__[^_]+__/, "")}</span>
      ))}
    </div>
  );
}

function WfNode({ data, selected }) {
  const k = data.kind;
  const isAgent = k === "agent" || k === "orchestrator";
  const isCheck = k === "eval" || k === "reflection" || k === "gate" || k === "supervisor";
  const cls = ["node", k, data.runState, selected ? "selected" : ""].filter(Boolean).join(" ");

  return (
    <div className={cls} style={{ "--node-color": data.color }}>
      <span className="node-step" title="step">{data.step}</span>
      <Handle type="target" position={Position.Top} />

      <div className="node-head">
        <span className="node-title">{data.label}</span>
        <span className="node-head-right">
          {data.tokens ? <span className="node-tokens">{fmtTokens(data.tokens)} tok</span> : null}
          <span className="node-status-dot" />
        </span>
      </div>

      <div className="node-head" style={{ marginBottom: isAgent || isCheck ? 8 : 0 }}>
        <span className="node-kind">{KIND_LABEL[k] || k}</span>
        {isAgent && <span className="node-model">{data.model}</span>}
      </div>

      {isAgent && <ToolList tools={data.tools} />}
      {isCheck && (
        <div className="tool-chip" style={{ display: "block", whiteSpace: "normal" }}>
          {data.note ? data.note : "verdict routes pass / fail"}
        </div>
      )}

      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}

export const nodeTypes = { wf: WfNode };
