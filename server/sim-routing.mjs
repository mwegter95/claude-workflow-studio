// sim-routing.mjs — zero-cost scheduler simulation over the real overlays.
// Run `node server/sim-routing.mjs` after any engine or overlay change to prove
// routing, joins, gates, and loop-backs still behave. No SDK, no tokens.

import { runGraph } from "./engine.mjs";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const load = (f) => JSON.parse(readFileSync(join(here, "../overlays", f), "utf8"));
const gate = { canUseTool: async () => ({ behavior: "allow" }), denyAllPending: () => {} };

async function sim(name, overlay, script) {
  const order = [];
  const counts = {};
  const runDir = mkdtempSync(join(tmpdir(), "gsim-"));
  const runNode = async (node) => {
    counts[node.id] = (counts[node.id] || 0) + 1;
    order.push(node.id + (counts[node.id] > 1 ? `#${counts[node.id]}` : ""));
    return { verdict: script(node.id, counts[node.id]) };
  };
  await runGraph({ overlay, emit: () => {}, gate, runNode, prompt: "test", runDir, skip: () => false });
  console.log(`\n== ${name}\n${order.join(" -> ")}`);
  return { order, counts };
}

const wc = load("with-ceo.json");
const v2 = load("with-ceo-v2.json");
const happy = { "plan-gate": "pass", "plan-eval": "pass", "plan-ceo": "pass", "build-ceo": "pass", "deploy-test": "pass" };

// A: no images — image-gate fails; the section is skipped, media-capture still runs (join fix).
let r = await sim("A: with-ceo, image-gate FAIL (no images)", wc, (id) => ({ ...happy, "image-gate": "fail" })[id] || "pass");
if (!r.counts["media-capture"] || r.counts["image-analyzer"] || r.counts["image-fixer"] || r.counts["image-eval"]) throw new Error("A FAILED");

// B: images all OK — analyzer passes; fixer + eval are skipped.
r = await sim("B: with-ceo, analyzer PASS (all images ok)", wc, (id) => ({ ...happy, "image-gate": "pass", "image-analyzer": "pass" })[id] || "pass");
if (r.counts["image-fixer"] || r.counts["image-eval"] || !r.counts["media-capture"]) throw new Error("B FAILED");

// C: analyzer fail -> fixer -> eval fail once -> fixer again -> eval pass -> media.
r = await sim("C: with-ceo, analyzer FAIL, eval fail once", wc, (id, n) => {
  if (id === "image-analyzer") return "fail";
  if (id === "image-eval") return n >= 2 ? "pass" : "fail";
  return happy[id] || "pass";
});
if (r.counts["image-fixer"] !== 2 || r.counts["image-eval"] !== 2 || r.counts["image-analyzer"] !== 1) throw new Error("C FAILED: " + JSON.stringify(r.counts));

// D: v2 — writers fan out in parallel, join at final-ceo; fail once -> proposal-fixer -> re-review -> optimizer.
r = await sim("D: v2, final-ceo fail once -> fixer -> pass", v2, (id, n) => {
  if (id === "final-ceo") return n >= 2 ? "pass" : "fail";
  return { ...happy, "image-gate": "fail" }[id] || "pass";
});
for (const w of ["proposal-cover", "proposal-onepager", "proposal-deck"]) if (r.counts[w] !== 1) throw new Error("D FAILED: writer " + w);
if (r.counts["proposal-fixer"] !== 1 || r.counts["final-ceo"] !== 2 || !r.counts["prompt-optimizer"]) throw new Error("D FAILED: " + JSON.stringify(r.counts));
const idx = (s) => r.order.findIndex((x) => x.startsWith(s));
if (idx("final-ceo") < Math.max(idx("proposal-cover"), idx("proposal-onepager"), idx("proposal-deck"))) throw new Error("D FAILED: join order");

// E: plan loop — plan-gate (programmatic) fails twice (needs research), then passes.
r = await sim("E: with-ceo, plan-gate fail x2 then pass", wc, (id, n) => {
  if (id === "plan-gate") return n >= 3 ? "pass" : "fail";
  return { ...happy, "image-gate": "fail" }[id] || "pass";
});
if (r.counts["pre-researcher"] !== 2 || r.counts["planner"] !== 3) throw new Error("E FAILED: " + JSON.stringify(r.counts));

console.log("\nALL SIMULATIONS PASSED");
