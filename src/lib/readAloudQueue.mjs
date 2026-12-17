// Read-aloud: hands the chunker's sentences to a speech engine as utterances.
//
// Speaking every sentence as its own utterance resets the voice's intonation
// at each one. This queue keeps at most two utterances with the engine — the
// one playing and one queued behind it — and merges whatever arrives in the
// meantime into the next utterance, up to maxChars:
//
// - A sentence that arrives while fewer than two are out goes at once, so the
//   first words of an answer never wait. The first utterance is never merged.
// - When an utterance ends, everything pending is merged (up to maxChars) into
//   the next one. The LLM writes faster than a voice speaks, so after the first
//   couple of utterances most of the answer is spoken in merged runs.
// - No utterance is longer than maxChars, the chunker's SOFT_CAP (220):
//   Chromium's speechSynthesis stalls on very long utterances. A sentence the
//   normalizer made longer than that ("$2M" -> "2 million dollars") is split
//   at a word boundary.
//
// Back and Next (seek) move by one piece — a sentence or phrase from the
// chunker — from the one being heard, so the user can hear again the sentence
// they lost while repeating it, or skip one. The queue keeps every piece of the
// answer for that; the engine may say which utterance is audible and how far
// into it (position()), else the last one reported started is used.
//
// The engine is injected — { speak(text, { onStart, onEnd }, index), cancel(),
// position?() } — so the same queue drives the system voice and the Natural
// voice, and the logic is unit-testable with a fake. Pure module: no DOM.

export const MAX_UTTERANCE = 220; // = readAloudChunker SOFT_CAP

function splitLong(text, max) {
    const out = [];
    while (text.length > max) {
        const space = text.lastIndexOf(' ', max);
        const cut = space > 0 ? space : max;
        out.push(text.slice(0, cut));
        text = text.slice(cut).trimStart();
    }
    if (text) out.push(text);
    return out;
}

/** Speaking rate assumed by the stall guard below, in characters per second. */
const GUARD_CHARS_PER_SEC = 10;
const guardMs = (chars) => 2000 + (chars / GUARD_CHARS_PER_SEC) * 1000;
/**
 * A Back press within this much of a piece's start goes to the piece before
 * it: the user repeats the voice about a phrase behind, so just after a new
 * piece starts, the one they lost is the previous one. ~2 s of speech (the
 * voice takes 77-98 ms per character, readAloudEcho.mjs).
 */
const BACK_GRACE_CHARS = 24;
const BACK_GRACE_MS = 2000;
/** While the voice is paused, the stall guard checks again this often instead of ending the utterance. */
const HELD_RECHECK_MS = 1000;

export function createSpeechQueue(engine, opts = {}) {
    const maxChars = opts.maxChars ?? MAX_UTTERANCE;
    const normalize = opts.normalize ?? ((s) => s);
    const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h));
    const now = opts.now ?? (() => Date.now());
    /** Every piece of the answer, in order: { text (normalized), raw (as the chunker gave it) }. */
    let items = [];
    /** The first piece not yet handed to the engine. */
    let next = 0;
    let inFlight = 0;
    let gen = 0;
    let index = 0;
    /** The next utterance goes alone: the answer's first, and the first after a seek. */
    let alone = true;
    /** Utterances of the answer by index: { from, to, text, startedAt? } (pieces [from, to)). */
    let utts = [];
    /** The highest utterance index reported started. */
    let started = -1;
    /** Where the last seek went, and the index of the first utterance after it. */
    let seekAt = null;
    let seekIndex = 0;
    let busy = false;

    const setBusy = (b) => {
        if (b === busy) return;
        busy = b;
        opts.onBusy?.(b);
    };

    const take = () => {
        const from = next;
        let to = from + 1;
        let text = items[from].text;
        // The answer's first utterance goes alone: it is the latency-critical
        // one, and an engine that synthesizes ahead takes longer on more text.
        // So does the first one after a seek, which the user is waiting for.
        if (!alone) {
            while (to < items.length && text.length + 1 + items[to].text.length <= maxChars) {
                text += ' ' + items[to].text;
                to += 1;
            }
        }
        alone = false;
        next = to;
        return { from, to, text };
    };

    const pump = () => {
        while (inFlight < 2 && next < items.length) dispatch(take());
        setBusy(inFlight > 0 || next < items.length);
    };

    const dispatch = ({ from, to, text }) => {
        const myGen = gen;
        const myIndex = index++;
        utts[myIndex] = { from, to, text };
        let ended = false;
        let timer;
        const end = () => {
            if (ended || myGen !== gen) return;
            ended = true;
            if (timer !== undefined) clearTimer(timer);
            inFlight -= 1;
            pump();
        };
        // An engine that never reports the end, or never even starts (Chromium
        // drops onend for some utterances), must not stall the rest of the
        // answer: the guard ends the utterance as far as the queue is concerned.
        // Ending one early only queues the next behind it, so it costs nothing.
        // Not while the voice is paused: the utterance is still to be heard.
        const arm = (ms) => {
            if (timer !== undefined) clearTimer(timer);
            timer = setTimer(() => {
                if (ended || myGen !== gen) return;
                if (opts.held?.()) arm(HELD_RECHECK_MS);
                else end();
            }, ms);
        };
        inFlight += 1;
        arm(guardMs(maxChars) + guardMs(text.length)); // may wait behind a whole utterance first
        engine.speak(text, {
            onStart: () => {
                if (myGen !== gen || ended) return;
                arm(guardMs(text.length));
                started = Math.max(started, myIndex);
                utts[myIndex].startedAt = now();
                opts.onStart?.({ index: myIndex, text });
            },
            onEnd: end,
        }, myIndex);
    };

    /** The piece at `share` (0..1) of the way through utterance u, and how many characters into it. */
    const pieceAt = (u, share) => {
        const at = share * u.text.length;
        let start = 0;
        for (let i = u.from; i < u.to - 1; i++) {
            const len = items[i].text.length + 1; // + the space it was merged with
            if (at < start + len) return { piece: i, into: at - start };
            start += len;
        }
        return { piece: u.to - 1, into: at - start };
    };

    return {
        /** Sentences from the chunker, in order. Empty ones are ignored. */
        push(sentences) {
            for (const s of sentences) {
                for (const text of splitLong(normalize(s), maxChars)) items.push({ text, raw: s });
            }
            pump();
        },
        /**
         * Back (-1) or ahead (+1) one piece from the one being heard: the
         * engine stops and the answer is spoken again from there. Returns the
         * raw text now queued from that point, or null when nothing of the
         * answer has been heard yet (nothing to go back or ahead from).
         */
        seek(delta) {
            const pos = engine.position?.();
            let target;
            const fromPiece = (piece, into) => (delta < 0 ? (into < BACK_GRACE_CHARS ? piece - 1 : piece) : piece + 1);
            if (pos && utts[pos.index]) {
                // The engine knows what is audible (or next up) and how far into it.
                const { piece, into } = pieceAt(utts[pos.index], Math.min(1, Math.max(0, pos.frac || 0)));
                target = fromPiece(piece, into);
            } else if (seekAt != null && started < seekIndex) {
                // Pressed again before the last seek was heard: count from where it went.
                target = fromPiece(seekAt, 0);
            } else {
                const u = utts[started];
                if (!u) return null;
                if (pos === null) {
                    // Nothing is playing or waiting to play: all of it was heard.
                    target = fromPiece(u.to, 0);
                } else {
                    // The engine cannot tell where it is in the utterance (the system voice).
                    const recent = now() - (u.startedAt ?? 0) < BACK_GRACE_MS;
                    target = delta < 0 ? (recent ? u.from - 1 : u.from) : u.to;
                }
            }
            target = Math.max(0, Math.min(target, items.length));
            gen += 1;
            inFlight = 0;
            engine.cancel();
            next = target;
            alone = true;
            seekAt = target;
            seekIndex = index;
            pump();
            return items.slice(target).map((p) => p.raw).filter((raw, i, all) => i === 0 || raw !== all[i - 1]);
        },
        /** Drop everything queued and stop the engine. */
        cancel() {
            gen += 1;
            items = [];
            next = 0;
            inFlight = 0;
            index = 0;
            alone = true;
            utts = [];
            started = -1;
            seekAt = null;
            seekIndex = 0;
            engine.cancel();
            setBusy(false);
        },
    };
}
