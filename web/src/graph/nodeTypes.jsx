import { Handle, Position } from "@xyflow/react";
import { fmtTokens } from "../util";

function cls(data, selected) {
  return ["node", data.kind, data.runState, selected ? "selected" : ""].filter(Boolean).join(" ");
}

function Shell({ data, selected, children }) {
  return (
    <div className={cls(data, selected)} style={{ "--node-color": data.color }}>
      <Handle type="target" position={Position.Top} />
      {children}
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}

function ToolList({ tools }) {
  if (!tools?.length) return null;
  return (
    <div className="node-tools">
      {tools.slice(0, 6).map((t) => (
        <span className="tool-chip" key={t}>
          {t.replace(/^mcp__[^_]+__/, "")}
        </span>
      ))}
    </div>
  );
}

export function AgentNode({ data, selected }) {
  return (
    <Shell data={data} selected={selected}>
      <div className="node-head">
        <span className="node-title">{data.label}</span>
        <span className="node-head-right">
          {data.tokens ? <span className="node-tokens">{fmtTokens(data.tokens)} tok</span> : null}
          <span className="node-status-dot" />
        </span>
      </div>
      <div className="node-head" style={{ marginBottom: 8 }}>
        <span className="node-kind">{data.kind}</span>
        <span className="node-model">{data.model}</span>
      </div>
      <ToolList tools={data.tools} />
    </Shell>
  );
}

export function OrchestratorNode({ data, selected }) {
  return (
    <Shell data={data} selected={selected}>
      <div className="node-head">
        <span className="node-title">{data.label}</span>
        <span className="node-head-right">
          {data.tokens ? <span className="node-tokens">{fmtTokens(data.tokens)} tok</span> : null}
          <span className="node-status-dot" />
        </span>
      </div>
      <div className="node-kind" style={{ marginBottom: 8 }}>dispatch · reflect · deploy</div>
      <ToolList tools={data.tools} />
    </Shell>
  );
}

export function ReflectionNode({ data, selected }) {
  return (
    <Shell data={data} selected={selected}>
      <div className="node-head">
        <span className="node-title">{data.label}</span>
        <span className="node-head-right">
          {data.tokens ? <span className="node-tokens">{fmtTokens(data.tokens)} tok</span> : null}
          <span className="node-status-dot" />
        </span>
      </div>
      <div className="node-kind" style={{ marginBottom: 6 }}>reflection point</div>
      <div className="tool-chip" style={{ display: "block", whiteSpace: "normal" }}>
        {data.note ? data.note : "critique output vs. brief"}
      </div>
    </Shell>
  );
}

export function CommNode({ data, selected }) {
  return (
    <Shell data={data} selected={selected}>
      <div className="node-head">
        <span className="node-title">{data.label}</span>
        <span className="node-head-right">
          {data.tokens ? <span className="node-tokens">{fmtTokens(data.tokens)} tok</span> : null}
          <span className="node-status-dot" />
        </span>
      </div>
      <div className="node-kind" style={{ marginBottom: 6 }}>
        {data.from} ↔ {data.to}
      </div>
      <div className="tool-chip" style={{ display: "block", whiteSpace: "normal" }}>
        {data.note ? data.note : "short message exchange"}
      </div>
    </Shell>
  );
}

export const nodeTypes = {
  agent: AgentNode,
  orchestrator: OrchestratorNode,
  reflection: ReflectionNode,
  comm: CommNode,
};
