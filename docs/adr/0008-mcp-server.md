# ADR 0008: The MCP server

- Status: Replaced in part by [ADR 0011](0011-agents-both-ways.md): the tools and the one-step route below are gone. The hand-written server, the control channel and the rule about approvals stand.
- Date: 20 December 2026
- Scope: `packages/mcp`, `bungee mcp`, the control channel's `look`/`act`/`read-ref`/`screenshot`/`apps` methods, and `Engine.runAction`

## Context

People already work with coding agents that speak the Model Context Protocol. Such an agent should be able to use this computer through Bungee, with every call going through the same gate, no way for the caller to approve, and a Preview-only mode when the app is not running.

## Decision

- **The server is a thin translator in the `bungee` command.** `bungee mcp` speaks MCP over stdio (JSON-RPC 2.0, one message per line; protocol versions 2025-11-25 back to 2024-11-05) and forwards each tool call to the running app over the existing control channel, as client `mcp`. The server is written by hand. The protocol surface it needs (initialize, ping, tools/list, tools/call) is small, and this keeps the official SDK out of the shipped command. The SDK is used only as a dev dependency, to test the server as a real client would.
- **Tools.** `look`, `screenshot`, `click`, `type`, `fill`, `set_checked`, `choose`, `press`, `scroll`, `open`, `read`, `list_apps`, `wait`, `command` (instant commands only), `stop`, `snap_back`, `status`. There is no approve tool, by design.
- **One step at a time, through the engine.** An acting tool becomes one `ModelAction`, checked by the same schema as the model's, and run by `Engine.runAction`. That method resolves the target from the agent's latest look, then runs the gate, journal, act and check, exactly as a step from the model would. The source is always `agent`, so nothing the caller says counts as the person's words. The app keeps only the latest look, and refuses refs from an older one.
- **Approvals stay with the person.** An always-ask step shows Bungee's own approval window. The caller waits for the answer (or for the one-minute timeout) and gets a refusal it cannot override.
- **Preview when closed.** With no app to reach, acting tools describe the step and do nothing. Looking tools say Bungee is not open. The server tries to connect again on every call, so opening the app later just works.

## Consequences

- An agent gets Bungee's speed (one look, then many cheap steps) and its safety rules, without a model of Bungee's own in the loop.
- A step from an agent is a single step. Bungee's planner does not take over, so the agent is responsible for looking again after each step.
- The latest-look rule means two agents acting at once would invalidate each other's refs. That is acceptable, because Bungee runs one task at a time anyway.
- Steps from an agent appear in the timeline and in snap back like any other task, under "connected agent".
