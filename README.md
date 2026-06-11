# Claude Workflow Studio

A visual cockpit and modular editor for the Upwork Proposal Engine. It runs the
real 7-agent Claude Code workflow through the Claude Agent SDK, draws the pipeline
as a live graph that highlights as each agent works, streams every agent's
thinking and tool calls into a movable logs panel, and pauses for your approval
only when an action is genuinely dangerous.

This is the GUI mod for the workflow in `../upwork-agentic-workflow`.

## What it does

- **Modular editor.** Drag the pipeline modules around an infinite canvas. Swap a
  tool on an agent, drop in a reflection point, or open an agent-to-agent channel
  where there was not one before. Edits are saved as a non-destructive **overlay**
  (JSON); your hand-tuned `.claude` files are never rewritten.
- **Live cockpit.** Start a run and watch it move through the graph: the active
  module glows, edges light up as control passes, and a movable, resizable logs
  box streams each agent's thoughts, tool calls, and results in real time.
- **Smart approvals.** Routine actions auto-accept so the run flows. Only truly
  dangerous or irreversible actions (database deletes, non-routine destructive
  shell, anything flagged very dangerous) pause and pop an approval card in the
  GUI. You click allow or deny and the run continues.

## How it is wired (the four locked decisions)

1. **Both editor and cockpit in v1.** One app, one canvas, edit and run.
2. **Purpose-built for the upwork pipeline.** The graph ships pre-loaded with the
   7 agents (intake, planner, researcher, demo-builder, media-capture,
   proposal-writer, evaluator) and their contracts.
3. **Permissive auto-accept.** The risk classifier gates only dangerous,
   non-routine, or irreversible actions. Everything else runs without a prompt.
   The rule set is editable in `server/risk-rules.json`.
4. **Non-destructive overlay.** Visual edits live in `overlays/<name>.json` and
   are merged with the real `.claude` config at run time. Optional one-click
   export to `.claude` later.

## Architecture

```
                    WebSocket (events + approvals)
   ┌──────────────┐  <───────────────────────────>  ┌─────────────────────────┐
   │   web/  (UI) │                                  │   server/ (Node)        │
   │ React + Vite │                                  │ Express + ws            │
   │ @xyflow/react│  run/stop, edit overlay  ──────> │ runner: Agent SDK query │
   │ canvas, logs │                                  │ permission: risk gate   │
   │ approvals    │  <──── stream_event, tool, ───── │ overlay-merge: graph    │
   └──────────────┘        thinking, approval        │   -> SDK options        │
                                                      └──────────┬──────────────┘
                                                                 │ settingSources:["project"]
                                                                 v
                                                   ../upwork-agentic-workflow/.claude
                                                   (agents, slash command, CLAUDE.md)
```

The backend uses `@anthropic-ai/claude-agent-sdk`:

- `query({ ... , includePartialMessages: true })` streams `stream_event` partial
  messages (text, thinking, tool_use) which the server forwards to the UI.
- `canUseTool(toolName, input)` is the permission gate. Safe tools return `allow`
  instantly; dangerous ones are forwarded to the GUI and the promise resolves
  only when you click. (A `PreToolUse` hook mirrors this for tools that bypass
  the interactive path.)
- `settingSources: ["project"]` loads the existing `.claude` agents, slash
  command, and CLAUDE.md from the upwork workflow, so the studio drives the real
  pipeline with no rewrite.
- The overlay graph is merged into the SDK `agents` / `allowedTools` options at
  run time, so swapping a tool or adding a reflection node changes the run
  without touching source files.

## Run it

Requires Node 20+ and Claude Code auth on your machine (the SDK uses it).

```bash
cd claude-workflow-studio
npm install

# See the whole cockpit working with a simulated run (no API calls):
npm run dev:mock

# Drive the real workflow:
npm run dev
```

Then open the printed local URL. `dev:mock` replays a canned run so you can
exercise the highlighting, logs, and approval flow without spending tokens.

### Layout

```
server/
  index.mjs         Express + WebSocket server
  runner.mjs        Agent SDK query() wrapper -> event stream (live)
  mock-runner.mjs   canned event stream (mock mode)
  permission.mjs    risk classifier + approval routing
  risk-rules.json   editable dangerous-action patterns
  overlay-merge.mjs overlay graph JSON -> SDK options
web/
  src/
    graph/          the 7-agent graph + custom node types + canvas
    panels/         movable logs, approval modal, inspector
    state/          run + graph + logs store
    ws.js           WebSocket client
overlays/
  default.json      the shipped upwork pipeline graph (editable in the UI)
```

## Roadmap after v1

- One-click export of an overlay back to `.claude` files.
- Saved overlay presets and A/B comparison of two pipeline variants.
- Token + cost meter per module from the SDK usage events.
- Replaying a past run from `listSessions` / `getSessionMessages`.
