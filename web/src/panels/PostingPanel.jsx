import { Rnd } from "react-rnd";
import { useStore } from "../state/store";

// Movable panel where you paste the Upwork posting + your notes. On Run, this
// text is sent to the workflow as the input after the slash command.
export default function PostingPanel() {
  const posting = useStore((s) => s.posting);
  const setPosting = useStore((s) => s.setPosting);

  return (
    <Rnd
      default={{ x: 24, y: 72, width: 360, height: 190 }}
      minWidth={260}
      minHeight={120}
      bounds="parent"
      dragHandleClassName="panel-head"
      className="panel"
      style={{ zIndex: 19 }}
    >
      <div className="panel-inner">
      <div className="panel-head">
        <span className="panel-title">Posting</span>
        <span className="node-kind">sent after the command</span>
      </div>
      <div className="panel-body posting-body">
        <textarea
          value={posting}
          onChange={(e) => setPosting(e.target.value)}
          placeholder="Paste the Upwork posting and any notes here. On Run this becomes the input the orchestrator reads (after /upwork-proposal)."
        />
      </div>
      </div>
    </Rnd>
  );
}
