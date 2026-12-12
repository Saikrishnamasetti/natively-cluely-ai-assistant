// Read-aloud echo guard.
//
// Read-aloud plays answers through the speakers or earphones, and the meeting
// audio capture records whatever plays there. Windows device loopback has no way
// to leave Natively's own sound out, so the answer came back as the interviewer:
// in a real interview 20+ "interviewer" lines were the voice reading answers, and
// What to Answer then answered those, or the voice's own clarifying question,
// instead of the real question. Since 2026-12-11 the default Windows output is
// captured with process loopback (Windows 10 2004 and later), which leaves
// Natively's processes out, as macOS ScreenCaptureKit does. This guard still
// covers another output device picked in Settings, older Windows, a failed
// process loopback and the macOS Core Audio tap.
//
// The overlay notes each piece of text it queues for speech; meeting-audio
// transcript segments that mostly repeat it, while it can still be playing or
// still be on its way out of the transcriber, lose the repeated words.
//
// Matching is by word pairs, so transcription slips ("Apollo Alto") only lose a
// few. A segment under MIN_WORDS is dropped only when it is word for word a run
// of what was spoken and not just a reply word ("Okay.", "Yeah, sure" are kept):
// the voice pauses at commas and full stops, and the transcriber returns it in
// pieces like "For example." and "At Northwind", which the 2026-12-10 interview
// then answered as the interviewer's question. An interviewer cutting in while the
// voice still plays is often transcribed in the same segment as its last words;
// a run of MIN_WORDS unmatched words at either end of the segment is kept.
//
// The overlay also reports the voice pausing, playing again and stopping: a
// pause freezes the windows (the rest of the answer plays after it), a stop
// ends them once the transcriber has caught up.
//
// Pure module — no DOM, no Electron — so it is unit-testable.

/**
 * The voice is assumed to take at most this long per character, so a note never
 * expires early. Measured 2026-12-10 with the pauses at commas and full stops:
 * 77-86 ms at rate 0.95, 87-98 ms at the slowest rate, 0.8.
 */
const MS_PER_CHAR = 110;
/**
 * How long after the audio a transcriber may finalize it. Local Parakeet's p95
 * is ~5 s, but in a 2026-12-10 practice interview a sentence of unbroken speech
 * came back ~12 s after it was spoken.
 */
const TAIL_MS = 12000;
const MIN_WORDS = 4;
/** Share of a segment's word pairs that must appear in what was spoken. */
const ECHO_SHARE = 0.5;
/** Words that make up a short reply on their own; a segment of only these is never echo. */
const REPLY_WORDS = new Set(('yes yeah yep yup ok okay right sure no nope mm mhm hmm mmhmm uh um ah oh '
    + 'thanks thank you sorry pardon what why how great good cool fine got it i see alright all go ahead '
    + 'hello hi bye perfect exactly correct true').split(' '));

const normalize = (token) => token.toLowerCase().replace(/['’‘`]/g, '');

/** Words with where each starts and ends in the text. */
const tokens = (text) => {
    const out = [];
    for (const m of String(text ?? '').matchAll(/[\p{L}\p{N}'’‘`]+/gu)) {
        const word = normalize(m[0]);
        if (word) out.push({ word, start: m.index, end: m.index + m[0].length });
    }
    return out;
};

const pairs = (ws) => {
    const out = new Set();
    for (let i = 1; i < ws.length; i += 1) out.add(`${ws[i - 1]} ${ws[i]}`);
    return out;
};

export function createEchoGuard({ now = Date.now } = {}) {
    /** @type {{ pairs: Set<string>, seq: string, until: number, closed?: boolean }[]} */
    let notes = [];
    // When the queued speech should finish: text queued behind other text is
    // spoken after it, so its window starts there, not when it was noted.
    let busyUntil = 0;
    // Windows are on a clock that stands still while the voice is paused.
    let pausedAt = null;
    let pausedTotal = 0;
    const clock = () => (pausedAt ?? now()) - pausedTotal;
    const live = () => {
        const t = clock();
        notes = notes.filter((n) => n.until > t);
        return notes;
    };

    return {
        /** The overlay queued this text for speech. */
        noteSpoken(text) {
            const ws = tokens(text).map((w) => w.word);
            if (ws.length < 2) return;
            const t = clock();
            busyUntil = Math.max(busyUntil, t) + String(text).length * MS_PER_CHAR;
            const until = busyUntil + TAIL_MS;
            // An early sentence can come back from the transcriber while later
            // ones still play, so the whole answer is watched until all of it is out.
            notes = live().map((n) => (n.closed ? n : { ...n, until: Math.max(n.until, until) }));
            notes.push({ pairs: pairs(ws), seq: ` ${ws.join(' ')} `, until });
        },
        /** The voice paused, played again, or stopped (a new answer, read-aloud off, the meeting ended). */
        noteVoice(state) {
            if (state === 'paused') {
                pausedAt ??= now();
            } else if (state === 'playing') {
                if (pausedAt != null) pausedTotal += now() - pausedAt;
                pausedAt = null;
            } else if (state === 'stopped') {
                // Stopped at the pause, if paused: the clock then jumps over the pause.
                const t = clock();
                pausedAt = null;
                busyUntil = t;
                notes = notes.map((n) => ({ ...n, closed: true, until: Math.min(n.until, t + TAIL_MS) }));
            }
        },
        /** True while something read-aloud queued can still be playing or being transcribed. */
        speaking() {
            return live().length > 0;
        },
        /**
         * A meeting-audio segment without the read-aloud playing back in it:
         * '' when it is all echo, the text unchanged when it is not echo.
         */
        withoutEcho(text) {
            if (!live().length) return text;
            const ws = tokens(text);
            if (ws.length < MIN_WORDS) {
                const words = ws.map((w) => w.word);
                if (words.every((w) => REPLY_WORDS.has(w))) return text;
                const run = ` ${words.join(' ')} `;
                return notes.some((n) => n.seq.includes(run)) ? '' : text;
            }
            const matched = new Array(ws.length).fill(false);
            const segment = new Set();
            let hits = 0;
            for (let i = 0; i + 1 < ws.length; i += 1) {
                const key = `${ws[i].word} ${ws[i + 1].word}`;
                const hit = notes.some((n) => n.pairs.has(key));
                if (hit && !segment.has(key)) hits += 1;
                segment.add(key);
                if (hit) matched[i] = matched[i + 1] = true;
            }
            if (hits / segment.size < ECHO_SHARE) return text;
            // Unmatched runs at the edges: the interviewer speaking before or after the voice.
            let lead = 0;
            while (lead < ws.length && !matched[lead]) lead += 1;
            let tail = ws.length;
            while (tail > lead && !matched[tail - 1]) tail -= 1;
            const s = String(text);
            const kept = [];
            if (lead >= MIN_WORDS) kept.push(s.slice(0, ws[lead].start).trim());
            if (ws.length - tail >= MIN_WORDS) kept.push(s.slice(ws[tail].start).trim());
            return kept.join(' ');
        },
    };
}
