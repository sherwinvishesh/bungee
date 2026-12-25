# Use it from Claude Code, Codex or Antigravity

Your coding agent can use your apps through Bungee. It thinks with its own model, so Bungee needs no API key.

## Connect

Run the line for your agent once.

**Claude Code**

```sh
npx bungee-irci connect claude-code
```

**Codex**

```sh
npx bungee-irci connect codex
```

**Antigravity**

```sh
npx bungee-irci connect antigravity
```

Then open Bungee, start a **new** session in the agent, and ask for something in an app:

> Use Bungee to open Calculator and work out 12 × 7.

`npx bungee-irci connect` with no name lists the agents and says which are connected. Add `--preview` to see what a command would change without changing it.

## What was checked

{{table README.md Agent}}

## What the agent can and can't do

- **It can** look at a window, press and fill controls, scroll, open apps, run instant commands, stop, and snap back.
- **It can't answer for you.** Sending, paying, publishing and deleting for good open [Bungee's own prompt](approvals.md). The agent waits, and you press Y or N.
- **It can't see** apps you excluded, password fields or private browser windows. Safari's private windows are not recognised yet.

What the agent looks at goes to that agent's model.

## If a step takes a while

Some agents give up on a step after a minute. Bungee answers within 45 seconds: if you haven't decided yet, it tells the agent to wait, and the agent asks for the result later. The step is never sent twice.

## Disconnect

```sh
npx bungee-irci disconnect codex
```

## Another agent

Any agent that speaks MCP over stdio can use Bungee. Give it this command:

```sh
npx -y bungee-irci mcp
```

With Bungee closed, an agent gets previews only.
