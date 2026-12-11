import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpeechQueue, MAX_UTTERANCE } from '../readAloudQueue.mjs';
import { SOFT_CAP } from '../readAloudChunker.mjs';

/** An engine whose utterances start and end only when the test says so. */
function fakeEngine() {
    const spoken = [];
    let cancels = 0;
    return {
        spoken,
        get cancels() { return cancels; },
        speak(text, h) { spoken.push({ text, ...h }); },
        cancel() { cancels += 1; },
        /** Start the utterance at `i`, as the voice would when it reaches it. */
        start(i) { spoken[i].onStart(); },
        end(i) { spoken[i].onEnd(); },
    };
}

const timers = () => {
    const pending = new Map();
    let id = 0;
    return {
        pending,
        setTimer: (fn, ms) => { pending.set(++id, { fn, ms }); return id; },
        clearTimer: (h) => pending.delete(h),
        fireAll: () => { for (const [k, t] of [...pending]) { pending.delete(k); t.fn(); } },
    };
};

test('the first sentence goes to the engine at once', () => {
    const e = fakeEngine();
    const q = createSpeechQueue(e);
    q.push(['In my last role at a fintech startup,']);
    assert.deepEqual(e.spoken.map((s) => s.text), ['In my last role at a fintech startup,']);
});

test('one utterance is queued ahead: a sentence arriving mid-playback is handed over at once', () => {
    const e = fakeEngine();
    const q = createSpeechQueue(e);
    q.push(['First.']);
    e.start(0);
    q.push(['Second.']); // arrives while the first plays and the slot ahead is empty
    assert.deepEqual(e.spoken.map((s) => s.text), ['First.', 'Second.']);
});

test('sentences arriving while two are out are merged into the next utterance', () => {
    const e = fakeEngine();
    const q = createSpeechQueue(e);
    q.push(['One.', 'Two.']);
    q.push(['Three.']);
    q.push(['Four.']);
    assert.equal(e.spoken.length, 2);
    e.start(0);
    e.end(0); // the slot frees up: everything pending goes as one utterance
    assert.deepEqual(e.spoken.map((s) => s.text), ['One.', 'Two.', 'Three. Four.']);
});

test('merged utterances stay under MAX_UTTERANCE (and so under SOFT_CAP)', () => {
    assert.ok(MAX_UTTERANCE <= SOFT_CAP);
    const e = fakeEngine();
    const q = createSpeechQueue(e);
    const sentence = 'This sentence is about forty-five characters.'; // 46
    q.push(Array.from({ length: 12 }, () => sentence));
    for (let i = 0; i < e.spoken.length; i++) {
        e.start(i);
        e.end(i);
    }
    const texts = e.spoken.map((s) => s.text);
    assert.equal(texts.join(' '), Array.from({ length: 12 }, () => sentence).join(' '));
    for (const t of texts) assert.ok(t.length <= MAX_UTTERANCE, `${t.length}`);
    assert.ok(texts.some((t) => t.length > 100), 'later utterances are merged');
});

test('the first utterance is never merged, even when a batch brings several sentences', () => {
    const e = fakeEngine();
    const q = createSpeechQueue(e);
    q.push(['Sure.', 'I would start with the requirements.', 'Then the API.']);
    assert.deepEqual(e.spoken.map((s) => s.text), ['Sure.', 'I would start with the requirements. Then the API.']);
});

test('MAX_UTTERANCE is the chunker SOFT_CAP', () => {
    assert.equal(MAX_UTTERANCE, SOFT_CAP);
});

test('a sentence the normalizer made longer than the cap is split at a word boundary', () => {
    const e = fakeEngine();
    const q = createSpeechQueue(e, { maxChars: 20, normalize: (s) => s.replace('$2M', '2 million dollars') });
    q.push(['It cost $2M and took a year.']);
    for (let i = 0; i < e.spoken.length; i++) { e.start(i); e.end(i); }
    const texts = e.spoken.map((s) => s.text);
    for (const t of texts) assert.ok(t.length <= 20, t);
    assert.equal(texts.join(' '), 'It cost 2 million dollars and took a year.');
});

test('the short tail of a capped sentence merges into the next one', () => {
    // Seen in the harness: "...a key-value store like" | "DynamoDB." | "Second, ..."
    const e = fakeEngine();
    const q = createSpeechQueue(e);
    q.push(['First.', 'x'.repeat(210)]);
    q.push(['DynamoDB.', 'Second, ' + 'y'.repeat(190) + '.']);
    e.start(0);
    e.end(0);
    assert.equal(e.spoken[2].text.startsWith('DynamoDB. Second,'), true);
});

test('normalize runs on each sentence before merging, and empty results are dropped', () => {
    const e = fakeEngine();
    const q = createSpeechQueue(e, { normalize: (s) => (s === '→' ? '' : s.toUpperCase()) });
    q.push(['a.', '→', 'b.']);
    assert.deepEqual(e.spoken.map((s) => s.text), ['A.', 'B.']);
});

test('cancel drops what is queued, stops the engine, and ignores late events', () => {
    const e = fakeEngine();
    const q = createSpeechQueue(e);
    q.push(['One.', 'Two.', 'Three.']);
    q.cancel();
    assert.equal(e.cancels, 1);
    e.end(0); // the cancelled engine reports its end late
    assert.equal(e.spoken.length, 2, 'nothing more is spoken for the old answer');
    q.push(['New answer.']);
    assert.equal(e.spoken.at(-1).text, 'New answer.');
});

test('onStart reports the index within the answer, restarting at 0 after cancel', () => {
    const e = fakeEngine();
    const starts = [];
    const q = createSpeechQueue(e, { onStart: ({ index }) => starts.push(index) });
    q.push(['A.', 'B.']);
    e.start(0);
    e.end(0);
    e.start(1);
    q.cancel();
    e.start(0); // stale
    q.push(['C.']);
    e.start(2);
    assert.deepEqual(starts, [0, 1, 0]);
});

test('an engine that never reports the end does not stall the answer', () => {
    const e = fakeEngine();
    const t = timers();
    const q = createSpeechQueue(e, { setTimer: t.setTimer, clearTimer: t.clearTimer });
    q.push(['One.', 'Two.']);
    q.push(['Three.']); // both slots are taken: it waits
    e.start(0);
    assert.equal(e.spoken.length, 2);
    t.fireAll(); // onEnd for "One." never came
    assert.deepEqual(e.spoken.map((s) => s.text), ['One.', 'Two.', 'Three.']);
});

test('an utterance that never even starts does not stall the answer', () => {
    const e = fakeEngine();
    const t = timers();
    const q = createSpeechQueue(e, { setTimer: t.setTimer, clearTimer: t.clearTimer });
    q.push(['One.', 'Two.']);
    q.push(['Three.']);
    t.fireAll(); // no onstart, no onend, ever
    assert.deepEqual(e.spoken.map((s) => s.text), ['One.', 'Two.', 'Three.']);
});

test('the guard is generous before start and tight after it', () => {
    const e = fakeEngine();
    const t = timers();
    const q = createSpeechQueue(e, { setTimer: t.setTimer, clearTimer: t.clearTimer });
    q.push(['One.']);
    const before = [...t.pending.values()][0].ms;
    e.start(0);
    const after = [...t.pending.values()][0].ms;
    assert.ok(before > after && after >= 2000, `${before} > ${after}`);
});

test('guards of a cancelled answer do nothing when they fire', () => {
    const e = fakeEngine();
    const t = timers();
    const q = createSpeechQueue(e, { setTimer: t.setTimer, clearTimer: t.clearTimer });
    q.push(['One.', 'Two.']);
    q.push(['Three.']);
    q.cancel();
    t.fireAll();
    assert.equal(e.spoken.length, 2);
});

test('a reported end clears the stall guard', () => {
    const e = fakeEngine();
    const t = timers();
    const q = createSpeechQueue(e, { setTimer: t.setTimer, clearTimer: t.clearTimer });
    q.push(['One.']);
    e.start(0);
    assert.equal(t.pending.size, 1);
    e.end(0);
    assert.equal(t.pending.size, 0);
});
