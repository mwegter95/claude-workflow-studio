import { useEffect, useState } from "react";
import { useStore } from "../state/store";
import { startRun, stopRun, resumeRun, improveRun, runFrom } from "../ws";
import { fmtTokens, fmtCost } from "../util";

export default function Toolbar() {
  const [saveMsg, setSaveMsg] = useState("");
  const [overlays, setOverlays] = useState(["default"]);
  const [fromStep, setFromStep] = useState("");
  const [fromLogs, setFromLogs] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const mode = useStore((s) => s.mode);
  const runState = useStore((s) => s.runState);
  const prompt = useStore((s) => s.prompt);
  const setPrompt = useStore((s) => s.setPrompt);
  const addNode = useStore((s) => s.addNode);
  const relayout = useStore((s) => s.relayout);
  const toOverlay = useStore((s) => s.toOverlay);
  const loadFromOverlay = useStore((s) => s.loadFromOverlay);
  const currentOverlayName = useStore((s) => s.currentOverlayName);
  const setCurrentOverlayName = useStore((s) => s.setCurrentOverlayName);
  const usage = useStore((s) => s.usageTotal);
  const resumable = useStore((s) => s.resumable);
  const setRunsOpen = useStore((s) => s.setRunsOpen);
  const toggleMode = useStore((s) => s.toggleMode);
  const featureLevel = useStore((s) => s.featureLevel);
  const setFeatureLevel = useStore((s) => s.setFeatureLevel);
  const nodes = useStore((s) => s.nodes);
  const mainModel = nodes.find((n) => n.data.kind === "orchestrator")?.data.model || "inherit";
  const running = runState === "running";

  const helloCount = useStore((s) => s.helloCount);
  const [overlaysOk, setOverlaysOk] = useState(true);
  const refreshOverlays = () =>
    fetch("/api/overlays")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status))))
      .then((d) => { setOverlays(d.overlays || ["default"]); setOverlaysOk(true); })
      .catch((e) => { console.warn("layout list fetch failed:", e); setOverlaysOk(false); });

  // Refetch on mount and whenever the backend (re)connects, so the list is never
  // stuck at the fallback if the page loaded before the server was ready.
  useEffect(() => { refreshOverlays(); }, [helloCount]);

  const flash = (m) => { setSaveMsg(m); setTimeout(() => setSaveMsg(""), 1600); };

  const saveTo = async (name) => {
    setSaveMsg("Saving…");
    try {
      const r = await fetch(`/api/overlay/${encodeURIComponent(name)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(toOverlay()),
      });
      flash(r.ok ? "Saved ✓" : "Save failed");
    } catch {
      flash("Save failed");
    }
  };

  const save = () => saveTo(currentOverlayName || "default");

  const saveAs = async () => {
    const raw = window.prompt("Save layout as:", currentOverlayName === "default" ? "" : currentOverlayName);
    if (!raw) return;
    const name = raw.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "layout";
    await saveTo(name);
    setCurrentOverlayName(name);
    await refreshOverlays();
  };

  const loadLayout = async (name) => {
    if (!name) return;
    try {
      const data = await fetch(`/api/overlay/${encodeURIComponent(name)}`).then((r) => (r.ok ? r.json() : null));
      if (data) {
        loadFromOverlay(data, name);
        try { localStorage.setItem("cws_last_layout", name); } catch {}
      }
    } catch {}
  };

  // On first load, restore the most recently loaded layout (not just "default").
  useEffect(() => {
    let last;
    try { last = localStorage.getItem("cws_last_layout"); } catch {}
    if (last && last !== "default") loadLayout(last);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="toolbar">
      <span className="brand">Claude Workflow Studio<span className="dot">.</span></span>
      <button
        className={`mode mode-toggle ${mode}`}
        onClick={toggleMode}
        disabled={running}
        title="Click to switch runs between live (calls Claude) and mock (canned, no API)."
      >
        {mode}
      </button>
      <span className="mode" title="Main model — set on the Orchestrator/start node; inherit agents follow it.">
        model: {mainModel === "inherit" ? "default" : mainModel}
      </span>
      <span className="feature" title="How feature-rich / fully functional the app should be. 1 = minimal prototype, 10 = full production-quality app. Sent to every step.">
        feat
        <input type="range" min="1" max="10" value={featureLevel} disabled={running}
               onChange={(e) => setFeatureLevel(Number(e.target.value))} />
        <b>{featureLevel}</b>
      </span>
      <input className="prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="/upwork-proposal" />

      <div className="palette" title="Saved layouts">
        <select
          className="layout-select"
          value={overlays.includes(currentOverlayName) ? currentOverlayName : ""}
          onChange={(e) => loadLayout(e.target.value)}
          onFocus={refreshOverlays}
          onMouseDown={refreshOverlays}
          disabled={running}
        >
          {!overlays.includes(currentOverlayName) && <option value="">{currentOverlayName}*</option>}
          {overlays.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        {!overlaysOk && <span className="api-warn" title="Could not reach /api/overlays — is the backend running and current?">backend?</span>}
        <div className="tb-more">
          <button className="btn ghost" onClick={() => setEditOpen((o) => !o)} disabled={running} title="Edit & save tools">✎ ▾</button>
          {editOpen && (
            <div className="tb-menu" onMouseLeave={() => setEditOpen(false)}>
              <button className="btn ghost" onClick={() => addNode("agent")} disabled={running}>+ Agent</button>
              <button className="btn ghost" onClick={() => addNode("eval")} disabled={running}>+ Eval</button>
              <button className="btn ghost" onClick={() => addNode("reflection")} disabled={running}>+ Reflect</button>
              <button className="btn ghost" onClick={() => addNode("gate")} disabled={running}>+ Gate</button>
              <button className="btn ghost" onClick={relayout} disabled={running}>Tidy (auto-layout)</button>
              <button className="btn ghost" onClick={refreshOverlays}>↻ Refresh layouts</button>
              <button className="btn ghost" onClick={save} disabled={running}>{saveMsg || "Save"}</button>
              <button className="btn ghost" onClick={() => { saveAs(); setEditOpen(false); }} disabled={running}>Save as…</button>
            </div>
          )}
        </div>
      </div>

      <span className="usage-hud">
        <b>{fmtTokens(usage.input + usage.output)}</b> tok · <b>{fmtCost(usage.costUsd)}</b>
      </span>
      <button className="btn ghost" onClick={() => setRunsOpen(true)} disabled={running} title="Load a past run and continue it">Load run</button>
      {!running && resumable && (
        <button className="btn" onClick={resumeRun} title="Continue the last run, skipping finished steps">Resume</button>
      )}
      {!running && resumable && (
        <button className="btn" onClick={improveRun} title="Re-run the last run with the prompt box as new requirements; small edits, versioned outputs (id2.out)">Improve</button>
      )}
      {!running && resumable && (
        <>
          <select className="btn ghost" value={fromStep} onChange={(e) => setFromStep(e.target.value)} title="Pick a step to re-run from">
            <option value="">from step…</option>
            {nodes.map((n) => (
              <option key={n.id} value={n.id}>{n.data?.label || n.id}</option>
            ))}
          </select>
          <label className="from-logs" title="Hand the run-from step a tail of the prior run's log so it sees the last thing it was working on, then gathers the rest of its context as it goes. It does not read the whole log.">
            <input type="checkbox" checked={fromLogs} onChange={(e) => setFromLogs(e.target.checked)} />
            incl. logs
          </label>
          <button
            className="btn"
            disabled={!fromStep}
            onClick={() => runFrom(fromStep, fromLogs)}
            title="Re-run this step and every step after it, even if already finished (earlier steps stay cached)"
          >Run from</button>
        </>
      )}
      {running ? (
        <button className="btn danger" onClick={stopRun}>Stop</button>
      ) : (
        <button className="btn primary" onClick={startRun}>Run</button>
      )}
    </div>
  );
}
