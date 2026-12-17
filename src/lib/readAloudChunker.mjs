// Read-aloud: turns a streamed AI answer into speakable sentences.
//
// The overlay feeds every streamed token in with push(); whole sentences come
// back out as soon as they are complete, so speech starts while the rest of
// the answer is still arriving. flush() returns whatever is left once the
// stream ends.
//
// - A sentence ends at . ! ? followed by whitespace, or at a newline — but not
//   after "e.g." / "i.e." / "vs.", which sit mid-sentence, nor after a list
//   item's number ("1. I'd start…"): the 2026-12-16 mock read "One." "Two."
//   "Three." aloud between the steps, and the user repeated them.
// - The FIRST chunk of an answer goes out early, so speech starts sooner: at
//   the first clause break (, ; : or a dash) once it holds EARLY_WORDS words,
//   or at the last word boundary once EARLY_CHARS characters have arrived —
//   never inside an unclosed (…), [link](…), **bold**, `code` span, and not
//   right after "the", "is", "of"… A cut between words gets a comma.
// - A run with no boundary is cut at the last space before SOFT_CAP
//   characters: Chromium's speechSynthesis stalls on very long utterances.
// - Markdown is stripped (bold, headings, bullets, links, inline code ticks).
// - Fenced code is never read: the first fence in an answer is announced
//   once ("Code shown on screen.") and its contents are skipped.
// - The trailing [[GIST]] teleprompter line is display metadata: it and
//   everything after it is dropped.
//
// Pure module — no DOM, no speechSynthesis — so it is unit-testable.

export const SOFT_CAP = 220;
// Measured in Electron with the Natural voice at 150 chars/s: first token to
// audio was 637 ms median at 6 words / 60 chars, 408 ms at 4 / 32.
export const EARLY_WORDS = 4;
export const EARLY_CHARS = 32;
export const CODE_NOTICE = 'Code shown on screen.';

const FENCE = '```';
const BOUNDARY = /[.!?](?=\s)|\n/g;
const MID_SENTENCE_ABBREV = /(?:\be\.g|\bi\.e|\bvs)$/i;
const LIST_NUMBER = /(?:^|\n)[ \t]*\d{1,2}$/;
const CLAUSE = /[,;:](?=\s)|\s[-–](?=\s)|—/g;

/** End index (exclusive) of the first sentence in `region`, or -1. */
function sentenceEnd(region) {
    BOUNDARY.lastIndex = 0;
    for (let m; (m = BOUNDARY.exec(region)); ) {
        if (m[0] !== '\n' && (MID_SENTENCE_ABBREV.test(region.slice(0, m.index)) || LIST_NUMBER.test(region.slice(0, m.index)))) continue;
        return m.index + 1;
    }
    return -1;
}

// True when `s` stops inside a span that cleanForSpeech can only strip whole.
function spanOpen(s) {
    let depth = 0;
    for (const ch of s) {
        if (ch === '(' || ch === '[') depth += 1;
        else if ((ch === ')' || ch === ']') && depth > 0) depth -= 1;
    }
    if (depth > 0) return true;
    const body = s.replace(/^\s*[-*+]\s+/gm, ''); // a bullet's "* " is not emphasis
    const odd = (re) => (body.match(re) || []).length % 2 === 1;
    return odd(/\*\*/g) || odd(/~~/g) || odd(/`/g) || odd(/(?<!\*)\*(?!\*)/g);
}

const words = (s) => (s.match(/[\p{L}\p{N}][^\s]*/gu) || []).length;

// A phrase does not end on these: cutting "the hardest part was | not" sounds
// broken, "the hardest part | was not" does not.
const FUNCTION_WORD_END = /(?:^|\s)(?:a|an|the|of|to|in|on|at|for|with|from|by|and|or|but|so|as|than|is|are|was|were|be|been|has|have|had|do|does|did|will|would|can|could|that|which|who|my|our|your|their|its|this|these|those|not|i|we|you|they|it|he|she)$/i;

/**
 * The early first chunk of `region`: where it ends, and whether it was cut
 * between words (it goes on) rather than at a clause break. null: keep reading.
 */
function earlyCut(region) {
    CLAUSE.lastIndex = 0;
    for (let m; (m = CLAUSE.exec(region)); ) {
        const end = m.index + m[0].length;
        if (words(region.slice(0, end)) >= EARLY_WORDS && !spanOpen(region.slice(0, end))) return { end, midPhrase: false };
    }
    // Ends in . ! ? — probably a sentence end waiting for the next token to confirm it.
    if (region.length < EARLY_CHARS || /[.!?]$/.test(region)) return null;
    let first = -1;
    for (let at = region.lastIndexOf(' ', EARLY_CHARS); at > 0; at = region.lastIndexOf(' ', at - 1)) {
        const head = region.slice(0, at);
        if (spanOpen(head)) continue;
        if (first === -1) first = at;
        if (words(head) < 3) break;
        if (!FUNCTION_WORD_END.test(head.trimEnd())) return { end: at, midPhrase: true };
    }
    return first === -1 || words(region.slice(0, first)) < 3 ? null : { end: first, midPhrase: true };
}

export function cleanForSpeech(text) {
    if (typeof text !== 'string') return '';
    return text
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // [label](url) -> label
        .replace(/`+/g, '')
        .replace(/^\s{0,3}#{1,6}\s+/gm, '')
        .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/gm, '')
        .replace(/^\s*>\s?/gm, '')
        // Underscore emphasis is left alone: it would mangle snake_case names.
        .replace(/(\*\*|\*|~~)(?=\S)([\s\S]*?\S)\1/g, '$2')
        // Inline math; a $ next to a digit is money ("$2M"), left for the normalizer.
        .replace(/\$\$?(?!\d)([^$]*)\$\$?(?!\d)/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
}

// Characters at the end of `buf` that might be the start of a fence or a
// [[GIST]] marker still being streamed; they are held back until the next
// token decides what they are.
function heldTailLength(buf) {
    const partials = ['``', '`', '[[GIST]', '[[GIST', '[[GIS', '[[GI', '[[G', '[[', '['];
    for (const p of partials) if (buf.endsWith(p)) return p.length;
    return 0;
}

export function createChunker() {
    let buf = '';
    let inFence = false;
    let announcedCode = false;
    let done = false;
    let emittedAny = false;

    const emit = (out, raw) => {
        if (done) return;
        const gistAt = raw.indexOf('[[GIST');
        if (gistAt !== -1) {
            raw = raw.slice(0, gistAt);
            done = true;
        }
        const clean = cleanForSpeech(raw);
        if (clean && /[\p{L}\p{N}]/u.test(clean)) {
            out.push(clean);
            emittedAny = true;
        }
    };

    const drain = (out, final) => {
        while (!done && buf.length > 0) {
            if (inFence) {
                const close = buf.indexOf(FENCE);
                if (close === -1) {
                    // Keep only what could be the start of the closing fence.
                    buf = final ? '' : buf.slice(-2);
                    return;
                }
                const lineEnd = buf.indexOf('\n', close + FENCE.length);
                if (lineEnd === -1 && !final) {
                    buf = buf.slice(close);
                    return;
                }
                buf = lineEnd === -1 ? '' : buf.slice(lineEnd + 1);
                inFence = false;
                continue;
            }

            const open = buf.indexOf(FENCE);
            const region = open === -1 ? buf : buf.slice(0, open);
            let end = sentenceEnd(region);
            let midPhrase = false;
            if (!emittedAny) {
                const early = earlyCut(region);
                // A cut between words only while the sentence is still arriving:
                // once its end is here, waiting for it costs nothing.
                if (early && (end === -1 || (early.end < end && !early.midPhrase))) ({ end, midPhrase } = early);
            }
            if (end !== -1) {
                // A cut between words carries a comma, so the voice keeps a
                // continuing intonation instead of ending the sentence there.
                emit(out, region.slice(0, end) + (midPhrase ? ',' : ''));
                buf = buf.slice(end);
                continue;
            }
            if (open !== -1) {
                emit(out, region);
                if (!announcedCode && !done) {
                    out.push(CODE_NOTICE);
                    announcedCode = true;
                    emittedAny = true;
                }
                buf = buf.slice(open + FENCE.length);
                inFence = true;
                continue;
            }
            if (region.length > SOFT_CAP) {
                const space = region.lastIndexOf(' ', SOFT_CAP);
                const cut = space > 0 ? space : SOFT_CAP;
                emit(out, region.slice(0, cut));
                buf = buf.slice(cut);
                continue;
            }
            if (final) {
                emit(out, buf);
                buf = '';
            }
            return;
        }
    };

    return {
        push(token) {
            const out = [];
            if (done || typeof token !== 'string' || token.length === 0) return out;
            buf += token;
            const held = heldTailLength(buf);
            if (held > 0) {
                const tail = buf.slice(-held);
                buf = buf.slice(0, -held);
                drain(out, false);
                buf += tail;
            } else {
                drain(out, false);
            }
            return out;
        },
        flush() {
            const out = [];
            drain(out, true);
            buf = '';
            done = true;
            return out;
        },
    };
}
