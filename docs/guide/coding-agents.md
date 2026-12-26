# With Claude Code, Codex or Antigravity

Bungee and your coding agent work together in both directions.

- **Type in your agent, and Bungee does it** in the apps on your screen. The agent thinks with its own model, so Bungee needs no API key.
- **Ask Bungee, and your agent does the thinking.** You talk to Bungee as always.

## Type in your agent

Run the line for your agent once, or press **Connect** in Settings › Coding agents.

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

Then start a **new** session in the agent and ask for something in an app:

> Use Bungee to open Calculator and work out 12 × 7.

Bungee opens by itself when the agent needs it. `npx bungee-irci connect` with no name lists the agents and says which are connected. Add `--preview` to see what a command would change without changing it.

## Ask Bungee

Choose the agent where Bungee asks for a brain: **A coding agent I have** in the set-up guide, or Settings › Model. Or:

```sh
bungee model codex
```

For each job Bungee starts the agent you have, with its own sign-in, and gives it Bungee's tools and nothing else. It can't read your files or run commands. It takes a few seconds to start, so a plain [model](models.md) is quicker for small things.

| Agent | What it runs on here |
|---|---|
| Codex | The sign-in Codex has: your ChatGPT account or an API key |
| Claude Code | An Anthropic API key saved in Bungee, or a company cloud account. **Not a Claude plan:** Anthropic doesn't let other apps run on one. Bungee checks first and tells you |
| Antigravity | The sign-in of its command line, `agy` |

## What was checked

{{table README.md Agent}}

## What the agent can and can't do

- **It can** look at a window, press, fill, choose, drag and scroll, press a place in a map or a drawing, open apps and web pages, stop, and snap back.
- **It is held to the same checks** as Bungee's own model. It can't say it is done before the screen shows it.
- **It can't answer for you.** Sending, paying, publishing and deleting for good open [Bungee's own prompt](approvals.md). The agent waits, and you press Y or N.
- **It can't see** apps you excluded, password fields or private browser windows. Safari's private windows are not recognised yet.

What the agent looks at goes to that agent's model.

## Stop it, or change your mind

- Press Escape in the agent, or Escape twice anywhere, and Bungee stops too.
- Say or type something new to Bungee while it works, and the agent gets your words before its next step.
- A job is one job: [snap back](snap-back.md) undoes all of it.

## The tools

| Tool | What it does |
|---|---|
| `begin` | Begins a job the agent leads, and shows it the screen |
| `act` | Takes the next steps, and shows the screen after them |
| `do_task` | Hands Bungee a whole job to do with its own model. Short commands need no model |
| `look`, `list_apps` | See a window, with a picture if asked, and which apps are open |
| `result` | How something ended that was still going |
| `stop`, `snap_back`, `status` | Stop, put back, and what Bungee is doing or still needs |

Some agents give up on a call after a minute or a few. Bungee answers within 45 seconds: if it is still working, or you haven't decided yet, the agent is told to wait and asks for the result later. Nothing is ever sent twice.

## Disconnect

```sh
npx bungee-irci disconnect codex
```

## Another agent

Any agent that speaks MCP over stdio can use Bungee. Give it this command:

```sh
npx -y bungee-irci mcp
```
