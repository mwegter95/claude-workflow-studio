// overlay-merge.mjs - turn the visual overlay graph into Agent SDK options,
// without rewriting the user's .claude files.
//
// The overlay is the source of truth for visual edits. We read the real
// .claude/agents/*.md only to recover each agent's base prompt/tools, then
// apply the overlay's changes (swapped tools, reflection notes, comm channels)
// on top. The result is passed to query() as `agents` + `appendSystemPrompt`.

import { readFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";

function parseFrontmatter(md) {
  // Minimal frontmatter parser for the simple key: value (and list) form used
  // by the .claude agent files.
  const m = md.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: md.trim() };
  const meta = {};
  for (const line of m[1].split("\n")) {
    const mm = line.match(/^([A-Za-z_]+):\s*(.*)$/);
    if (!mm) continue;
    let [, k, v] = mm;
    v = v.trim();
    if (v.includes(",")) meta[k] = v.split(",").map((s) => s.trim()).filter(Boolean);
    else meta[k] = v;
  }
  return { meta, body: m[2].trim() };
}

export function loadBaseAgents(workflowDir) {
  const dir = path.join(workflowDir, ".claude", "agents");
  const agents = {};
  if (!existsSync(dir)) return agents;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".md")) continue;
    const { meta, body } = parseFrontmatter(readFileSync(path.join(dir, f), "utf8"));
    const name = meta.name || f.replace(/\.md$/, "");
    agents[name] = {
      description: meta.description || "",
      prompt: body,
      tools: Array.isArray(meta.tools) ? meta.tools : meta.tools ? [meta.tools] : undefined,
      model: meta.model && meta.model !== "inherit" ? meta.model : undefined,
    };
  }
  return agents;
}

/**
 * mergeOverlay(overlay, workflowDir) -> { agents, appendSystemPrompt }
 *
 * overlay shape (see overlays/default.json):
 *   nodes: [{ id, kind: "agent"|"reflection"|"comm"|"tool"|"orchestrator",
 *             agent, tools?, note?, from?, to? }]
 *   edges: [{ from, to }]
 */
export function mergeOverlay(overlay, workflowDir) {
  const base = loadBaseAgents(workflowDir);
  const agents = {};
  const directives = [];
  const modelSummary = [];
  let mainModel; // top-level query model, taken from the Orchestrator node

  for (const node of overlay?.nodes || []) {
    if (node.kind === "orchestrator") {
      if (node.model && node.model !== "inherit") mainModel = node.model;
      modelSummary.unshift(`main=${mainModel || "default"}`);
    } else if (node.kind === "agent" && node.agent && base[node.agent]) {
      const b = base[node.agent];
      const tools = node.tools && node.tools.length ? node.tools : b.tools;
      // A concrete node model wins; else the .claude file's model; else inherit.
      const resolvedModel =
        node.model && node.model !== "inherit"
          ? node.model
          : b.model && b.model !== "inherit"
          ? b.model
          : undefined;
      agents[node.agent] = {
        description: b.description,
        prompt: b.prompt,
        ...(tools ? { tools } : {}),
        ...(resolvedModel ? { model: resolvedModel } : {}),
      };
      modelSummary.push(`${node.agent}=${resolvedModel || "inherit"}`);
      if (node.tools && node.tools.length) {
        directives.push(
          `Agent "${node.agent}" tool set was changed in the studio to: ${node.tools.join(", ")}.`
        );
      }
    } else if (node.kind === "reflection") {
      directives.push(
        `REFLECTION POINT (${node.id}): after ${node.after || "the upstream step"}, pause and critique the output against the brief before continuing.` +
          (node.note ? ` Focus: ${node.note}.` : "") +
          (node.tools?.length ? ` Available tools for this check: ${node.tools.join(", ")}.` : "")
      );
    } else if (node.kind === "comm") {
      directives.push(
        `AGENT CHANNEL (${node.id}): "${node.from}" and "${node.to}" should exchange a short message at this point` +
          (node.note ? ` about: ${node.note}.` : ".") +
          ` Keep it to a few lines and write the exchange to the run log.`
      );
    }
  }

  const appendSystemPrompt = directives.length
    ? "Studio overlay directives (apply these to this run):\n- " + directives.join("\n- ")
    : undefined;

  return { agents, appendSystemPrompt, model: mainModel, modelSummary };
}
