/**
 * The Natural voice for read-aloud: Piper "amy" (medium), run by sherpa-onnx in
 * its own utilityProcess (electron/audio/tts). The pure parts live here so main
 * and the tests share them: what to download and how to check it, where the
 * engine's prebuilt binaries load, and how text becomes Piper's phonemes.
 *
 * Picked by measurement on an i7-10750H (CPU): first phrase ready in ~250 ms,
 * and the fewest words misheard by Whisper of the voices tried (3.7%).
 */

/** Pinned so a changed or corrupted upstream file fails the install instead of loading. */
export const PIPER_VOICE = Object.freeze({
  id: 'en_US-amy-medium',
  name: 'Amy',
  repo: 'csukuangfj/vits-piper-en_US-amy-medium',
  model: 'en_US-amy-medium.onnx',
  tokens: 'tokens.txt',
  files: Object.freeze([
    Object.freeze({ path: 'en_US-amy-medium.onnx', size: 63201425, sha256: 'fbaa8e36d8f26fe6f3ebb65cab461e629d8b37a5b7c5fb78fb64317db73e1c25' }),
    Object.freeze({ path: 'tokens.txt', size: 921, sha256: '87c8ef66eae5473ed0cc0366b3964c736ca6c5f676c979522ea31234e47430b9' }),
  ]),
});

export const PIPER_VOICE_BYTES = PIPER_VOICE.files.reduce((n, f) => n + f.size, 0);

/**
 * Whether sherpa-onnx 2.0.1's prebuilt engine loads on this computer. Its macOS
 * addon is built for macOS 14 (arm64) and macOS 15 (x64) — read from the
 * binaries' LC_BUILD_VERSION — which is stricter than the 13.3 that the app's
 * own onnxruntime-node needs (onnxMacSupport.ts). Darwin N is macOS N - 9.
 * The Windows binaries link the C runtime statically (no Visual C++ runtime).
 *
 * @param {string} platform  process.platform
 * @param {string} arch      process.arch
 * @param {string} osRelease os.release()
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function piperSupport(platform, arch, osRelease) {
  switch (platform) {
    case 'win32':
      return arch === 'x64' || arch === 'arm64'
        ? { ok: true }
        : { ok: false, reason: 'The Natural voice needs 64-bit Windows.' };
    case 'darwin': {
      const needDarwin = arch === 'arm64' ? 23 : arch === 'x64' ? 24 : null;
      if (needDarwin === null) return { ok: false, reason: 'The Natural voice is not available on this Mac.' };
      const major = parseInt(String(osRelease), 10);
      return major >= needDarwin
        ? { ok: true }
        : { ok: false, reason: `The Natural voice needs macOS ${needDarwin - 9} or later.` };
    }
    default:
      return { ok: false, reason: 'The Natural voice is not available on this system.' };
  }
}

// Punctuation counts only before whitespace or the end, so "1,000" and "3.5" stay whole.
const SENTENCE_END = /([.!?]+)(?=\s|$)/;
const CLAUSE_END = /([,;:]+)(?=\s|$)/;

/**
 * Silence added after a clause (, ; :) and after a sentence (. ! ?), in seconds
 * at speed 1; slower speech gets proportionally longer pauses. Piper itself
 * leaves only 60-230 ms at a full stop or a comma (measured 2026-12-10, amy at
 * 0.95), so a listener reading along had no place to catch up. With these the
 * pause heard is 0.3-0.45 s at a comma and about 0.65 s at a full stop.
 */
export const PAUSE_SECONDS = Object.freeze({ clause: 0.2, sentence: 0.4 });

/**
 * Text → the clauses to voice one at a time, as IPA for Piper's
 * phonemeCodepoints, each with the pause to put after it. eSpeak (`phonemize`)
 * drops punctuation, so each clause is phonemized alone and its comma or
 * sentence end put back: Piper's tokens include `, . ? ! : ;`, which give it
 * the continuing or falling intonation and the question rise.
 *
 * Only punctuation in the text earns a pause. The text's own last clause gets
 * none unless it ends a sentence: a phrase that stops on a comma is the early
 * first chunk, cut at a clause or between two words (readAloudChunker), and it
 * goes straight on. A phrase with no end at all (cut at the length cap) gets a
 * falling end and no pause.
 *
 * @param {string} text
 * @param {(text: string, lang: string) => Promise<string[]>} phonemize
 * @returns {Promise<Array<{ ipa: string, pause: 'clause' | 'sentence' | null }>>}
 */
export async function phonemeClauses(text, phonemize) {
  const out = [];
  const sentences = String(text).split(SENTENCE_END); // [text, end, text, end, …, text]
  for (let i = 0; i < sentences.length; i += 2) {
    const end = sentences[i + 1]?.slice(-1);
    const pieces = sentences[i].split(CLAUSE_END); // [words, mark, words, mark, …, words]
    const clauses = [];
    for (let j = 0; j < pieces.length; j += 2) {
      const words = pieces[j].trim();
      if (!words) continue;
      const ipa = (await phonemize(words, 'en-us')).join(' ').trim();
      if (ipa) clauses.push({ ipa, mark: pieces[j + 1]?.slice(-1) ?? '' });
    }
    if (!clauses.length) continue;
    const last = clauses[clauses.length - 1];
    for (const c of clauses) {
      if (c !== last) out.push({ ipa: c.ipa + (c.mark || ','), pause: c.mark ? 'clause' : null });
    }
    if (end) out.push({ ipa: last.ipa + end, pause: 'sentence' });
    else if (last.mark) out.push({ ipa: last.ipa + last.mark, pause: null });
    else out.push({ ipa: last.ipa + '.', pause: null });
  }
  return out;
}

/**
 * Voiced clauses → one buffer, each followed by its pause.
 *
 * @param {Array<{ samples: Float32Array, pause: 'clause' | 'sentence' | null }>} clips
 * @param {number} sampleRate
 * @param {number} speed  the speaking speed the clips were made at (1 = normal)
 * @returns {Float32Array}
 */
export function joinWithPauses(clips, sampleRate, speed) {
  const gap = (pause) => (pause ? Math.round((sampleRate * PAUSE_SECONDS[pause]) / (speed > 0 ? speed : 1)) : 0);
  const out = new Float32Array(clips.reduce((n, c) => n + c.samples.length + gap(c.pause), 0));
  let at = 0;
  for (const c of clips) {
    out.set(c.samples, at);
    at += c.samples.length + gap(c.pause); // the gap stays zero-filled: silence
  }
  return out;
}
