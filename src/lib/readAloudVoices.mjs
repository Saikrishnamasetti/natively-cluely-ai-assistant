// Read-aloud: which of the OS voices behind speechSynthesis to use.
//
// rankVoices() orders voices best-first for a language: the right language
// first (exact tag, then same language, then English), then names that mark a
// higher-quality voice (Natural, Neural, Premium, Enhanced, Siri), then the OS
// default. Novelty voices (macOS "Bubbles", "Zarvox", …) sink to the bottom.
//
// Privacy: a voice with localService === false is synthesized by a cloud
// service, so the text leaves the machine. Those are ranked after every local
// voice and pickVoice() never chooses one on its own; only an explicit,
// saved choice selects it.
//
// Pure module — takes plain objects shaped like SpeechSynthesisVoice.

const QUALITY = /\b(natural|neural|premium|enhanced|siri)\b/i;
const NOVELTY = /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|organ|superstar|trinoids|whisper|wobble|zarvox)\b/i;
const ELOQUENCE = /^(eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley)\b/i;

const norm = (tag) => String(tag || '').replace('_', '-').toLowerCase();

export function isOnlineVoice(v) {
    return v?.localService === false;
}

export function scoreVoice(v, lang = 'en-US') {
    const want = norm(lang);
    const have = norm(v.lang);
    const primary = (t) => t.split('-')[0];
    let score = 0;
    if (have === want) score += 300;
    else if (primary(have) === primary(want)) score += 200;
    else if (primary(have) === 'en') score += 100;
    if (QUALITY.test(v.name)) score += 50;
    if (v.default) score += 5;
    if (NOVELTY.test(v.name)) score -= 400;
    if (ELOQUENCE.test(v.name)) score -= 40;
    return score;
}

export function rankVoices(voices, lang = 'en-US') {
    return [...(voices || [])]
        .map((v, i) => ({ v, i, s: scoreVoice(v, lang), online: isOnlineVoice(v) }))
        // Local before online, then score, then the OS's own order.
        .sort((a, b) => (a.online - b.online) || (b.s - a.s) || (a.i - b.i))
        .map((x) => x.v);
}

/** The saved voice if it still exists, else the best local voice, else null. */
export function pickVoice(voices, lang = 'en-US', savedURI = null) {
    if (savedURI) {
        const saved = (voices || []).find((v) => v.voiceURI === savedURI);
        if (saved) return saved;
    }
    return rankVoices(voices, lang).find((v) => !isOnlineVoice(v)) ?? null;
}

/** UI language (src/i18n.tsx Lang) to the BCP-47 tag voices are matched on. */
export function speechLangFor(uiLang) {
    return { en: 'en-US', ru: 'ru-RU', zh: 'zh-CN', ja: 'ja-JP', es: 'es-ES' }[uiLang] ?? 'en-US';
}
