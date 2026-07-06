// node-mock.mjs - a canned per-node runner for the engine. Emits the same events
// a live node would, so the whole cockpit (highlight, logs, usage, approvals,
// branching, loop-backs) is exercisable without any API calls.

import { writeFileSync } from "node:fs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const COND = new Set(["eval", "gate", "reflection", "supervisor"]);
const START = new Set(["input", "start"]);
const baseName = (p) => (p ? String(p).split(/[\\/]/).pop() : "");

const TOKENS = {
  orchestrator: { input: 8200, output: 2400 },
  intake: { input: 4200, output: 900 },
  planner: { input: 6100, output: 1400 },
  researcher: { input: 9800, output: 2100 },
  "demo-builder": { input: 18400, output: 6200 },
  "media-capture": { input: 3100, output: 600 },
  "proposal-writer": { input: 12600, output: 4800 },
  evaluator: { input: 7400, output: 1500 },
};

const THINK = {
  orchestrator: "Reading the posting, choosing a clean project slug, and setting the plan-of-attack.",
  intake: "Pulling every explicit requirement out of the posting.",
  planner: "Choosing the demo concept and the hero feature.",
  researcher: "Gathering domain facts and the scaffold to clone.",
  "demo-builder": "Scaffolding the demo, then wiring the hero feature.",
  "media-capture": "Capturing the hero flow as stills + a short clip.",
  "proposal-writer": "Drafting the cover letter, one-pager, and deck.",
  evaluator: "Scoring the package against the rubric.",
};

export async function mockNode(node, { emit, gate, signal, attempt, featureLevel, injectedNote, improve, outPath }) {
  const id = node.id;
  if (signal?.aborted) return { verdict: "pass" };
  if (improve && !START.has(node.kind) && node.kind !== "end") {
    emit({ type: "log", channel: "system", nodeId: id, text: `IMPROVE pass: small edits only -> ${baseName(outPath) || id + ".out"}` });
  }

  if (START.has(node.kind)) {
    emit({ type: "log", channel: "system", nodeId: id, text: "Input ready; handing the posting downstream." });
    await sleep(250);
    return { verdict: "pass" };
  }
  if (node.kind === "end") {
    emit({ type: "log", channel: "system", nodeId: id, text: "Reached end." });
    return { verdict: "pass" };
  }

  // Orchestrator does real startup planning before intake.
  if (node.kind === "orchestrator") {
    emit({ type: "log", channel: "thinking", nodeId: id, text: THINK.orchestrator });
    emit({ type: "log", channel: "system", nodeId: id, text: `Target feature richness: ${featureLevel ?? 7}/10.` });
    await sleep(450);
    emit({ type: "tool:use", nodeId: id, name: "Bash", text: "Bash: scaffold the run directory" });
    await sleep(380);
    emit({ type: "log", channel: "text", nodeId: id, text: "SLUG: dog-grooming-booking. Direction: a variable-length booking widget that prices by service + dog size." });
    await sleep(360);
    emit({ type: "log", channel: "result", nodeId: id, text: "wrote startup brief (orchestrator.out); intake will extract requirements next" });
    const uo = TOKENS.orchestrator;
    emit({ type: "usage", nodeId: id, input: uo.input, output: uo.output });
    await sleep(250);
    return { verdict: "pass" };
  }

  emit({ type: "log", channel: "thinking", nodeId: id, text: THINK[id] || `Working: ${node.label || id}.` });
  await sleep(320);
  if (node.note) {
    emit({ type: "log", channel: "text", nodeId: id, text: `Following extra instructions: ${node.note}` });
    await sleep(220);
  }
  if (injectedNote) {
    emit({ type: "log", channel: "text", nodeId: id, text: `Incorporating CEO redirect note: ${injectedNote}` });
    await sleep(200);
  }
  emit({ type: "tool:use", nodeId: id, name: "Read", text: `Read inputs for ${node.label || id}` });
  await sleep(280);

  // The demo builder attempts a flagged action -> approval gate round-trip.
  if (id === "demo-builder") {
    emit({ type: "log", channel: "system", nodeId: id, text: "Requesting approval for a flagged action." });
    const res = await gate.canUseTool("Bash", { command: 'sqlite3 ../mw-backend/data/mw.db "DELETE FROM bookings"' }, { signal });
    const allowed = res.behavior === "allow";
    emit({
      type: "log",
      channel: allowed ? "result" : "text",
      nodeId: id,
      text: allowed ? "cleared sample bookings, reseeded demo slots" : "approval denied; using in-memory mock data",
    });
    await sleep(280);
  }

  let verdict = "pass";
  // Programmatic check gates cost nothing live; mock them as an instant pass so
  // the demo flow moves forward (set node.mockVerdict = "fail" to demo the skip).
  if (node.check && COND.has(node.kind)) {
    verdict = node.mockVerdict === "fail" ? "fail" : "pass";
    emit({ type: "log", channel: "system", nodeId: id, text: `check gate (${node.check.type}): ${verdict} (mock, no query)` });
    if (outPath) { try { writeFileSync(outPath, `mock check gate\n\nVERDICT: ${verdict}\n`); } catch {} }
    return { verdict };
  }
  if (COND.has(node.kind)) {
    // CEO/supervisor can detour to an earlier step (mockRedirect drives this in mock).
    if (node.kind === "supervisor" && node.mockRedirect && attempt === 1) {
      emit({ type: "log", channel: "text", nodeId: id, text: `CEO: redirecting to "${node.mockRedirect}" to raise quality for level ${featureLevel ?? "?"}/10, then resuming.` });
      const uu = TOKENS[id] || { input: 3200, output: 900 };
      emit({ type: "usage", nodeId: id, input: uu.input, output: uu.output });
      await sleep(220);
      return { verdict: "fail", redirect: node.mockRedirect, note: `Raise quality/feature-richness to ${featureLevel ?? "?"}/10.` };
    }
    const crit = node.note ? ` [criteria: ${node.note}]` : " [no criteria set; inventing a build/test check]";
    // Fail the first attempt to demonstrate a loop-back, then pass.
    verdict = attempt >= 2 ? "pass" : "fail";
    emit({
      type: "log",
      channel: "text",
      nodeId: id,
      text: (verdict === "pass" ? "All checks pass." : `Found an issue; routing back for a fix (attempt ${attempt}).`) + crit,
    });
  } else {
    const fname = baseName(outPath) || `${id}.out`;
    if (outPath) { try { writeFileSync(outPath, `(mock ${improve ? "improve " : ""}output for ${id})\n`); } catch {} }
    emit({ type: "log", channel: "result", nodeId: id, text: `wrote ${fname}` });
  }

  const u = TOKENS[id] || { input: 2000 + ((id.length * 137) % 4000), output: 500 + ((id.length * 91) % 1500) };
  emit({ type: "usage", nodeId: id, input: u.input, output: u.output });
  await sleep(220);
  return { verdict };
}
