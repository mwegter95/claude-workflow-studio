import { useState } from "react";
import { useStore } from "../state/store";
import { startRun, stopRun, resumeRun } from "../ws";
import { fmtTokens, fmtCost } from "../util";

export default function Toolbar() {
  const [saveMsg, setSaveMsg] = useState("");
  const mode = useStore((s) => s.mode);
  const runState = useStore((s) => s.runState);
  const prompt = useStore((s) => s.prompt);
  const setPrompt = useStore((s) => s.setPrompt);
  const addNode = useStore((s) => s.addNode);
  const relayout = useStore((s) => s.relayout);
  const toOverlay = useStore((s) => s.toOverlay);
  const usage = useStore((s) => s.usageTotal);
  const resumable = useStore((s) => s.resumable);
  const nodes = useStore((s) => s.nodes);
  const mainModel = nodes.find((n) => n.data.kind === "orchestrator")?.data.model || "inherit";
  const running = runState === "running";

  const save = async () => {
    setSaveMsg("Saving…");
    try {
      const r = await fetch("/api/overlay/default", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(toOverlay()),
      });
      setSaveMsg(r.ok ? "Saved ✓" : "Save failed");
    } catch {
      setSaveMsg("Save failed");
    }
    setTimeout(() => setSaveMsg(""), 1600);
  };

  return (
    <div className="toolbar">
      <span className="brand">Claude Workflow Studio<span className="dot">.</span></span>
      <span className={`mode ${mode}`}>{mode}</span>
      <span className="mode" title="Main model — set on the Orchestrator/start node; inherit agents follow it.">
        model: {mainModel === "inherit" ? "default" : mainModel}
      </span>
      <input
        className="prompt"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        placeholder="/upwork-proposal"
      />

      <div className="palette">
        <button className="btn ghost" onClick={() => addNode("agent")} disabled={running} title="Add an agent node">+ Agent</button>
        <button className="btn ghost" onClick={() => addNode("eval")} disabled={running} title="Add an eval check">+ Eval</button>
        <button className="btn ghost" onClick={() => addNode("reflection")} disabled={running} title="Add a reflection check">+ Reflect</button>
        <button className="btn ghost" onClick={() => addNode("gate")} disabled={running} title="Add a gate/condition">+ Gate</button>
        <button className="btn ghost" onClick={relayout} disabled={running} title="Auto-layout the graph">Tidy</button>
      </div>

      <button className="btn ghost" onClick={save} disabled={running}>{saveMsg || "Save"}</button>
      <span className="usage-hud">
        <b>{fmtTokens(usage.input + usage.output)}</b> tok · <b>{fmtCost(usage.costUsd)}</b>
      </span>
      {!running && resumable && (
        <button className="btn" onClick={resumeRun} title="Continue the last run, skipping finished steps">Resume</button>
      )}
      {running ? (
        <button className="btn danger" onClick={stopRun}>Stop</button>
      ) : (
        <button className="btn primary" onClick={startRun}>Run</button>
      )}
    </div>
  );
}
