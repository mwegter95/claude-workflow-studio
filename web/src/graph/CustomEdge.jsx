import { useState } from "react";
import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath } from "@xyflow/react";
import { useStore } from "../state/store";
import { EDGE_COLORS } from "./defaultOverlay";

const INSERT_KINDS = ["agent", "eval", "reflection", "gate"];

export default function WfEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data }) {
  const [path, labelX, labelY] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const kind = data?.kind || "always";
  const color = EDGE_COLORS[kind] || EDGE_COLORS.always;
  const insertOnEdge = useStore((s) => s.insertOnEdge);
  const selectedEdgeId = useStore((s) => s.selectedEdgeId);
  const isSel = selectedEdgeId === id;
  const active = !!data?.active;
  const stroke = isSel || active ? "var(--accent)" : color;
  const [menu, setMenu] = useState(false);

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={`url(#wf-arrow-${kind})`}
        className={active ? "edge-active" : ""}
        style={{ stroke, strokeWidth: isSel || active ? 3 : 2 }}
      />
      <EdgeLabelRenderer>
        <div className="edge-tools" style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}>
          {kind !== "always" && <span className="edge-kind" style={{ color }}>{kind}</span>}
          <button
            className="edge-add"
            title="Insert a node here"
            onClick={(e) => { e.stopPropagation(); setMenu((m) => !m); }}
          >
            +
          </button>
          {menu && (
            <div className="edge-menu" onMouseLeave={() => setMenu(false)}>
              {INSERT_KINDS.map((k) => (
                <button key={k} onClick={(e) => { e.stopPropagation(); insertOnEdge(id, k); setMenu(false); }}>
                  + {k}
                </button>
              ))}
            </div>
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}
