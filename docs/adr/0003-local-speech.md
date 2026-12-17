# ADR 0003: Local speech

- Status: Accepted
- Date: 18 December 2026
- Scope: `packages/speech`, push-to-talk in the bar (brief §9.5, spike S3, acceptance 28)

## Context

Push-to-talk must turn a short spoken phrase into the right instant command, and the audio must stay on the device (§9.5, acceptance 28). Spike S3 asked for a comparison of whisper.cpp with a Node speech library that ships prebuilt binaries, on latency, accuracy on short commands, and packaging effort.

What matters for Bungee is not word accuracy. It is whether the words run **the same instant command** as the phrase that was spoken. A transcript like "Scroll down." and "scroll down" count the same, and "Next time." for "next tab" counts as a miss.

## How it was measured

All runs were on this Mac (Apple M2 Pro, macOS 26.3), from a script in a scratch folder. Nothing was sent anywhere while recognising.

- **Phrases.** 47 short commands, one or more for most built-in instant commands ("open Calculator", "scroll down three", "go to the Desktop folder", "click Saffron", "snap back to step three", "pause the music", "help", …).
- **Voices.** Each phrase spoken by 6 macOS voices with `say` (Samantha, Daniel, Karen, Moira, Rishi, Tessa: American, British, Australian, Irish, Indian and South African English), as 16 kHz mono WAV. 282 clips.
- **Noisy copies.** The same 282 clips with 0.3 s of padding and brown-ish noise mixed in at 10 dB signal-to-noise.
- **Not commands.** 13 ordinary sentences ("book a table for two on Friday", "what is the weather like in Paris", …) in 3 voices, 39 clips, to check that nothing invents a command.
- **Score.** A clip is right when `matchInstant(transcript)` gives the same command and the same slot values as `matchInstant(phrase)`. Slot values are compared without case or punctuation, and number words equal digits.
- **Timing.** Each engine loads once and warms up on one clip; then every clip is timed from audio in memory to text out. RSS is for the whole process.

**Limits of this test.** The voices are synthetic, not people, and nobody spoke into a microphone. The correction step below was tuned on the same clips it is scored on. Real speech will do worse than these numbers; they are good for comparing engines, not for promising an accuracy.

## Results

### Engines, raw transcripts

| Engine and model | Clean | Noisy | Median / p95 per clip | Load | RSS | Download |
|---|---|---|---|---|---|---|
| sherpa-onnx, Moonshine tiny (en, quantised) | 62.8% | 45.7% | 11 / 19 ms | 0.3 s | ~250 MB | 30 MB |
| sherpa-onnx, Moonshine base (en, quantised) | 78.7% | 41.5% | ~19–27 ms | 0.5 s | ~480 MB | 111 MB |
| sherpa-onnx, Whisper base.en (int8) | 81.2% | 68.4% | ~160 / ~205–227 ms | 0.4–0.5 s | 309–690 MB | 209 MB |
| sherpa-onnx, NVIDIA Parakeet TDT 0.6B v2 (int8) | 84.8% | 70.6% | 69–96 / 109–140 ms | 1.4–2.0 s | 800–1250 MB | 482 MB archive, 661 MB on disk |
| whisper.cpp, base.en, Metal | 81.9% | 67.0% | 96 / 105 ms | 0.2 s (18 s the very first time, compiling shaders) | ~350–390 MB | 142 MiB |
| whisper.cpp, base.en, Metal, with a command prompt | 94.0% | 82.6% | 104 / 117 ms | 0.2 s | ~350–390 MB | 142 MiB |
| whisper.cpp, base.en, CPU only, with the prompt, 4 threads | 94.0% | not run | 905 / 920 ms | 0.2 s | ~540 MB | 142 MiB |
| whisper.cpp, base.en, CPU only, with the prompt, 2 threads | 94.0% | not run | 1468 / 1557 ms | 0.3 s | ~520 MB | 142 MiB |

sherpa-onnx ran on the CPU with 2 threads. whisper.cpp ran from the official prebuilt macOS framework (release b5907), called from a small Swift program. Its "command prompt" is whisper.cpp's initial prompt: one sentence listing command words. sherpa-onnx has no such prompt for these models.

Most misses were short, single words heard as other words: "Next time" for "next tab", "Pay job" for "page up", "Reader" for "redo", "Held" for "help", "Snapback" as one word.

### With a correction step

A short transcript that matches no command is compared, by sound and by spelling, with every phrase the instant-command table can produce (480 phrases with small numbers and the well-known folders filled in). It is replaced by the nearest phrase only when that phrase is close (distance ≤ 0.30) and clearly closer than the runner-up (by ≥ 0.06). Transcripts longer than five words are never changed.

| Engine and model | Clean | Noisy | Wrong command, clean / noisy | Non-commands that became commands |
|---|---|---|---|---|
| sherpa-onnx, Whisper base.en | 89.4% | 80.9% | not counted | 0 of 39 |
| sherpa-onnx, Parakeet TDT 0.6B v2 | 94.7% | 84.8% | 2 / 8 | 0 of 39 |
| whisper.cpp, base.en, Metal, with the prompt | 96.1% | 87.2% | 5 / 13 | 0 of 39 |

The wrong commands left over were mostly names Bungee could not know ("click Juniper" heard as "click Junior"). Those still go through the normal `click` rule, which acts only when exactly one control on screen has that name.

## Packaging effort

| | sherpa-onnx (`sherpa-onnx-node` 2.0.4) | whisper.cpp |
|---|---|---|
| How it ships | One npm package with N-API prebuilt binaries for macOS (arm64, x64), Windows (x64, ia32, arm64) and Linux (x64, arm64). No install script. About 35 MB on macOS arm64 | A prebuilt framework for Apple platforms only. Windows has prebuilt command-line zips. There is no maintained Node binding with prebuilt binaries |
| Where it runs | Inside Bungee's engine process, which already blocks network access | A native library per platform: linked into the Swift helper on macOS, and a separate program or our own binding elsewhere |
| Build tools needed | None | cmake and a C++ toolchain per platform for anything not prebuilt (cmake is not installed on this Mac) |
| Speed without a GPU | ~70–100 ms per command (Parakeet, 2 threads) | ~0.9–1.5 s per command (base.en, CPU) |
| Model licences | Parakeet weights: CC BY 4.0 (NVIDIA), export by the sherpa-onnx project (Apache-2.0). Moonshine English: MIT | Whisper weights: MIT |
| Library licence | Apache-2.0 (and onnxruntime, MIT) | MIT |

## Decision

1. **Engine: sherpa-onnx (`sherpa-onnx-node`, pinned) running in the engine process.** It is one dependency with prebuilt binaries for all three systems, needs no build tools, runs where the network is already blocked, and is fast on the CPU. whisper.cpp with a prompt was slightly more accurate here, but only fast with Metal, and shipping it would mean three native builds.
2. **Model: NVIDIA Parakeet TDT 0.6B v2 (int8)**, the most accurate sherpa-onnx model in this test. It is not bundled with the app. The person downloads it from Settings (about 660 MB, once). The four files are fetched from a pinned revision on Hugging Face (`csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8`, revision `84b478d541cdbf0c296a7ab5f1e20a6f8f998114`), each checked against a SHA-256 written in Bungee's code before it is used. Its CC BY 4.0 credit is shown in Settings and listed in `THIRD_PARTY_NOTICES.md`.
3. **The correction step ships**, with the thresholds above, as part of `packages/speech`, with tests over the recorded transcripts and the non-command sentences.
4. **Memory.** The model loads when the talk key goes down (loading overlaps with speaking) and is unloaded after 5 minutes without use, because it holds about 1 GB.
5. **Audio never leaves the device and is never written to disk.** The bar captures the microphone only while the key is held, sends the samples to the engine process, and drops them once they are text.

## Consequences

- Push-to-talk needs a 660 MB download and about 1 GB of memory while in use. A smaller model (Whisper base.en through the same library, 81% raw) can be offered later without changing the code around it.
- whisper.cpp stays an option for macOS later, through the Swift helper and the prebuilt framework, if real speech shows the prompt matters more than these synthetic voices did.
- The numbers above are from synthetic voices. The real microphone path needs a person to test it, and `STATUS.md` says so until then.
