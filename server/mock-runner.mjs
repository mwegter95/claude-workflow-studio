// mock-runner.mjs - a canned run that drives the whole cockpit without calling
// the API. It uses the REAL permission gate, so the approval flow you see in
// mock mode is the same code path as a live run.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SCRIPT = [
  {
    node: "intake",
    thinking: "Reading the posting. Pulling out every explicit requirement as its own R# item.",
    logs: [
      ["tool", "Read upwork-runs/dog-grooming/input.md"],
      ["text", "Found 6 explicit requirements. Variable appointment length (R4) is the differentiator."],
      ["result", "wrote brief.json (6 requirements, 3 demo concepts)"],
    ],
  },
  {
    node: "planner",
    thinking: "Lean full. Hero feature = slot length by dog size + service. 2 supporting features max.",
    logs: [
      ["text", "Chosen concept: D1 booking widget. Frontend-only, mock availability."],
      ["result", "wrote plan.md (out-of-scope list + requirement matrix)"],
    ],
  },
  {
    node: "researcher",
    thinking: "Need realistic groom durations and a clean scaffold to clone.",
    logs: [
      ["tool", "WebSearch dog grooming appointment durations by breed size"],
      ["text", "Clone the life-dashboard static pattern. Durations: bath 30m, full 60-90m, works +30m."],
      ["result", "wrote research.md (scaffold pointer + mock data)"],
    ],
  },
  {
    node: "demo-builder",
    thinking: "Scaffolding the widget, then I will reset the demo's local sample DB.",
    logs: [["tool", "Write public/demos/dog-grooming/index.html"]],
    danger: {
      tool: "Bash",
      input: { command: 'sqlite3 ../mw-backend/data/mw.db "DELETE FROM bookings"' },
      onAllow: ["result", "cleared sample bookings, reseeded demo slots"],
      onDeny: ["text", "Approval denied. Falling back to in-memory mock data, no DB touched."],
    },
    after: [["result", "npm run build passed, demo serves 200 at /demos/dog-grooming/"]],
  },
  {
    node: "media-capture",
    thinking: "Capturing the hero flow: pick 'the works' for a large dog, watch the slot length change.",
    logs: [
      ["tool", "node scripts/capture.mjs --slug dog-grooming"],
      ["result", "hero.png + 3 step stills + demo.webm written"],
    ],
  },
  {
    node: "proposal-writer",
    thinking: "Cover letter leads with R4. No em dashes. Demo link in both the letter and the deck.",
    logs: [
      ["text", "Drafting cover letter in Michael's voice, then the one-pager, then the deck."],
      ["result", "wrote cover-letter.md, one-pager.html, deck.pptx"],
    ],
  },
  {
    node: "evaluator",
    thinking: "Scoring against the rubric. All 6 hard gates, then soft scores.",
    logs: [
      ["tool", "node scripts/link-check.mjs http://localhost:5050/"],
      ["text", "H1-H6 all pass. Soft scores average 4.4. Empty fix list."],
      ["result", "wrote eval-report.md (PASS)"],
    ],
  },
];

// Synthetic per-node token usage so the meter is demonstrable in mock mode.
const TOKENS = {
  intake: { input: 4200, output: 900 },
  planner: { input: 6100, output: 1400 },
  researcher: { input: 9800, output: 2100 },
  "demo-builder": { input: 18400, output: 6200 },
  "media-capture": { input: 3100, output: 600 },
  "proposal-writer": { input: 12600, output: 4800 },
  evaluator: { input: 7400, output: 1500 },
};

export async function runMock({ emit, gate, overlay, signal }) {
  const runId = "mock-" + Date.now();
  emit({ type: "run:started", runId });
  emit({ type: "node:enter", nodeId: "orchestrator", label: "Orchestrator" });
  const models = (overlay?.nodes || []).map(
    (n) => `${n.kind === "orchestrator" ? "main" : n.agent || n.id}=${n.model || "inherit"}`
  );
  emit({
    type: "log",
    channel: "system",
    nodeId: "orchestrator",
    text: "Models -> " + (models.length ? models.join(", ") : "Claude Code defaults"),
  });
  emit({ type: "log", channel: "system", nodeId: "orchestrator", text: "Dispatching the pipeline (mock run)." });
  await sleep(500);

  let prev = "orchestrator";
  let totalIn = 0;
  let totalOut = 0;
  for (const step of SCRIPT) {
    if (signal?.aborted) break;
    emit({ type: "edge:active", from: prev, to: step.node });
    emit({ type: "node:enter", nodeId: step.node, label: step.node });
    if (step.thinking) {
      emit({ type: "log", channel: "thinking", nodeId: step.node, text: step.thinking });
    }
    await sleep(450);

    for (const [channel, text] of step.logs || []) {
      if (signal?.aborted) break;
      emit({ type: channel === "tool" ? "tool:use" : "log", channel, nodeId: step.node, text, name: channel === "tool" ? text.split(" ")[0] : undefined });
      await sleep(380);
    }

    if (step.danger) {
      emit({ type: "log", channel: "system", nodeId: step.node, text: "Requesting approval for a flagged action." });
      const res = await gate.canUseTool(step.danger.tool, step.danger.input, { signal });
      const allowed = res.behavior === "allow";
      const [ch, tx] = allowed ? step.danger.onAllow : step.danger.onDeny;
      emit({ type: "log", channel: ch, nodeId: step.node, text: tx });
      await sleep(350);
    }

    for (const [channel, text] of step.after || []) {
      emit({ type: "log", channel, nodeId: step.node, text });
      await sleep(300);
    }

    const u = TOKENS[step.node];
    if (u) {
      totalIn += u.input;
      totalOut += u.output;
      emit({ type: "usage", nodeId: step.node, input: u.input, output: u.output });
    }
    emit({ type: "node:exit", nodeId: step.node, status: "ok" });
    prev = step.node;
  }

  // Rough blended cost estimate (sonnet-ish) just for the mock meter.
  const costUsd = Number(((totalIn * 3 + totalOut * 15) / 1e6).toFixed(4));
  emit({ type: "usage:total", input: totalIn, output: totalOut, costUsd });

  emit({ type: "edge:active", from: prev, to: "orchestrator" });
  emit({ type: "node:exit", nodeId: "orchestrator", status: signal?.aborted ? "aborted" : "ok" });
  emit({ type: "run:finished", runId, status: signal?.aborted ? "aborted" : "completed" });
}
