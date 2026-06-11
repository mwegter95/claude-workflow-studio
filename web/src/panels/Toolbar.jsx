import { useStore } from "../state/store";
import { startRun, stopRun } from "../ws";
import { fmtTokens, fmtCost } from "../util";

export default function Toolbar() {
  const mode = useStore((s) => s.mode);
  const runState = useStore((s) => s.runState);
  const prompt = useStore((s) => s.prompt);
  const setPrompt = useStore((s) => s.setPrompt);
  const addReflection = useStore((s) => s.addReflection);
  const addComm = useStore((s) => s.addComm);
  const toOverlay = useStore((s) => s.toOverlay);
  const usage = useStore((s) => s.usageTotal);
  const nodes = useStore((s) => s.nodes);
  const mainModel = nodes.find((n) => n.data.kind === "orchestrator")?.data.model || "inherit";
  const running = runState === "running";

  const save = async () => {
    await fetch("/api/overlay/default", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(toOverlay()),
    }).catch(() => {});
  };

  return (
    <div className="toolbar">
      <span className="brand">Claude Workflow Studio<span className="dot">.</span></span>
      <span className={`mode ${mode}`}>{mode}</span>
      <span className="mode" title="Main model — set it on the Orchestrator node. Subagents set to 'inherit' use this.">
        model: {mainModel === "inherit" ? "default" : mainModel}
      </span>
      <input
        className="prompt"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        placeholder="/upwork-proposal  (paste the posting + notes)"
      />
      <button className="btn ghost" onClick={addReflection} disabled={running}>+ Reflection</button>
      <button className="btn ghost" onClick={addComm} disabled={running}>+ Channel</button>
      <button className="btn ghost" onClick={save} disabled={running}>Save</button>
      <span className="usage-hud">
        <b>{fmtTokens(usage.input + usage.output)}</b> tok · <b>{fmtCost(usage.costUsd)}</b>
      </span>
      {running ? (
        <button className="btn danger" onClick={stopRun}>Stop</button>
      ) : (
        <button className="btn primary" onClick={startRun}>Run</button>
      )}
    </div>
  );
}
