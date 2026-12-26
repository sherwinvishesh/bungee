# Models

Bungee uses the model you choose and never switches to another by itself. Change it in Settings › Model or with `bungee model`.

## Which to choose

- **Private, free and simple:** a model on your computer, through Ollama or LM Studio.
- **Longer tasks:** a cloud model with your own API key.
- **You already have a coding agent:** let [Codex, Claude Code or Antigravity](coding-agents.md#ask-bungee) do the thinking, or type in the agent and let it use Bungee.

## What works, and how well it was checked

**Verified here** means it was used for real on the Mac Bungee was built on. **Builds only** means it is built and unit-tested, not used for real yet.

{{table README.md Brain}}

## Set up a model on your computer

Install [Ollama](https://ollama.com), then:

```sh
bungee models pull qwen3-vl:2b-instruct
bungee model ollama qwen3-vl:2b-instruct
bungee model test
```

This small model is about 2 GB and runs on a 16 GB Mac. It is slow and weak on tasks with several steps: it finished 6 of 36 benchmark runs. With more memory, try `qwen3-vl:4b-instruct` or `qwen3-vl:8b-instruct`. Those were not tested here.

## Set up a cloud model

```sh
bungee key openai
bungee model openai gpt-6-luna
bungee model test
```

`bungee key` reads the key from the keyboard and never shows it. You can also paste it in Settings › Model. It is saved in a file only your account can read, or in the macOS Keychain if you turn that lock on.

`bungee model test` checks that the model can see, follows the format Bungee needs, and how fast it is.

## What it costs

You pay your provider. Bungee stops a task when it has cost US$1. Change that in Settings › Behaviour. The benchmark's short tasks cost less than half a US cent each with either OpenAI model.

## What each model finished

{{table README.md Model}}

The home page has [the real-screen numbers](../../websites/index.html#numbers), and where Bungee fails.
