import { useEffect } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import Canvas from "./graph/Canvas";
import Toolbar from "./panels/Toolbar";
import LogsPanel from "./panels/LogsPanel";
import Inspector from "./panels/Inspector";
import ApprovalModal from "./panels/ApprovalModal";
import PostingPanel from "./panels/PostingPanel";
import { connectWs } from "./ws";

export default function App() {
  useEffect(() => {
    connectWs();
  }, []);

  return (
    <ReactFlowProvider>
      <div className="studio">
        <Toolbar />
        <Canvas />
        <Inspector />
        <PostingPanel />
        <LogsPanel />
        <ApprovalModal />
      </div>
    </ReactFlowProvider>
  );
}
