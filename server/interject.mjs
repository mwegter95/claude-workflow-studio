// interject.mjs - mid-run interjection plumbing.
//
// Lets a human type a message while a live node is running and have it delivered
// to that node's Claude query as an additional user message. The SDK runs each
// node in streaming-input mode (see node-live.mjs); an interjection is queued in
// that node's mailbox and the agent picks it up at its next turn boundary, then
// continues its task with the new input. Messages typed between nodes are held
// and handed to the next node that runs.

function preview(t) {
  const s = String(t).replace(/\s+/g, " ").trim();
  return s.length > 90 ? s.slice(0, 87) + "..." : s;
}

// Run-level router. One hub per run; the engine attaches the currently-running
// live node's mailbox so the hub knows where to deliver.
export function makeInterjectionHub(emit) {
  let activeSink = null;
  let activeNodeId = null;
  const pending = []; // interjections that arrived with no node running

  function push(text) {
    const t = String(text || "").trim();
    if (!t) return false;
    if (activeSink && activeSink.push(t)) {
      emit({ type: "interject:queued", nodeId: activeNodeId, text: t });
      emit({ type: "log", channel: "system", nodeId: activeNodeId, text: `interjection received, waiting to be processed by "${activeNodeId}" at its next turn: ${preview(t)}` });
      return true;
    }
    pending.push(t);
    emit({ type: "interject:queued", nodeId: null, text: t });
    emit({ type: "log", channel: "system", text: `interjection queued, waiting for the next step to run: ${preview(t)}` });
    return true;
  }

  function attach(nodeId, sink) {
    activeSink = sink;
    activeNodeId = nodeId;
    while (pending.length) {
      const t = pending.shift();
      sink.push(t);
      emit({ type: "log", channel: "system", nodeId, text: `delivering queued interjection to "${nodeId}": ${preview(t)}` });
    }
  }

  function detach(nodeId) {
    if (activeNodeId !== nodeId) return;
    if (activeSink) for (const t of activeSink.drainUndelivered()) pending.unshift(t);
    activeSink = null;
    activeNodeId = null;
  }

  return { push, attach, detach };
}

// A node's input mailbox: an async source the node's streaming-input generator
// pulls from. push() adds an interjection; close() ends the stream so the node
// finishes once its current turn is done and nothing is pending. pushedCount
// lets the node know how many extra turns to expect; setNotify lets it interrupt
// the running turn the instant an interjection arrives.
export function makeMailbox() {
  const queue = []; // interjections not yet pulled by the SDK
  const waiters = [];
  let closed = false;
  let pushedCount = 0;
  let notify = null;
  return {
    push(text) {
      if (closed) return false;
      const t = String(text);
      pushedCount++;
      if (waiters.length) waiters.shift()({ value: t, done: false });
      else queue.push(t);
      if (notify) { try { notify(); } catch {} }
      return true;
    },
    pull() {
      if (queue.length) return Promise.resolve({ value: queue.shift(), done: false });
      if (closed) return Promise.resolve({ value: undefined, done: true });
      return new Promise((resolve) => waiters.push(resolve));
    },
    get size() {
      return queue.length;
    },
    get pushedCount() {
      return pushedCount;
    },
    setNotify(fn) {
      notify = fn;
    },
    drainUndelivered() {
      return queue.splice(0);
    },
    close() {
      if (closed) return;
      closed = true;
      while (waiters.length) waiters.shift()({ value: undefined, done: true });
    },
  };
}
