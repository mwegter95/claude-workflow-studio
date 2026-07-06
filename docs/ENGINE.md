# Modular DAG engine

The Studio runs the graph you draw. The backend is the orchestrator: it walks
the DAG and runs each node itself, passing each node's output along the edges to
the next node(s). This replaces the old "one Claude Code session whose prompt
decides everything" model.

## Node kinds

| kind          | what it does                                                            | outgoing routing |
|---------------|------------------------------------------------------------------------|------------------|
| `input`       | Holds the posting + notes. The entry point; output = the brief input.  | always           |
| `agent`       | Runs one focused agent (its `.claude` prompt, tools, model).           | always           |
| `reflection`  | Self-critique of an upstream output; can annotate or loop back.        | pass / fail      |
| `eval`        | Scores an output against criteria; emits a verdict (pass/fail+notes).  | pass / fail      |
| `gate`        | Routes on a condition you set.                                         | pass / fail      |
| `end`         | Terminal. Reaching it (or running out of ready nodes) ends the run.    | -                |

`orchestrator` (from older overlays) is treated as an `input`/start node.

## Edge kinds

- `always` (default): followed whenever the source completes.
- `pass`: followed only when the source's verdict is **pass**.
- `fail`: followed only when the verdict is **fail** (used for loop-backs/retries).

Unlabeled edges out of an eval/gate are inferred: edges toward descendants =
pass, edges back toward ancestors = fail/retry.

## Programmatic (zero-token) check gates

A `gate`/`eval` node with a `check` field routes deterministically — no LLM
query is spent. Convention: design checks so **pass = run the guarded work**;
on any check error the engine passes through (the safe direction).

```jsonc
// exit 0 => pass. cwd = the workflow dir; env gets RUN_DIR + INPUT_FILES.
{ "id": "image-gate", "kind": "gate",
  "check": { "type": "script", "cmd": "node scripts/gate-images.mjs", "timeoutMs": 30000 } }

// pattern tested against the node's input files (or a ${runDir} path).
// match => pass; set "pass": "no-match" to invert.
{ "id": "plan-gate", "kind": "gate",
  "check": { "type": "regex", "pattern": "PLAN-STATUS:\\s*ready" } }
```

In mock mode a check gate passes instantly (set `mockVerdict: "fail"` on the
node to demo the skip route).

## Scheduler semantics

1. **Start** = nodes with no incoming edges (or kind `input`/`orchestrator`).
2. A node is **ready** when every node feeding it via a taken edge has completed.
   A join only waits for sources that are **live on a taken path** (completed,
   active, or forward-reachable from an active node); sources on branches a gate
   routed around are ignored, so conditional branch-merges do not deadlock.
3. Ready nodes run (independent branches can run in parallel).
4. After a node finishes:
   - `eval`/`gate`/`reflection`: produce a `verdict`; take matching `pass`/`fail`
     (or inferred) outgoing edges.
   - others: take all `always`/forward edges.
5. **Loop cap**: each node tracks how many times it has run; past
   `maxIterations` (default 3) loop-backs are dropped so a failing eval can't
   spin forever. The run then continues forward.
6. The run ends when no node is ready (or an `end` node completes).

## Per-node execution

Each node runs in isolation, so its logs, tokens, and cost are exactly its own
(no attribution guessing).

- **Inputs**: the output files of its upstream nodes (`<runDir>/<nodeId>.out`).
- **Live**: a single `query()` whose system prompt is the node's `.claude` agent
  body, restricted to the node's tools and model, told its input paths and where
  to write its output. Domain artifacts (brief.json, plan.md, the demo, the deck)
  are still written by the agents per their instructions.
- **Mock**: a canned output + scripted verdict, emitting the same events so the
  whole cockpit (highlight, logs, usage, approvals) is testable with no API.
- **Verdict** (eval/gate/reflection): parsed from the node's output
  (`VERDICT: pass|fail`, optional `SCORE:` and notes).

## Events (unchanged protocol)

The engine emits the same events the cockpit already consumes: `run:started`,
`node:enter`/`node:exit`, `edge:active`, `log`, `tool:use`/`tool:result`,
`usage`/`usage:total`, `approval:request`/`approval:resolved`, `run:meta`,
`run:finished`. Replay, resume, and persistence are unchanged.

## Why this is "truly modular"

- The **graph is the program**. Reorder, branch, fan-out, or loop by drawing.
- Any node can hand off to any node (the engine is the message bus), not just to
  an orchestrator.
- `reflection` and `eval` are nodes you splice onto any edge, anywhere, not a
  fixed final step.
