import { ReactFlow, Background, Controls, MiniMap } from "@xyflow/react";
import { useStore } from "../state/store";
import { nodeTypes } from "./nodeTypes";
import WfEdge from "./CustomEdge";

const edgeTypes = { wf: WfEdge };
const ARROWS = [
  ["wf-arrow-always", "#3a3848"],
  ["wf-arrow-pass", "#6ed46a"],
  ["wf-arrow-fail", "#e83828"],
];

export default function Canvas() {
  const nodes = useStore((s) => s.nodes);
  const edges = useStore((s) => s.edges);
  const onNodesChange = useStore((s) => s.onNodesChange);
  const onEdgesChange = useStore((s) => s.onEdgesChange);
  const onConnect = useStore((s) => s.onConnect);
  const setSelected = useStore((s) => s.setSelected);
  const setSelectedEdge = useStore((s) => s.setSelectedEdge);

  return (
    <div className="canvas-wrap">
      {/* Arrow markers (referenced by the custom edge via url(#id)) */}
      <svg style={{ position: "absolute", width: 0, height: 0 }}>
        <defs>
          {ARROWS.map(([id, color]) => (
            <marker key={id} id={id} markerWidth="12" markerHeight="12" refX="9" refY="5" orient="auto" markerUnits="strokeWidth">
              <path d="M0,0 L10,5 L0,10 z" fill={color} />
            </marker>
          ))}
        </defs>
      </svg>

      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        defaultEdgeOptions={{ type: "wf" }}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onNodeClick={(_, n) => setSelected(n.id)}
        onEdgeClick={(_, e) => setSelectedEdge(e.id)}
        onPaneClick={() => { setSelected(null); setSelectedEdge(null); }}
        deleteKeyCode={null}
        panOnScroll
        selectionOnDrag
        panOnDrag={[1, 2]}
        minZoom={0.2}
        maxZoom={1.8}
        fitView
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={26} size={1} color="#2c2a38" />
        <Controls showInteractive={false} />
        <MiniMap
          pannable
          zoomable
          nodeColor={(n) => n.data?.color || "#3a3848"}
          maskColor="rgba(18,17,24,0.7)"
          style={{ background: "#191720", border: "1px solid #2c2a38" }}
        />
      </ReactFlow>
    </div>
  );
}
