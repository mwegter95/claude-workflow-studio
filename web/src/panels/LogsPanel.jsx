import { useEffect, useRef, useState } from "react";
import { Rnd } from "react-rnd";
import { useStore } from "../state/store";
import { decideApproval } from "../ws";

const CHANNELS = ["thinking", "text", "tool", "result", "system", "approval"];

export default function LogsPanel() {
  const logs = useStore((s) => s.logs);
  const [on, setOn] = useState(() => Object.fromEntries(CHANNELS.map((c) => [c, true])));
  const bodyRef = useRef(null);
  const stick = useRef(true);

  // Auto-scroll to bottom unless the user scrolled up.
  useEffect(() => {
    const el = bodyRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [logs]);

  const onScroll = () => {
    const el = bodyRef.current;
    if (!el) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  const shown = logs.filter((l) => on[l.channel] ?? true);

  return (
    <Rnd
      default={{ x: 24, y: window.innerHeight - 340, width: 560, height: 300 }}
      minWidth={320}
      minHeight={160}
      bounds="parent"
      dragHandleClassName="panel-head"
      className="panel"
      style={{ zIndex: 20 }}
    >
      <div className="panel-inner">
      <div className="panel-head">
        <span className="panel-title">Logs · {shown.length}</span>
        <div className="logs-filter" style={{ border: "none", padding: 0 }}>
          {CHANNELS.map((c) => (
            <button
              key={c}
              className={`chip-toggle ${on[c] ? "on" : ""}`}
              onClick={() => setOn((o) => ({ ...o, [c]: !o[c] }))}
            >
              {c}
            </button>
          ))}
        </div>
      </div>
      <div className="panel-body logs" ref={bodyRef} onScroll={onScroll}>
        {shown.length === 0 ? (
          <div className="empty-hint">No logs yet. Press Run to start a pass.</div>
        ) : (
          shown.map((l) =>
            l.channel === "approval" ? (
              <div className="log-row approval" key={l.id}>
                <span className="log-node">{l.nodeId}</span>
                <span className="log-text">{l.text}</span>
                {l.pending && (
                  <span className="log-approve">
                    <button onClick={() => decideApproval(l.approvalId, "deny")}>deny</button>
                    <button className="allow" onClick={() => decideApproval(l.approvalId, "allow")}>allow</button>
                  </span>
                )}
              </div>
            ) : (
              <div className={`log-row ${l.channel}`} key={l.id}>
                <span className="log-node">{l.nodeId}</span>
                <span className="log-text">{l.text}</span>
              </div>
            )
          )
        )}
      </div>
      </div>
    </Rnd>
  );
}
