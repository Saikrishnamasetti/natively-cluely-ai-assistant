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
 * `phrase` is the shorter breath where a long clause is cut (MAX_PHRASE_WORDS).
 */
export const PAUSE_SECONDS = Object.freeze({ phrase: 0.1, clause: 0.2, sentence: 0.4 });

/**
 * The most words voiced in one piece. Piper speaks a long stretch faster: amy
 * at 0.9 took 86 ms a sound over 9 words, 79 over 39 and 77 over 79 (measured
 * 2026-12-15), so the long sentences of an answer ran ahead of a listener
 * repeating them. A longer clause is cut into phrases, before a joining word
 * when there is one, each voiced on its own with a short breath after it.
 */
export const MAX_PHRASE_WORDS = 12;
const PHRASE_START = /^(?:and|but|or|so|while|when|where|which|who|because|before|after|until|since|then|to|with|without|across|through|during|from|for|into|using|by|including)$/i;
const NO_CUT_AFTER = /^(?:a|an|the|of|to|in|on|at|for|with|from|by|and|or|but|my|our|your|their|its|this|that|these|those)$/i;

/** @param {string[]} words @returns {string[][]} */
function phrases(words) {
  if (words.length <= MAX_PHRASE_WORDS) return [words];
  const mid = words.length / 2;
  // A cut never leaves "the", "of" or "and" hanging ("and | then" is one unit).
  const fits = (i) => i >= 4 && i <= words.length - 4 && !NO_CUT_AFTER.test(words[i - 1]);
  let cut = -1;
  for (let i = 0; i < words.length; i++) {
    if (fits(i) && PHRASE_START.test(words[i]) && (cut < 0 || Math.abs(i - mid) < Math.abs(cut - mid))) cut = i;
  }
  // No joining word: the boundary nearest the middle.
  for (let d = 0; cut < 0 && d <= mid; d++) {
    for (const i of [Math.floor(mid) - d, Math.ceil(mid) + d]) {
      if (fits(i)) { cut = i; break; }
    }
  }
  if (cut < 0) cut = Math.round(mid);
  return [...phrases(words.slice(0, cut)), ...phrases(words.slice(cut))];
}

// Said as words, or said in a way eSpeak does not guess. In a sentence eSpeak
// spells a short word in capitals (LAN as "L-A-N"), so these are lower-cased.
const RESPELL = Object.freeze({
  LAN: 'lan', WAN: 'wan', NAT: 'nat', SAN: 'san', SOC: 'sock', NOC: 'knock', ARP: 'arp', SIP: 'sip', RAM: 'ram',
  NIC: 'nick', NAC: 'nack', WAF: 'waf', PAM: 'pam', GUI: 'gooey', ISE: 'ice', ISO: 'eye-so', ITIL: 'eye-till',
  CISO: 'see-so', OSINT: 'oh-sint', CASB: 'caz-bee', SASE: 'sassy', OWASP: 'oh-wasp', XSOAR: 'X-soar',
  SBOM: 'S-bomb', IPAM: 'eye-pam', VLAN: 'vee-lan', WLAN: 'W-lan', VXLAN: 'V-X-lan', AAA: 'triple A',
  QoS: 'Q-o-S', SaaS: 'sass', PaaS: 'pass', IaaS: 'eye-az', DDoS: 'dee-doss', PoE: 'P-O-E', PoC: 'P-O-C',
  K8s: 'kates', EC2: 'E-C-2', MAC: 'mac', PIN: 'pin', ACK: 'ack', SYN: 'sin', DoS: 'doss', VeloCloud: 'Vello Cloud',
  CAB: 'cab', NAS: 'naz', VoIP: 'voyp', IPsec: 'I-P-sec',
});
const RESPELL_WORD = new RegExp(`\\b(${Object.keys(RESPELL).sort((a, b) => b.length - a.length).join('|')})(s?)\\b`, 'g');
// eSpeak says these as words already; any other capitals with a vowel are spelled.
const SAID_AS_WORDS = new Set(['SIEM', 'RAID', 'SAML', 'JSON', 'YAML', 'CIDR', 'NIST', 'CISA', 'HIPAA', 'DMARC', 'DKIM', 'SOAR', 'MITRE', 'SCADA', 'NASA', 'SPAN', 'FIPS', 'FISMA', 'YANG', 'ASCII', 'CAPEX', 'OPEX', 'REST', 'SOAP', 'AJAX', 'CRUD', 'UNIX', 'NATO']);
// Letter names joined by hyphens are read one by one; a lone "A" among them is
// read as the article, "Eh" as the letter.
const spell = (letters) => Array.from(letters, (c) => (c === 'A' ? 'Eh' : c)).join('-');

/**
 * Text → the same text as eSpeak should hear it, for the Natural voice only (the
 * screen keeps the answer as written). Written from what eSpeak made of the
 * 2026-12-15 mock interview: OSPF "ahspf", EIGRP "eye-gup", LACP "lackp", ITIL
 * "it-ill", 802.1X "eight hundred two point one X", 24/7 "twenty four slash seven".
 *
 * @param {string} text
 * @returns {string}
 */
export function respellForPiper(text) {
  return String(text)
    .replace(/\b24\/7\b/g, 'twenty-four seven')
    // eSpeak: "cutover" kjuːɾoʊvɚ ("cute-over", heard in the 2026-12-16 mock),
    // "prestage" pɹɛsteɪdʒ, "demarc" dᵻmɑːɹk. Hyphenated, each part is said right.
    .replace(/\b([Cc])utover(s?)\b/g, '$1ut-over$2')
    .replace(/\b([Pp])restag(e|es|ed|ing)\b/g, '$1re-stag$2')
    .replace(/\b([Dd])emarc(s?)\b/g, '$1ee-mark$2')
    .replace(/\bCI\/CD\b/g, 'C-I C-D')
    .replace(/\b802\.(\d+)([A-Za-z]{0,3})\b/g, (_, n, l) => `eight-oh-two dot ${n}${l ? ` ${spell(l.toUpperCase())}` : ''}`)
    .replace(/\bISO\s?27(\d)(\d)(\d)\b/g, (_, ...d) => `eye-so twenty-seven ${d.slice(0, 3).map((x) => (x === '0' ? 'oh' : x)).join(' ')}`)
    .replace(/(\d)\s?ms\b/g, '$1 milliseconds')
    .replace(/(\d)\s?Gbps\b/g, '$1 gig')
    .replace(/(\d)\s?Mbps\b/g, '$1 meg')
    .replace(/(?<=[A-Za-z])\/(?=[A-Za-z])/g, ' ') // TCP/IP, IDS/IPS, LAN/WAN: no "slash"
    .replace(/([A-Z])v(\d)\b/g, '$1 v$2') // IPv6, OSPFv3: the acronym, then the version
    .replace(RESPELL_WORD, (_, w, s) => RESPELL[w] + s)
    .replace(/\b([A-Z]{2,5})(s?)\b/g, (m, letters, s) =>
      /[AEIOU]/.test(letters) && !SAID_AS_WORDS.has(letters) ? spell(letters) + (s ? "'s" : '') : m);
}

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
 * A clause longer than MAX_PHRASE_WORDS is voiced as phrases, each but the
 * last ending in a comma (continuing intonation) and a `phrase` pause.
 *
 * @param {string} text
 * @param {(text: string, lang: string) => Promise<string[]>} phonemize
 * @returns {Promise<Array<{ ipa: string, pause: 'phrase' | 'clause' | 'sentence' | null }>>}
 */
export async function phonemeClauses(text, phonemize) {
  const out = [];
  const sentences = respellForPiper(text).split(SENTENCE_END); // [text, end, text, end, …, text]
  for (let i = 0; i < sentences.length; i += 2) {
    const end = sentences[i + 1]?.slice(-1);
    const pieces = sentences[i].split(CLAUSE_END); // [words, mark, words, mark, …, words]
    const clauses = [];
    for (let j = 0; j < pieces.length; j += 2) {
      const words = pieces[j].trim();
      if (!words) continue;
      const parts = phrases(words.split(/\s+/));
      for (let k = 0; k < parts.length; k++) {
        const ipa = (await phonemize(parts[k].join(' '), 'en-us')).join(' ').trim();
        if (!ipa) continue;
        if (k < parts.length - 1) clauses.push({ ipa, mark: ',', phrase: true });
        else clauses.push({ ipa, mark: pieces[j + 1]?.slice(-1) ?? '' });
      }
    }
    if (!clauses.length) continue;
    const last = clauses[clauses.length - 1];
    for (const c of clauses) {
      if (c !== last) out.push({ ipa: c.ipa + (c.mark || ','), pause: c.phrase ? 'phrase' : c.mark ? 'clause' : null });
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
 * @param {Array<{ samples: Float32Array, pause: 'phrase' | 'clause' | 'sentence' | null }>} clips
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
