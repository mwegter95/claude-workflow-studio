import { useEffect, useState } from "react";
import { Rnd } from "react-rnd";
import { useStore } from "../state/store";
import { loadRun } from "../ws";

export default function RunsPanel() {
  const open = useStore((s) => s.runsOpen);
  const setRunsOpen = useStore((s) => s.setRunsOpen);
  const [runs, setRuns] = useState([]);

  useEffect(() => {
    if (!open) return;
    fetch("/api/runs")
      .then((r) => r.json())
      .then((d) => setRuns(d.runs || []))
      .catch(() => setRuns([]));
  }, [open]);

  if (!open) return null;
  const fmt = (t) => (t ? new Date(t).toLocaleString() : "—");

  return (
    <Rnd
      default={{ x: Math.max(20, window.innerWidth / 2 - 250), y: 110, width: 500, height: 380 }}
      minWidth={340}
      minHeight={200}
      bounds="parent"
      dragHandleClassName="panel-head"
      className="panel"
      style={{ zIndex: 40 }}
    >
      <div className="panel-inner">
        <div className="panel-head">
          <span className="panel-title">Load run</span>
          <button className="chip-toggle" onClick={() => setRunsOpen(false)}>close</button>
        </div>
        <div className="panel-body" style={{ padding: 8 }}>
          {runs.length === 0 ? (
            <div className="empty-hint">No saved runs yet. Start a run and it will appear here.</div>
          ) : (
            runs.map((r) => (
              <div key={r.slug} className="run-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="run-slug">{r.slug}</div>
                  <div className="run-meta">
                    {r.mode} · <span className={`run-status run-status--${r.status}`}>{r.status}</span> · {fmt(r.startedAt)}
                  </div>
                </div>
                <button className="btn ghost" onClick={() => { loadRun(r.slug); setRunsOpen(false); }}>
                  Load
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </Rnd>
  );
}
