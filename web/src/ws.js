import { useStore } from "./state/store";

let socket = null;
let reconnectTimer = null;

export function connectWs() {
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return socket;
  }
  const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
  socket = new WebSocket(url);

  socket.onmessage = (e) => {
    let msg;
    try {
      msg = JSON.parse(e.data);
    } catch {
      return;
    }
    if (msg.type === "replay") {
      useStore.getState().applyReplay(msg.events || []);
      return;
    }
    if (msg.type === "load") {
      const st = useStore.getState();
      st.loadFromOverlay(msg.overlay || { nodes: [], edges: [] }, st.currentOverlayName);
      st.applyReplay(msg.events || []);
      st.markRunLoaded();
      return;
    }
    useStore.getState().applyEvent(msg);
  };

  socket.onclose = () => {
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connectWs, 1500);
  };

  socket.onerror = () => socket && socket.close();

  return socket;
}

export function wsSend(obj) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(obj));
    return true;
  }
  return false;
}

export function startRun() {
  const { prompt, posting, toOverlay, mode, featureLevel } = useStore.getState();
  const full = posting && posting.trim() ? `${prompt}\n\n${posting.trim()}` : prompt;
  wsSend({ type: "run:start", prompt: full, overlay: toOverlay(), mock: mode === "mock", featureLevel });
}

export function improveRun() {
  // Re-run the last/loaded run incrementally with the prompt box as NEW
  // requirements/ideas. Reuses that run's dir; agents make small edits and write
  // versioned outputs (id2.out). Token-frugal by design.
  const { prompt, posting, toOverlay, mode, featureLevel } = useStore.getState();
  const full = posting && posting.trim() ? `${prompt}\n\n${posting.trim()}` : prompt;
  wsSend({ type: "run:improve", prompt: full, overlay: toOverlay(), mock: mode === "mock", featureLevel });
}

export function runFrom(fromNode, includeLogs = false) {
  // Re-run from a chosen step forward (that step + all downstream re-run even if
  // already finished); upstream cached outputs are kept. Reuses the last run.
  // includeLogs: hand the run-from step a tail of the prior run's log so it can
  // see where work left off (it gathers the rest of its context as it goes).
  const { toOverlay, mode, featureLevel } = useStore.getState();
  wsSend({ type: "run:from", fromNode, includeLogs: !!includeLogs, overlay: toOverlay(), mock: mode === "mock", featureLevel });
}

export function stopRun() {
  wsSend({ type: "run:stop" });
}

export function interject(text) {
  // Inject a message into the currently-running node. It is delivered to that
  // node's Claude query as additional user input and picked up at the agent's
  // next turn, so it continues its task with the new instruction.
  const t = (text || "").trim();
  if (!t) return false;
  return wsSend({ type: "run:interject", text: t });
}

export function loadRun(slug) {
  wsSend({ type: "run:load", slug });
}

export function resumeRun() {
  // Reuse the saved session; send the current overlay so any model/tool tweaks
  // (e.g. switching to a cheaper model to finish) apply on resume.
  const { toOverlay, mode, featureLevel } = useStore.getState();
  wsSend({ type: "run:resume", overlay: toOverlay(), mock: mode === "mock", featureLevel });
}

export function decideApproval(approvalId, decision, note) {
  wsSend({ type: "approval:decision", approvalId, decision, note });
}
