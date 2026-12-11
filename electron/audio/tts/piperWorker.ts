/**
 * Read-aloud's Natural voice engine, run in its own utilityProcess by
 * PiperTtsService. Separate on purpose: sherpa-onnx ships its own onnxruntime
 * (1.28), and loading it in the process that already has the app's
 * onnxruntime-node (1.22) crashed with an access violation in testing.
 *
 * Text → eSpeak phonemes (phonemizer, WASM, bundled into this file) → Piper
 * (sherpa-onnx, CPU), one clause at a time with a pause after each comma and
 * sentence end → 22.05 kHz mono Float32 PCM, sent back to main.
 *
 * Messages (process.parentPort), handled one at a time in arrival order:
 *   { type: 'load', model, tokens, numThreads }  → { type: 'ready', ms } | { type: 'error', message }
 *   { type: 'synth', id, text, speed }           → { type: 'audio', id, samples, sampleRate, ms } | { type: 'error', id, message }
 */
import { phonemize } from 'phonemizer';
import { joinWithPauses, phonemeClauses } from '../../../src/lib/piperVoice.mjs';

interface ParentPort {
  on(event: 'message', listener: (e: { data: any }) => void): void;
  postMessage(message: unknown): void;
}

const port = (process as unknown as { parentPort: ParentPort }).parentPort;
let tts: any = null;

async function synthesize(text: string, speed: number): Promise<{ samples: Float32Array; sampleRate: number }> {
  const clauses = await phonemeClauses(text, phonemize);
  let sampleRate: number = tts.sampleRate;
  const clips = clauses.map(({ ipa, pause }) => {
    const phonemeCodepoints = [Array.from(ipa, (c) => c.codePointAt(0) as number)];
    // enableExternalBuffer: false — Electron's V8 memory cage refuses N-API external
    // buffers ("External buffers are not allowed"); plain Node accepts them, so only Electron shows it.
    const audio = tts.generate({ text, sid: 0, speed, enableExternalBuffer: false, generationConfig: { sid: 0, speed, phonemeCodepoints } });
    sampleRate = audio.sampleRate;
    return { samples: audio.samples as Float32Array, pause };
  });
  return { samples: joinWithPauses(clips, sampleRate, speed), sampleRate };
}

async function handle(msg: any): Promise<void> {
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);
  try {
    if (msg?.type === 'load') {
      // Required here, not at the top: a missing or unloadable binary is reported, not a crash at startup.
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const sherpa = require('sherpa-onnx-node');
      tts = new sherpa.OfflineTts({
        model: { vits: { model: msg.model, tokens: msg.tokens }, numThreads: msg.numThreads, provider: 'cpu' },
        maxNumSentences: 1,
      });
      await synthesize('Hello.', 1); // the first run allocates; pay for it before the first answer
      port.postMessage({ type: 'ready', ms: ms() });
    } else if (msg?.type === 'synth') {
      if (!tts) throw new Error('voice not loaded');
      const { samples, sampleRate } = await synthesize(String(msg.text), Number(msg.speed) || 1);
      port.postMessage({ type: 'audio', id: msg.id, samples, sampleRate, ms: ms() });
    }
  } catch (err) {
    port.postMessage({ type: 'error', id: msg?.id, message: (err as Error)?.message ?? String(err) });
  }
}

let queue: Promise<void> = Promise.resolve();
port.on('message', (e) => {
  queue = queue.then(() => handle(e.data));
});
