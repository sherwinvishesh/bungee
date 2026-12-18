# ADR 0006: Model providers

- Status: Accepted
- Date: 18 December 2026
- Scope: `packages/providers`, and how the app picks a model and stores keys

## Context

Bungee has one model, the "brain", and no judge model (brief §3). The brief asks for adapters for OpenAI (Responses API), any OpenAI-compatible server, Anthropic, Gemini and Ollama, using the official SDKs (§12.2). Each adapter must:

- stream, and hand over each action as soon as it is complete;
- cancel in about 100 ms;
- time out separately on connect, first byte and idle;
- retry rate limits and server errors with a small cap, but never retry once an action may have happened;
- report usage and cost, and give errors a person can act on;
- never fall back to another provider.

Local models are first-class.

## Decision

| Part | Choice | Version |
|---|---|---|
| OpenAI | `openai`, Responses API (`responses.create`, streamed) | 7.77.0 (7.79.0 returned 404 from the registry when this was set up, so it is pinned one step back) |
| OpenAI-compatible servers | `openai`, Chat Completions (`chat.completions.create`) with a base address | 7.77.0 |
| Anthropic | `@anthropic-ai/sdk`, Messages streaming | 1.22.0 |
| Gemini | `@google/genai`, `v1beta` | 3.11.1 |
| Ollama | `ollama` (`ollama/browser` entry, native `/api/chat`) | 0.6.4 |
| HTTP | `undici` `Agent` and `fetch`, handed to every SDK | 7.30.5 |

**One wire for every SDK.** Each SDK gets a `fetch` from `shared/http.ts`. Its own retries are off (`maxRetries: 0`, `retryOptions.attempts: 1`) and its own timeout is set very long. Bungee's wire then owns timeouts, cancelling, Retry-After and error wording, so they behave the same for every vendor. Undici's `fetch` is used instead of the global one, so the code behaves the same in Electron (Node 24) and in tests (Node 22).

| Timeout | Cloud | Local |
|---|---|---|
| Connect | 10 s | 3 s |
| First byte | 60 s | 180 s (the model may be loading) |
| Idle between streamed pieces | 30 s | 60 s |

**Retries.** At most 2 retries after the first try. The backoff starts at 600 ms, has jitter, and honours `Retry-After`/`retry-after-ms`. A server that asks for more than 20 s is reported to the person, not waited for. Retries happen only while the request is being opened, before any part of the reply has been handed on, so an action is never requested twice. A refused connection or a missing server is not retried. Nothing ever falls back to another provider.

**Replies as actions.** The model replies in one small JSON format. `TextToEvents` turns streamed text into an action event as soon as each action object is complete, so the engine can start on the first action while the rest is still arriving.

**Probe (§12.3).** `probe()` checks, with tiny requests, whether the model can read images and use tools, how strictly it follows a JSON schema, its first-token time, its speed and its context length. A model that cannot read images is marked text-only; Bungee then describes the screen in words and never sends it screenshots.

**Context (§12.4).** For Ollama, `num_ctx` is always set explicitly. A request that would not fit is refused before it is sent, instead of letting the server silently drop the start of it. A reply cut off by the output limit is reported (`stop: 'length'`).

**Choosing the model in the app.** The settings file stores `{kind, model, baseUrl?}`, validated on read and on every message from a window. The engine holds one current adapter and swaps it when the choice changes. The bar and Settings always show which model is in use and where it runs.

**Keys.** By default a key is saved in `keys.env` in Bungee's data folder: one `NAME=value` line per provider (`OPENAI_API_KEY=…`), mode 600, so only the person's own account can read it. Nothing asks for a password. The owner chose this on 21 Dec 2026, overriding the brief's safeStorage rule (§4.4, §11.3): with ad hoc signing, every new build is a new app to macOS, so the Keychain asked for the login password after every update and blocked Bungee's start until it was answered. Keys kept this way have the same protection as other command-line tools' key files: anything running as the person's account can read them.

Settings has a **Keychain lock** (off by default). With it on, keys are encrypted with Electron's `safeStorage` (Keychain, DPAPI or the Linux secret service) and only the ciphertext is written, to `keys.json` at mode 600; turning it on or off moves the saved keys across. With the lock on and no secret store (Linux `basic_text`, or encryption unavailable), a key is never written in plain text: the person is told why, and may turn the lock off or keep the key in memory until Bungee quits. The secret store is touched only while the lock is on, and the one Keychain prompt that can happen is answered at start, before the engine exists (Electron stops a helper process whose app stays blocked for about 15 seconds). Keys an earlier version locked are moved into `keys.env` once at start; that can ask the Keychain one last time, and a key that cannot be decrypted is dropped and asked for again. Keys never appear in logs, errors, the bar or the control channel. `bungee key <provider>` reads a key from the keyboard (not echoed) or a pipe, never from the command line.

**Screenshots (§10.4, §12.3, §13.5).** One function, `decideFrame` in `engine/sight.ts`, decides each turn whether a picture of the window goes with the element list. It never sends one when screenshots are turned off, the model reads text only, Bungee cannot capture, the window is Bungee's own, excluded or private, the screen is locked, the window is a system prompt, or a password field has focus. Otherwise it sends one only when the list is too thin to work from: no elements, fewer than three named controls, more unnamed controls than named ones, or a canvas or image covering a quarter of the window. Pictures are shrunk to 1280 pixels on the long edge. Only the latest stays in the conversation; older ones are dropped.

Which models see: OpenAI, Anthropic and Gemini models are treated as able to see. An Ollama model sees only if Ollama lists `vision` among its capabilities. Other servers are treated as text-only until a probe shows they can read images.

**Points in a picture.** A model may click a point instead of a reference, but only when a picture is attached, and it must name what is there so the safety gate can judge the click. Each adapter says how its model gives points (`ProviderInfo.points`): pixels of the picture by default, or 0 to 1000 across it for Qwen3-VL, which is trained that way and answered on that scale even when asked for pixels. The note sent with the picture asks for the model's own scale, and `modelToDesktop` converts the answer.

## Findings that shaped this

- **qwen3 "thinking" and "instruct" builds behave differently.** `qwen3-vl:2b` writes a hidden reasoning block before answering. An empty think block, pre-filled as the start of its reply, skips that block and saves seconds. `qwen3-vl:2b-instruct` has no such block. Sending it the same pre-fill broke its structured replies: the sign-up test returned no actions. The pre-fill now goes only to thinking builds (`thinkingBuild()`: name contains `qwen3` and not `instruct`). After the fix the local live suite passed 6/6 (before: 5/6).
- **The first local cancel test failed.** In the first run against the thinking build, before the pre-fill was added, the cancel test took 23.1 s to end. Later runs stopped 1.0, 1.8 and 3.9 ms after the abort. The exact cause of the first failure was not isolated. Because the cancel test runs in every live suite, a regression would show up there.
- **Usage arrives after the actions.** Every adapter reports tokens and price at the end of the stream. The engine used to stop reading once it had the actions it needed, which dropped the count (a live task showed 0 tokens). It now drains the rest for up to 0.4 s and counts it; a stop still ends the stream at once.
- **Small local vision models cannot click from a picture alone.** With an in-memory window whose shapes have no names, `gpt-6-luna` clicked inside the red square; `qwen3-vl:2b-instruct` clicked the whole drawing area and `qwen3-vl:2b` sent malformed actions.
- The OpenAI SDK at 7.79.0 was not installable from the registry here (404), so it is pinned to 7.77.0.

## Measurements (this Mac, 18 December 2026)

| Measure | OpenAI `gpt-6-luna` | Ollama `qwen3-vl:2b-instruct` (local) |
|---|---|---|
| Sign-up form, one reply | 5 valid actions, first action 1774 ms (first request, cold), $0.000135 | 1 valid action (name only), first action 1221 ms |
| First action, median of 5 | **842 ms** (1306, 806, 842, 809, 1127) | not measured |
| Stop after cancel | 9.0 ms | 3.9 ms |
| Probe through the app (`bungee model test`) | images yes, tools yes, exact schema, first token 515 ms, 243 tok/s | images yes, tools yes, exact schema, first token 234 ms, 98 tok/s, context 262 144 |
| Asks instead of guessing on an unclear request | passed | not tested |

These are provider-level tests (`npm run test:live`) and a probe. They do not measure a whole task on the desktop. The local 2B model's one-action reply means a sign-up form takes several turns locally; the Playground x/10 rate (acceptance 9) is still to be measured.

Cloud spend for all of this: **$0.00228** (logged per request; the app probe is counted at an estimated upper bound of $0.001).

## Consequences

- Adding a vendor means one file that maps the SDK's stream to `Piece`s. Timeouts, retries, cancelling and errors come from the shared wire.
- The SDK versions are pinned exactly; upgrades go through the lockfile method in ADR 0005.
- Anthropic and Gemini adapters pass the contract tests against recorded and fake servers, but have **not** been run live: no keys were provided. They are reported as skipped.
