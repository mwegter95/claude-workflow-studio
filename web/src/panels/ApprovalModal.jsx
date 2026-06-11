import { Rnd } from "react-rnd";
import { useStore } from "../state/store";
import { decideApproval } from "../ws";

function cmdText(input) {
  if (input?.command) return input.command;
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
}

export default function ApprovalModal() {
  const approvals = useStore((s) => s.approvals);
  if (!approvals.length) return null;

  return (
    <>
      {approvals.map((a, i) => (
        <Rnd
          key={a.approvalId}
          default={{
            x: window.innerWidth / 2 - 210 + i * 26,
            y: 120 + i * 26,
            width: 420,
            height: "auto",
          }}
          bounds="parent"
          enableResizing={false}
          dragHandleClassName="panel-head"
          className="panel approval"
        >
          <div className="panel-head">
            <span className="panel-title">Approval needed · {a.toolName}</span>
          </div>
          <div className="approval-body">
            <div className="approval-reason">{a.reason}</div>
            <div className="approval-cmd">{cmdText(a.input)}</div>
            <div className="approval-actions">
              <button className="btn ghost" onClick={() => decideApproval(a.approvalId, "deny")}>
                Deny
              </button>
              <button className="btn danger" onClick={() => decideApproval(a.approvalId, "allow")}>
                Allow once
              </button>
            </div>
          </div>
        </Rnd>
      ))}
    </>
  );
}
