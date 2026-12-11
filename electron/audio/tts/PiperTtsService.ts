/**
 * Main-process owner of read-aloud's Natural voice (Piper "amy" on sherpa-onnx):
 * where the voice is saved, its download and SHA-256 check, and the
 * utilityProcess that turns text into audio (piperWorker.ts).
 *
 * The process is started when read-aloud is switched on with the Natural voice
 * (the model loads and runs one warm-up phrase then, not at the first answer)
 * and kept until it is switched off or the app quits. Requests run one at a
 * time; cancel() drops the ones not yet sent, so a new answer waits behind at
 * most the phrase being made, not a backlog from the answer it replaced.
 *
 * macOS and Windows share this file. What differs is whether sherpa-onnx's
 * prebuilt binary loads at all, decided by piperSupport() (src/lib/piperVoice.mjs).
 */
import { app } from 'electron';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { PIPER_VOICE, PIPER_VOICE_BYTES, piperSupport } from '../../../src/lib/piperVoice.mjs';
import { downloadModelFilesResumable } from '../whisper/resumableDownload';
import { resolveBundledScript } from '../../rag/resolveRagWorker';
import { SettingsManager } from '../../services/SettingsManager';
import type { TtsStatus } from '../../../src/types/tts';

export interface TtsAudio {
  samples: Float32Array;
  sampleRate: number;
  /** Time the worker spent on it. */
  ms: number;
}

// 2 threads, not the 4 the app's other ONNX models get: on the i7-10750H bench
// the first phrase's p95 was 335 ms at 2 threads and 458 ms at 4, with the same
// median, and it leaves cores for local speech-to-text running at the same time.
const NUM_THREADS = 2;
const MAX_TEXT = 1000;

interface Job {
  id: number;
  text: string;
  speed: number;
  resolve: (audio: TtsAudio) => void;
  reject: (err: Error) => void;
}

interface UtilityChild {
  postMessage(message: unknown): void;
  kill(): boolean;
  on(event: 'message', listener: (message: any) => void): this;
  on(event: 'exit', listener: (code: number) => void): this;
}

export function defaultVoiceDir(): string {
  return path.join(app.getPath('userData'), 'tts-voices');
}

export function voiceDir(): string {
  return SettingsManager.getInstance().get('ttsVoiceDir') || defaultVoiceDir();
}

/** Where downloadModelFilesResumable puts a repo file: <dir>/<org>/<repo>/<file>. */
function voiceFile(dir: string, file: string): string {
  return path.join(dir, ...PIPER_VOICE.repo.split('/'), file);
}

function isInstalled(dir: string): boolean {
  return PIPER_VOICE.files.every((f) => {
    try { return fs.statSync(voiceFile(dir, f.path)).size === f.size; } catch { return false; }
  });
}

function sha256Of(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('error', reject).on('data', (c) => hash.update(c)).on('end', () => resolve(hash.digest('hex')));
  });
}

function workerPath(): string {
  // utilityProcess.fork needs a real file: piperWorker.js is listed in package.json's asarUnpack.
  return resolveBundledScript(__dirname, ['audio', 'tts', 'piperWorker.js'], { unpackFromAsar: true });
}

class PiperTtsService {
  private child: UtilityChild | null = null;
  private ready: Promise<void> | null = null;
  private engine: TtsStatus['engine'] = 'stopped';
  private error: string | undefined;
  private downloading: Promise<void> | null = null;
  private jobs: Job[] = [];
  private inFlight: Job | null = null;
  private nextId = 1;

  status(): TtsStatus {
    const support = piperSupport(process.platform, process.arch, os.release());
    const dir = voiceDir();
    return {
      available: support.ok,
      reason: support.ok ? undefined : support.reason,
      installed: isInstalled(dir),
      downloading: this.downloading !== null,
      engine: this.engine,
      error: this.error,
      dir,
      sizeBytes: PIPER_VOICE_BYTES,
      voiceName: PIPER_VOICE.name,
    };
  }

  /** Downloads (resuming a cut transfer) and checks every file's SHA-256. Shared while it runs. */
  download(onProgress: (fraction: number) => void): Promise<void> {
    if (this.downloading) return this.downloading;
    const dir = voiceDir();
    const loaded = new Map<string, number>();
    this.error = undefined;
    this.downloading = (async () => {
      try {
        await downloadModelFilesResumable({
          cacheDir: dir,
          repo: PIPER_VOICE.repo,
          files: PIPER_VOICE.files.map((f) => f.path),
          onProgress: (e) => {
            loaded.set(e.file, e.loaded);
            onProgress(Math.min(1, [...loaded.values()].reduce((a, b) => a + b, 0) / PIPER_VOICE_BYTES));
          },
        });
        // resumableDownload skips a file the server reports as missing or sizeless, so
        // completeness is checked here as well as content.
        for (const f of PIPER_VOICE.files) {
          const file = voiceFile(dir, f.path);
          const actual = fs.existsSync(file) ? await sha256Of(file) : 'missing';
          if (actual !== f.sha256) {
            fs.rmSync(file, { force: true });
            throw new Error(`${f.path} failed its integrity check (${actual === 'missing' ? 'not downloaded' : 'content differs'}).`);
          }
        }
      } catch (err) {
        this.error = (err as Error)?.message ?? String(err);
        throw err;
      } finally {
        this.downloading = null;
      }
    })();
    return this.downloading;
  }

  /** Changes the folder; the voice is looked for (or downloaded) there from now on. */
  setDir(dir: string): boolean {
    if (!path.isAbsolute(dir)) return false;
    this.stop();
    return SettingsManager.getInstance().set('ttsVoiceDir', dir);
  }

  /** Starts the voice process and loads the model; resolves once a phrase can be made. */
  start(): Promise<void> {
    if (this.ready) return this.ready;
    const status = this.status();
    if (!status.available) return Promise.reject(new Error(status.reason));
    if (!status.installed) return Promise.reject(new Error('The Natural voice is not downloaded.'));

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { utilityProcess } = require('electron') as {
      utilityProcess: { fork(modulePath: string, args?: string[], options?: Record<string, unknown>): UtilityChild };
    };
    const child = utilityProcess.fork(workerPath(), [], { serviceName: 'Natively Voice', stdio: 'inherit' });
    this.child = child;
    this.engine = 'starting';
    this.error = undefined;
    this.ready = new Promise<void>((resolve, reject) => {
      child.on('message', (msg) => {
        if (this.child !== child) return;
        if (msg?.type === 'ready') {
          this.engine = 'ready';
          console.log(`[tts] Natural voice ready in ${msg.ms} ms`);
          resolve();
        } else if (msg?.type === 'error' && msg.id == null) {
          // The model did not load: report it and let read-aloud use the system voice.
          this.fail(new Error(String(msg.message)));
          reject(new Error(String(msg.message)));
        } else if (msg?.id != null) {
          const job = this.inFlight;
          if (!job || job.id !== msg.id) return; // a late reply to a dropped request
          this.inFlight = null;
          if (msg.type === 'audio') job.resolve({ samples: msg.samples, sampleRate: msg.sampleRate, ms: msg.ms });
          else job.reject(new Error(String(msg.message)));
          this.pump();
        }
      });
      child.on('exit', (code) => {
        if (this.child !== child) return;
        const err = new Error(`The Natural voice stopped unexpectedly (exit ${code}).`);
        this.fail(err);
        reject(err);
      });
    });
    this.ready.catch(() => { /* reported through status() and to the caller */ });
    child.postMessage({ type: 'load', model: voiceFile(status.dir, PIPER_VOICE.model), tokens: voiceFile(status.dir, PIPER_VOICE.tokens), numThreads: NUM_THREADS });
    return this.ready;
  }

  async synthesize(text: string, speed: number): Promise<TtsAudio> {
    if (!this.ready) throw new Error('The Natural voice is not running.');
    await this.ready;
    if (!this.child) throw new Error('The Natural voice is not running.');
    return new Promise<TtsAudio>((resolve, reject) => {
      this.jobs.push({ id: this.nextId++, text: text.slice(0, MAX_TEXT), speed: Math.min(2, Math.max(0.5, speed || 1)), resolve, reject });
      this.pump();
    });
  }

  /** Drops every request not yet handed to the worker (the current answer was cut off). */
  cancel(): void {
    const dropped = this.jobs;
    this.jobs = [];
    for (const job of dropped) job.reject(new Error('cancelled'));
  }

  stop(): void {
    const child = this.child;
    this.child = null;
    this.ready = null;
    this.engine = 'stopped';
    this.rejectAll(new Error('The Natural voice was stopped.'));
    try { child?.kill(); } catch { /* already gone */ }
  }

  private pump(): void {
    if (this.inFlight || !this.child) return;
    const job = this.jobs.shift();
    if (!job) return;
    this.inFlight = job;
    this.child.postMessage({ type: 'synth', id: job.id, text: job.text, speed: job.speed });
  }

  private fail(err: Error): void {
    const child = this.child;
    this.child = null;
    this.ready = null;
    this.engine = 'error';
    this.error = err.message;
    console.warn(`[tts] ${err.message}`);
    this.rejectAll(err);
    try { child?.kill(); } catch { /* already gone */ }
  }

  private rejectAll(err: Error): void {
    const all = [...(this.inFlight ? [this.inFlight] : []), ...this.jobs];
    this.inFlight = null;
    this.jobs = [];
    for (const job of all) job.reject(err);
  }
}

/** One per process: esbuild inlines this module into several bundles (see SettingsManager.getInstance). */
export function piperTts(): PiperTtsService {
  const g = globalThis as unknown as { __nativelyPiperTtsV1__?: PiperTtsService };
  return (g.__nativelyPiperTtsV1__ ??= new PiperTtsService());
}
