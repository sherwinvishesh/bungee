// Push-to-talk inside the engine (ADR 0003): the speech model on disk, the
// recogniser and the correction step. Audio arrives from the bar through the
// main process, is turned into text here, and is then dropped. It is never
// written to disk and never sent anywhere.

import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { OsFamily } from '@bungee/core';
import {
  bytesPresent,
  CommandSnapper,
  DEFAULT_SPEECH_MODEL,
  downloadSpeechModel,
  isInstalled,
  MAX_SECONDS,
  nothingSaid,
  Recognizer,
  removeSpeechModel,
  onlyFiller,
  resolveSpoken,
  SAMPLE_RATE,
  SpeechDownloadError,
  totalBytes,
  type DownloadProgress,
  type SherpaModule,
  type SpeechModel,
} from '@bungee/speech';
import type { SpeechStatus, Transcript } from '../shared/engine-protocol';

export interface SpeechServiceOptions {
  /** A folder whose node_modules holds sherpa-onnx-node and its build for this platform; null when the build has none. */
  modulesDir: string | null;
  /** Where downloaded speech models live, one folder per model. */
  modelsDir: string;
  os: OsFamily;
  onProgress(p: DownloadProgress): void;
  model?: SpeechModel;
  /** For tests: hand in the library instead of loading it. */
  sherpa?: SherpaModule;
  /** For tests: the download's fetch and address. */
  fetch?: typeof fetch;
  urlFor?: (file: string) => string;
}

const nativePackage = (): string => `sherpa-onnx-${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`;

export class SpeechService {
  private recognizer: Recognizer | null = null;
  private downloading: AbortController | null = null;
  private snapper: CommandSnapper | null = null;
  private loadProblem: string | null = null;

  constructor(private readonly o: SpeechServiceOptions) {}

  get model(): SpeechModel {
    return this.o.model ?? DEFAULT_SPEECH_MODEL;
  }

  private get dir(): string {
    return join(this.o.modelsDir, this.model.id);
  }

  /** Whether the speech library is in this build, found without loading it. */
  private libraryProblem(): string | null {
    if (this.o.sherpa) return null;
    if (!this.o.modulesDir) return 'This build of Bungee has no speech library.';
    const req = createRequire(join(this.o.modulesDir, 'package.json'));
    try {
      req.resolve('sherpa-onnx-node');
      req.resolve(`${nativePackage()}/package.json`);
      return null;
    } catch {
      return `This build of Bungee has no speech library for ${process.platform} ${process.arch}.`;
    }
  }

  private library(): SherpaModule {
    if (this.o.sherpa) return this.o.sherpa;
    const problem = this.libraryProblem();
    if (problem) throw new Error(problem);
    return createRequire(join(this.o.modulesDir!, 'package.json'))('sherpa-onnx-node') as SherpaModule;
  }

  async status(): Promise<SpeechStatus> {
    const m = this.model;
    const installed = await isInstalled(m, this.dir);
    return {
      model: { id: m.id, label: m.label, licence: m.licence, credit: m.credit, page: m.page, bytes: totalBytes(m) },
      installed,
      presentBytes: installed ? totalBytes(m) : await bytesPresent(m, this.dir),
      downloading: this.downloading !== null,
      loaded: this.recognizer?.loaded === true,
      problem: this.libraryProblem() ?? this.loadProblem,
    };
  }

  /** Downloads the model, or the rest of it, and checks every file. Only when the person asks. */
  async download(): Promise<SpeechStatus> {
    if (this.downloading) throw new Error('The speech model is already downloading.');
    const ac = new AbortController();
    this.downloading = ac;
    let last = 0;
    try {
      await downloadSpeechModel(this.model, this.dir, {
        signal: ac.signal,
        ...(this.o.fetch ? { fetch: this.o.fetch } : {}),
        ...(this.o.urlFor ? { urlFor: (f: { name: string }) => this.o.urlFor!(f.name) } : {}),
        onProgress: (p) => {
          const now = Date.now();
          if (now - last < 250 && p.fraction < 1) return;
          last = now;
          this.o.onProgress(p);
        },
      });
      this.loadProblem = null;
    } catch (e) {
      if (e instanceof SpeechDownloadError && e.reason === 'stopped') throw new Error('Download stopped. What arrived is kept, so trying again picks up where it left off.', { cause: e });
      throw e;
    } finally {
      this.downloading = null;
    }
    return this.status();
  }

  cancelDownload(): void {
    this.downloading?.abort();
  }

  async remove(): Promise<SpeechStatus> {
    if (this.downloading) throw new Error('Stop the download first.');
    this.recognizer?.unload();
    this.recognizer = null;
    await removeSpeechModel(this.model, this.dir);
    // The model that would not load is gone, and so is the problem with it: it can be downloaded again.
    this.loadProblem = null;
    return this.status();
  }

  /** Called when the talk key goes down, so loading the model overlaps with speaking. */
  async prepare(): Promise<SpeechStatus> {
    const s = await this.status();
    if (s.problem && !this.loadProblem) throw new Error(s.problem);
    if (!s.installed) throw new Error('Push-to-talk needs the speech model. Download it in Settings, under Voice.');
    void this.ready().catch(() => undefined);
    return s;
  }

  private async ready(): Promise<Recognizer> {
    if (!this.recognizer) {
      this.recognizer = new Recognizer(this.library(), this.model, this.dir, { threads: 2, idleMs: 5 * 60_000 });
    }
    try {
      await this.recognizer.prepare();
      this.loadProblem = null;
      return this.recognizer;
    } catch (e) {
      // The library's own words are its whole configuration, over many lines. The bar and Settings show this as it is.
      const said = (e instanceof Error ? e.message : String(e)).split('\n')[0]!.trim();
      const why = said && said.length <= 120 && !/[{}[\]]|Config\b/.test(said) ? ` (${said.replace(/[.\s]+$/, '')})` : '';
      this.loadProblem = `The speech model could not be loaded${why}. Remove it in Settings, under Voice, and download it again.`;
      throw new Error(this.loadProblem, { cause: e });
    }
  }

  /** Turns the audio into words, then into what Bungee should do with them. */
  async transcribe(samples: Float32Array, sampleRate: number): Promise<Transcript> {
    const started = Date.now();
    if (sampleRate !== SAMPLE_RATE) throw new Error(`Audio must be ${SAMPLE_RATE} Hz.`);
    if (samples.length > SAMPLE_RATE * MAX_SECONDS) throw new Error(`Speech longer than ${MAX_SECONDS} seconds is not accepted.`);
    if (nothingSaid(samples, sampleRate)) return { heard: '', text: '', corrected: false, run: false, ms: Date.now() - started };
    if (!(await isInstalled(this.model, this.dir))) throw new Error('Push-to-talk needs the speech model. Download it in Settings, under Voice.');
    const rec = await this.ready();
    const raw = await rec.transcribe(samples, sampleRate);
    // "Um", "okay" or a recogniser's "Thank you." on a breath: nothing was asked.
    const heard = onlyFiller(raw) ? '' : raw;
    if (!heard) return { heard: '', text: '', corrected: false, run: false, ms: Date.now() - started };
    this.snapper ??= new CommandSnapper({ os: this.o.os });
    const s = resolveSpoken(heard, this.snapper, this.o.os);
    return { heard, text: s.text, corrected: s.corrected, run: s.run, ms: Date.now() - started };
  }

  close(): void {
    this.downloading?.abort();
    this.recognizer?.unload();
    this.recognizer = null;
  }
}
