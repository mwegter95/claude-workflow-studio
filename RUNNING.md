# Running the Studio

## Prerequisites

- Node 20+.
- You are logged into Claude Code on this machine (the Agent SDK reuses that
  auth). If you use an API key instead, set `ANTHROPIC_API_KEY` in your shell.
- The sibling folders exist next to this repo:
  `../upwork-agentic-workflow` (the workflow) and `../michaelwegter.com`.

## Start it

```bash
cd claude-workflow-studio
npm install        # on your Mac this also pulls the SDK's darwin-arm64 binary
npm run dev:mock   # simulated run, no API calls, to learn the UI
npm run dev        # real runs through the Agent SDK
```

Two processes start: the Node backend on `:5174` and the Vite UI on `:5180`.
Open `http://localhost:5180`. The toolbar badge shows `mock` or `live`.

## The screen

- **Canvas**: the pipeline. Drag nodes, scroll/pinch to pan and zoom (it can be
  larger than the screen). Click a node to open the Inspector.
- **Inspector** (right): swap a node's tools, change its model, or edit a
  reflection/channel you added.
- **Posting panel**: paste the Upwork posting + your notes here.
- **Logs panel**: streamed thoughts, tool calls, and results. Movable and
  resizable; filter by channel.
- **Toolbar**: the command, the live token + cost meter, and Run / Stop.
- **+ Reflection / + Channel**: drop a new module onto the canvas. Edits save to
  `overlays/default.json` (Save button); your `.claude` files are never changed.

## Choosing models

Every node carries its own model. Click a node, then set **Model** in the
Inspector (opus / sonnet / haiku / inherit):

- The **Orchestrator** node sets the *main* model for the run. It shows in the
  toolbar as `model: ...`. Any subagent left on `inherit` uses this one.
- Each **subagent** node can pin its own model or stay on `inherit`.

`inherit` on the Orchestrator means "use Claude Code's default model"; pick a
concrete model to lock the run to it. When a run starts, the logs print a line
like `Models -> main=sonnet, intake=haiku, researcher=sonnet, ...` so you can
confirm exactly what is in play. Changes take effect on the next **Run**; click
**Save** to persist them to `overlays/default.json`.

## Run a real proposal

1. `npm run dev`.
2. Paste the posting into the **Posting** panel.
3. Leave the command field as `/upwork-proposal` (that is what gets run).
4. Click **Run**. Watch the graph light up, the logs stream, and the token meter
   climb. If the workflow attempts something dangerous (a DB delete, a
   destructive shell command), an **approval card** pops up. Allow or deny it.
5. Outputs land exactly where the workflow already puts them:
   `../upwork-agentic-workflow/upwork-runs/<slug>/` (brief, plan, proposal files)
   and the demo in `../michaelwegter.com/public/demos/<slug>/`.

## Does `/upwork-proposal` "just work"? (Important)

**Yes, when you click Run in the Studio.** Under the hood the Studio calls the
Agent SDK with `settingSources: ["project"]` and `cwd` set to
`../upwork-agentic-workflow`. That loads your real `.claude` slash command,
subagents, and `CLAUDE.md`, then sends `/upwork-proposal` + your posting as the
prompt. The SDK resolves the project slash command and runs the exact same
orchestrator and 7 subagents you built. Same files, same behavior.

**One thing to know:** the Studio only visualizes runs that *it* starts (via the
Run button). If you instead type `/upwork-proposal` in a separate Claude Code
terminal, that still works the normal way, but the Studio will not see or draw it
(there is no shared event stream). So:

- Want the live graph, logs, approvals, and token meter? Start the run from the
  **Studio**.
- Want a plain terminal run? Use Claude Code directly in
  `../upwork-agentic-workflow`. The result is identical, just without the GUI.

## Live-mode notes

- **Node highlighting is heuristic.** A subagent node lights up when the
  orchestrator dispatches it via the `Task` tool, which matches your pipeline.
  If you rename agents, update `overlays/default.json` so the ids still match.
- **Approvals reflect `server/risk-rules.json`.** It is permissive by default and
  only gates dangerous, non-routine, or irreversible actions. Edit that file to
  change what pauses (it reloads on each Run).
- **Deploying the demo / pushing** is a normal shell action; if you want every
  push gated, add a `git push` pattern to `risk-rules.json`.

## Troubleshooting

- *"Claude Agent SDK not installed"* in live mode: run `npm install` again
  (it installs the SDK for your platform), or use `npm run dev:mock`.
- *Nothing streams*: confirm the backend is on `:5174` (the UI proxies `/ws` and
  `/api` to it) and that you are logged into Claude Code.
- *A run is stuck on an approval*: the run waits until you click Allow or Deny on
  the card. Stop ends the run and denies anything pending.
