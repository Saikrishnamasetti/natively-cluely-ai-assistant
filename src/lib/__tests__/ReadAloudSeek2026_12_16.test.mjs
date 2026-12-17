// Read-aloud Back / Next (Left / Right arrows), asked for after a 2026-12-16
// mock interview: the user repeats the voice about a phrase behind and lost
// sentences; pausing to catch breath worked, but there was no way to hear a
// sentence again or skip one. The queue (readAloudQueue.mjs) seeks by one piece
// from the one being heard; the Natural voice (readAloudNeuralEngine.mjs) says
// which phrase is audible on the AudioContext clock. Platform-independent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpeechQueue } from '../readAloudQueue.mjs';
import { createNeuralEngine } from '../readAloudNeuralEngine.mjs';

const A = 'Alpha sentence talks about the first step of the plan.'; // 54
const B = 'Bravo sentence covers the second step in some more detail.'; // 58
const C = 'Charlie sentence closes the answer with the final check.'; // 56

/** An engine that reports position() as the test sets it; cancel() clears it, like the Natural voice. */
function fakeEngine({ positions = true } = {}) {
    const spoken = [];
    let cancels = 0;
    const e = {
        spoken,
        pos: null,
        get cancels() { return cancels; },
        speak(text, h, index) { spoken.push({ text, index, ...h }); },
        cancel() { cancels += 1; e.pos = null; },
        start(i) { spoken[i].onStart(); },
        end(i) { spoken[i].onEnd(); },
    };
    if (positions) e.position = () => e.pos;
    return e;
}

/** A queue with A, then B and C merged, all handed out; the second utterance is playing. */
function playingSecond(opts) {
    const e = fakeEngine(opts);
    const q = createSpeechQueue(e, opts);
    q.push([A, B, C]);
    assert.deepEqual(e.spoken.map((s) => s.text), [A, `${B} ${C}`]);
    e.start(0);
    e.end(0);
    e.start(1);
    return { e, q };
}

test('Back well into a sentence plays that sentence again, alone and at once', () => {
    const { e, q } = playingSecond();
    e.pos = { index: 1, frac: 0.9 }; // deep into C
    assert.deepEqual(q.seek(-1), [C]);
    assert.equal(e.cancels, 1, 'the voice stops where it was');
    assert.equal(e.spoken.at(-1).text, C);
});

test('Back just after a sentence began goes to the one before it (the one the user was still repeating)', () => {
    const { e, q } = playingSecond();
    e.pos = { index: 1, frac: 0.55 }; // ~4 characters into C
    assert.deepEqual(q.seek(-1), [B, C]);
    assert.deepEqual(e.spoken.slice(2).map((s) => s.text), [B, C]);
});

test('Next skips the rest of the sentence being heard', () => {
    const { e, q } = playingSecond();
    e.pos = { index: 1, frac: 0.2 }; // in B
    assert.deepEqual(q.seek(1), [C]);
    assert.equal(e.spoken.at(-1).text, C);
});

test('two Back presses before the first is heard go two sentences back', () => {
    const { e, q } = playingSecond();
    e.pos = { index: 1, frac: 0.9 };
    q.seek(-1); // -> C, still being made
    assert.deepEqual(q.seek(-1), [B, C], 'counted from where the last seek went');
    assert.deepEqual(q.seek(-1), [A, B, C]);
    assert.deepEqual(q.seek(-1), [A, B, C], 'never before the first sentence');
});

test('after everything was heard, Back replays the last sentence and Next stops', () => {
    const e = fakeEngine();
    const q = createSpeechQueue(e);
    q.push([A, B]);
    e.start(0); e.end(0); e.start(1); e.end(1);
    e.pos = null; // nothing scheduled any more
    assert.deepEqual(q.seek(-1), [B]);
    const before = e.spoken.length;
    e.start(before - 1); e.end(before - 1);
    e.pos = null;
    assert.deepEqual(q.seek(1), [], 'nothing after the end');
    assert.equal(e.spoken.length, before, 'nothing more is spoken');
});

test('nothing heard yet: no seek, nothing stopped (system voice, no position)', () => {
    const e = fakeEngine({ positions: false });
    const q = createSpeechQueue(e);
    q.push([A, B]);
    assert.equal(q.seek(-1), null);
    assert.equal(q.seek(1), null);
    assert.equal(e.cancels, 0);
});

test('system voice: Back restarts the utterance, or the sentence before it right after it began; Next goes past it', () => {
    let clock = 10_000;
    const now = () => clock;
    let r = playingSecond({ positions: false, now });
    clock += 5000;
    assert.deepEqual(r.q.seek(-1), [B, C], 'restart the utterance being heard');
    r = playingSecond({ positions: false, now });
    clock += 500;
    assert.deepEqual(r.q.seek(-1), [A, B, C], 'it had only just begun: the sentence before it');
    r = playingSecond({ positions: false, now });
    assert.deepEqual(r.q.seek(1), [], 'past the utterance');
});

test('onBusy: true while there is something to say, false once said, cancelled, or skipped to the end', () => {
    const e = fakeEngine();
    const busy = [];
    const q = createSpeechQueue(e, { onBusy: (b) => busy.push(b) });
    q.push([A]);
    assert.deepEqual(busy, [true]);
    e.start(0); e.end(0);
    assert.deepEqual(busy, [true, false]);
    q.push([B, C]);
    q.cancel();
    assert.deepEqual(busy, [true, false, true, false]);
    q.push([A, B]);
    e.start(e.spoken.length - 2);
    e.pos = { index: 0, frac: 0.5 };
    q.seek(1); // -> B
    e.pos = { index: e.spoken.at(-1).index, frac: 0.9 };
    q.seek(1); // past the end
    assert.equal(busy.at(-1), false);
});

test('a paused voice is not timed out: the stall guard waits while held', () => {
    const pending = new Map();
    let id = 0;
    const timers = {
        setTimer: (fn, ms) => { pending.set(++id, { fn, ms }); return id; },
        clearTimer: (h) => pending.delete(h),
        fireAll: () => { for (const [k, t] of [...pending]) { pending.delete(k); t.fn(); } },
    };
    let held = true;
    const e = fakeEngine();
    const long = (c) => `${c.repeat(150)}.`;
    const q = createSpeechQueue(e, { ...timers, held: () => held });
    q.push([long('a'), long('b'), long('c')]);
    assert.equal(e.spoken.length, 2);
    timers.fireAll();
    timers.fireAll();
    assert.equal(e.spoken.length, 2, 'paused: nothing ended, nothing more handed out');
    held = false;
    timers.fireAll();
    assert.equal(e.spoken.length, 3, 'playing again: the guard works as before');
});

test('the Natural voice reports the audible phrase on the AudioContext clock', async () => {
    const ctx = {
        currentTime: 0,
        outputLatency: 0,
        state: 'running',
        destination: {},
        createBuffer: (ch, length, rate) => ({ duration: length / rate, copyToChannel() {} }),
        createBufferSource: () => ({ buffer: null, onended: null, connect() {}, start() {}, stop() {} }),
    };
    const engine = createNeuralEngine({
        getContext: () => ctx,
        synthesize: async () => ({ samples: new Float32Array(22050 * 2), sampleRate: 22050 }), // 2 s each
        setTimer: () => 0,
        clearTimer: () => {},
    });
    assert.equal(engine.position(), null, 'nothing scheduled');
    const h = { onStart() {}, onEnd() {} };
    engine.speak('one', h, 4);
    engine.speak('two', h, 5);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    ctx.currentTime = 1;
    assert.deepEqual(engine.position(), { index: 4, frac: 0.5 });
    ctx.currentTime = 3.5;
    assert.deepEqual(engine.position(), { index: 5, frac: 0.75 });
    engine.cancel();
    assert.equal(engine.position(), null, 'cancel forgets it all');
});
