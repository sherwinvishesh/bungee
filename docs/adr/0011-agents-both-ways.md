# ADR 0011: Coding agents, both ways, and one npm package

- Status: Accepted. Replaces the tools and the one-step route of ADR 0008.
- Date: 26 December 2026
- Scope: `packages/core/src/engine/led.ts`, `packages/agents`, `packages/mcp`, `apps/desktop/src/engine/jobs.ts`, `packages/cli/src/parts.ts`, `scripts/make-parts.mjs`

## Context

People should be able to type in the coding agent they have and let Bungee do it, and to ask Bungee and let that agent do the thinking. The first version gave agents nineteen tools for single steps. Each step was a task of its own, so snap back undid one click, the agent had to look again after every step, and none of the checks on a model's reply applied. In Codex it hardly worked: Codex shows its model the structured part of an answer in place of the text, and that part held a status and not the screen.

## Decision

- **An agent takes the model's place in Bungee's own loop.** The engine asks for the next actions turn after turn. `LedMind` is a model whose turns are answered by an agent: what the engine would send the model is the answer of one tool call, and the arguments of the next are read as the model's reply. So an agent sees what the model sees and is held to everything a model is held to, and there is no second engine.
- **Two tools carry a job:** `begin` and `act`. `do_task` hands Bungee a whole job for its own model. `look`, `list_apps`, `result`, `stop`, `snap_back` and `status` make nine. Fewer tools also means fewer questions from an agent that asks the person about each.
- **The same way in for both directions.** When Bungee starts the agent, it gives it the same MCP server, for one named job. Google's terms for Antigravity rule out using it as a bare model behind another program's loop and allow giving it a job with tools, so this is also the shape its maker asks for.
- **The agent runs as itself.** Bungee starts the command the person installed, with the options its maker documents, and asks that command whether it is signed in. It reads no sign-in. Claude Code is started only on an API key or a cloud account: Anthropic does not let other products use a Claude plan.
- **Agents start a copy of the command in Bungee's folder,** with Node named in full. Agents opened from the Dock may find neither `npx` nor `node`, and `npx` asks the network first.
- **One npm package for every system.** An app is 300 to 400 MB and nearly all of it is Electron and the speech library, unchanged or changed in a few bytes. The package holds the rest, and a recipe. The installer downloads those two from where they are published and puts the app together, and the SHA-256 of every file has to come out right. The alternatives were a package per system, which people see as several packages, and one package with everything in it, which would be over 400 MB for everybody.

## Checked

| What | How it was checked |
|---|---|
| Both ways with the real Codex 0.180.0 and its real model, on a stand-in desktop | Pass: one task each, 12 s and 14 s |
| The real Codex 0.180.0 with `gpt-6-luna` as Bungee's brain, on the 44 benchmark tasks, one run each | 44 of 44, median 5.5 s with its start included |
| The real Claude Code 2.1.358 leading a job with its real model, on a stand-in desktop | Pass: 8 s |
| Claude Code started by Bungee | Starts, takes its options, reports a wrong key. Never given a job with a real key |
| Antigravity | A stand-in made from its documentation. **Never run** |
| An agent-led job on a real screen | **Never run** |
| The Mac app from the package, with the real downloads | Byte for byte the app that was built; the signature holds |
| The Linux app for ARM from the package, in a container (Debian 13, Xvfb, Openbox), with the real downloads | Pass: installed in 18 s for an ordinary user. An agent's first call opened Bungee, and it led a job in the text editor Mousepad, which was snapped back. Uninstalling left nothing but the settings |
| The Windows app and the Linux app for Intel from the package | Byte for byte the apps that were built, put together on a Mac. **Never run** |

## Consequences

- An install needs GitHub and npm to be reachable. `BUNGEE_DOWNLOADS` names a folder or an address to use instead, under the same checks.
- If Electron or sherpa-onnx took a published file away, installs would stop until the next version. `scripts/release.mjs` checks that they are there before it publishes.
- The options of the agents can change with their versions. Each agent is one entry in `packages/agents/src/kinds.ts`.
