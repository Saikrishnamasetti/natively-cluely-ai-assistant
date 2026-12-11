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
// The engine is injected — { speak(text, { onStart, onEnd }), cancel() } — so
// the same queue drives the system voice and, later, other engines, and the
// logic is unit-testable with a fake. Pure module: no DOM.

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

export function createSpeechQueue(engine, opts = {}) {
    const maxChars = opts.maxChars ?? MAX_UTTERANCE;
    const normalize = opts.normalize ?? ((s) => s);
    const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h));
    let pending = [];
    let inFlight = 0;
    let gen = 0;
    let index = 0;

    const take = () => {
        let text = pending.shift();
        // The answer's first utterance goes alone: it is the latency-critical
        // one, and an engine that synthesizes ahead takes longer on more text.
        if (index === 0) return text;
        while (pending.length && text.length + 1 + pending[0].length <= maxChars) {
            text += ' ' + pending.shift();
        }
        return text;
    };

    const pump = () => {
        while (inFlight < 2 && pending.length) dispatch(take());
    };

    const dispatch = (text) => {
        const myGen = gen;
        const myIndex = index++;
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
        const arm = (ms) => {
            if (timer !== undefined) clearTimer(timer);
            timer = setTimer(end, ms);
        };
        inFlight += 1;
        arm(guardMs(maxChars) + guardMs(text.length)); // may wait behind a whole utterance first
        engine.speak(text, {
            onStart: () => {
                if (myGen !== gen || ended) return;
                arm(guardMs(text.length));
                opts.onStart?.({ index: myIndex, text });
            },
            onEnd: end,
        });
    };

    return {
        /** Sentences from the chunker, in order. Empty ones are ignored. */
        push(sentences) {
            for (const s of sentences) pending.push(...splitLong(normalize(s), maxChars));
            pump();
        },
        /** Drop everything queued and stop the engine. */
        cancel() {
            gen += 1;
            pending = [];
            inFlight = 0;
            index = 0;
            engine.cancel();
        },
    };
}
