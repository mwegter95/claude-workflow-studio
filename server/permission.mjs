// permission.mjs - the auto-accept-unless-dangerous gate.
//
// classify() decides if a tool call is "safe" (auto-allow) or "dangerous"
// (route to the GUI for approval). PermissionGate wires that into the Agent
// SDK's canUseTool callback: safe calls resolve instantly, dangerous calls
// emit an approval request and block until the UI responds.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { randomUUID } from "node:crypto";

const here = path.dirname(fileURLToPath(import.meta.url));

export function loadRules() {
  const raw = readFileSync(path.join(here, "risk-rules.json"), "utf8");
  return JSON.parse(raw);
}

function bashCommand(input) {
  // The Bash tool carries the command under `command`.
  return typeof input?.command === "string" ? input.command : "";
}

function writePath(toolName, input) {
  if (!["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(toolName)) return null;
  return input?.file_path || input?.path || input?.notebook_path || null;
}

function isInsideRoots(absOrRel, roots, baseDir) {
  if (!absOrRel) return true;
  const abs = path.resolve(baseDir, absOrRel);
  return roots.some((r) => {
    const root = path.resolve(baseDir, r);
    return abs === root || abs.startsWith(root + path.sep);
  });
}

/**
 * classify(toolName, input, rules, baseDir) -> { risk, reason }
 *   risk: "safe" | "dangerous"
 */
export function classify(toolName, input, rules, baseDir) {
  // 1. Explicit always-safe tools.
  if (rules.autoAllowTools?.includes(toolName)) {
    return { risk: "safe", reason: "auto-allow tool" };
  }

  // 2. Dangerous shell patterns (DB deletes, destructive, irreversible).
  if (toolName === "Bash") {
    const cmd = bashCommand(input);
    for (const rule of rules.dangerousBashPatterns || []) {
      const re = new RegExp(rule.re, rule.i ? "i" : "");
      if (re.test(cmd)) return { risk: "dangerous", reason: rule.reason };
    }
    return { risk: "safe", reason: "routine shell command" };
  }

  // 3. Writes/edits outside the allowed project roots.
  const wp = writePath(toolName, input);
  if (wp && rules.gateWritesOutsideRoots && !isInsideRoots(wp, rules.allowedRoots || [], baseDir)) {
    return { risk: "dangerous", reason: `write outside allowed folders: ${wp}` };
  }

  // 4. Everything else is routine.
  return { risk: "safe", reason: "routine" };
}

/**
 * PermissionGate bridges classify() to the SDK canUseTool callback.
 * - emit(event): send an event to the UI (approval:request / log)
 * - resolveApproval(approvalId, decision) is called by the WS layer when the
 *   user clicks allow/deny in the GUI.
 */
export class PermissionGate {
  constructor({ emit, baseDir }) {
    this.emit = emit;
    this.baseDir = baseDir;
    this.rules = loadRules();
    this.pending = new Map(); // approvalId -> { resolve }
  }

  reloadRules() {
    this.rules = loadRules();
  }

  // Matches the SDK canUseTool signature: (toolName, input, { signal, ... }).
  canUseTool = async (toolName, input, opts = {}) => {
    const { risk, reason } = classify(toolName, input, this.rules, this.baseDir);

    if (risk === "safe") {
      return { behavior: "allow", updatedInput: input };
    }

    // Dangerous: ask the GUI and wait.
    const approvalId = randomUUID();
    this.emit({
      type: "approval:request",
      approvalId,
      toolName,
      input,
      reason,
      risk,
    });

    return new Promise((resolve) => {
      this.pending.set(approvalId, { resolve, toolName });
      // If the run is aborted while waiting, deny.
      opts?.signal?.addEventListener?.("abort", () => {
        if (this.pending.has(approvalId)) {
          this.pending.delete(approvalId);
          resolve({ behavior: "deny", message: "Run aborted while awaiting approval." });
        }
      });
    });
  };

  resolveApproval(approvalId, decision, note) {
    const entry = this.pending.get(approvalId);
    if (!entry) return false;
    this.pending.delete(approvalId);
    this.emit({ type: "approval:resolved", approvalId, decision });
    if (decision === "allow") {
      entry.resolve({ behavior: "allow", updatedInput: undefined });
    } else {
      entry.resolve({ behavior: "deny", message: note || "Denied by user in the GUI." });
    }
    return true;
  }

  denyAllPending(message = "Run ended.") {
    for (const [id, entry] of this.pending) {
      entry.resolve({ behavior: "deny", message });
      this.emit({ type: "approval:resolved", approvalId: id, decision: "deny" });
    }
    this.pending.clear();
  }
}
