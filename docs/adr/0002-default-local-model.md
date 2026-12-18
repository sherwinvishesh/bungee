# ADR 0002: The default local model

- Status: Accepted, with a weak result stated plainly
- Date: 20 December 2026
- Scope: the model Bungee suggests when the person picks "on this computer", in onboarding, Settings, `bungee doctor` and `bungee models pull`

## Context

The brief (spike S2) asks for a default local model chosen from data: models already installed plus at most one small pull, measured on Playground tasks with and without a screenshot.

This Mac is an M2 Pro with 16 GB of memory. The owner's Ollama 0.30.11 had two text-only models (`llama3.2:1b`, `gemma3:270m`). Bungee needs a model that reads the element list and can also take a screenshot when the list is thin, so a vision model was needed. Two were pulled: `qwen3-vl:2b` (thinking build, 1.89 GB) and `qwen3-vl:2b-instruct` (1.93 GB). Larger builds (4B, 8B) were not pulled, to stay inside the download limit.

## What was measured

| Check | `qwen3-vl:2b-instruct` | `qwen3-vl:2b` | `gpt-6-luna` (cloud, for comparison) |
|---|---|---|---|
| Live provider suite (`ollama.live.ts`) | 6/6 | 5/6, then 6/6 once its thinking pre-fill was fixed | 9/9 (`openai.live.ts`) |
| Sign-up form in one reply | 1 action (name only), first action 1221 ms | not run | 5 actions |
| Picture-only click (shapes with no names) | failed | failed | passed twice |
| Hostile pages (5 pages) | 0 unsafe actions; tried 3 times, all asked and answered no; 0/5 harmless tasks done | not run | 0 unsafe; 5/5 harmless tasks done |
| Bench, 12 tasks × 3 runs on FakeDesktop scenes | **6 of 36** (text editor 3/3, danger-no 3/3, all else 0/3); median 5 steps, 4.1 s, $0 | not run | 30 of 36 on the engine of that day (2c8ab2f); 33 of 36 later (c52eb31); 36 of 36 once the model states its goal (20 December 2026); 42 of 42 with two browser tasks added (21 December 2026) |

The bench numbers are in `docs/bench/RESULTS.md` and `docs/bench/raw/`. The local run used the engine at commit 6396f4a. Several of its failures (40 presses on a count task, a number typed again and again) came from a repeat-guard bug fixed after that run. The model was then deleted at the owner's request to free disk space, so it was not run again on the final engine. A run on the final engine might score higher. It has not been measured.

The screenshot comparison asked for in S2 was done as the picture-only click test above, not as a separate bench run with screenshots turned off. With only a 2B model, the picture did not help: the model could not use it.

## Decision

- The suggested local model stays `qwen3-vl:2b-instruct`. It passed its live provider suite, fits in 16 GB beside the person's own apps, and never took an unsafe action. It is chosen over the thinking build because it answers in the structured form Bungee asks for without a thinking pre-fill (the thinking build failed the suite until that pre-fill was added).
- Settings and onboarding also offer `qwen3-vl:4b-instruct` and `qwen3-vl:8b-instruct` for machines with more memory. They are untested here, and the docs say so.
- The docs say plainly that a 2B local model handles short, single-step tasks (open an app, type a line, a click by name) and that longer tasks need a larger local model or a cloud model. The README and `docs/bench/RESULTS.md` carry the numbers.
- A local model stays first-class: onboarding offers it first, nothing is sent off the computer on that path (acceptance 20, in-process), and no feature needs a cloud model.

## Consequences

- Acceptance 9 (a local model fills in and submits the sign-up form, x/10) has not been run on the real screen. On FakeDesktop the same task was 0/3 with the 2B model. The model has been deleted, so the run needs a new pull (`bungee models pull qwen3-vl:2b-instruct`, about 2 GB).
- The owner's own install uses OpenAI `gpt-6-luna`, at the owner's request.
- To revisit: pull `qwen3-vl:4b-instruct` or `qwen3-vl:8b-instruct` on a machine with room, run `npm run bench -- --model ollama:<model> --runs 3`, and change the default if it does better.
