// Read-aloud's Natural-voice engine (readAloudNeuralEngine.mjs) against a fake
// AudioContext and a synthesizer whose phrases finish when the test says so:
// phrases are asked for at once (pipelined), played in order back to back,
// cancel silences everything and drops late audio, and a failed phrase goes to
// the fallback only after the audio already scheduled. Platform-independent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createNeuralEngine } from '../readAloudNeuralEngine.mjs';
import { createSpeechQueue } from '../readAloudQueue.mjs';

function fakeContext() {
  const ctx = {
    currentTime: 0,
    outputLatency: 0.02,
    state: 'running',
    destination: {},
    started: [],
    stopped: 0,
    createBuffer: (channels, length, sampleRate) => ({ duration: length / sampleRate, copyToChannel() {} }),
    createBufferSource: () => {
      const src = {
        buffer: null,
        onended: null,
        connect() {},
        start(at) { ctx.started.push({ at, duration: src.buffer.duration, src }); },
        stop() { ctx.stopped += 1; },
      };
      return src;
    },
  };
  return ctx;
}

/** synthesize() whose results the test resolves by index, in any order. */
function fakeSynth() {
  const calls = [];
  return {
    calls,
    synthesize: (text) => new Promise((resolve) => calls.push({ text, resolve })),
    /** Resolve call i with `seconds` of audio at 22.05 kHz. */
    give: (i, seconds) => calls[i].resolve({ samples: new Float32Array(Math.round(seconds * 22050)), sampleRate: 22050 }),
    fail: (i, error) => calls[i].resolve({ error }),
  };
}

function fakeTimers() {
  const pending = new Map();
  let id = 0;
  return {
    pending,
    setTimer: (fn, ms) => { pending.set(++id, { fn, ms }); return id; },
    clearTimer: (h) => pending.delete(h),
    fireAll: () => { for (const [k, t] of [...pending]) { pending.delete(k); t.fn(); } },
  };
}

const flush = () => new Promise((r) => setImmediate(r));

function setup() {
  const ctx = fakeContext();
  const synth = fakeSynth();
  const timers = fakeTimers();
  const fallbacks = [];
  let remoteCancels = 0;
  const engine = createNeuralEngine({
    getContext: () => ctx,
    synthesize: synth.synthesize,
    fallback: (text, h, error) => fallbacks.push({ text, h, error }),
    cancelRemote: () => { remoteCancels += 1; },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  return { ctx, synth, timers, fallbacks, engine, remoteCancels: () => remoteCancels };
}

const handlers = (log, name) => ({ onStart: () => log.push(`start ${name}`), onEnd: () => log.push(`end ${name}`) });

test('every phrase is asked for at once, so the next is made while one plays', () => {
  const { engine, synth } = setup();
  engine.speak('First.', handlers([], 1));
  engine.speak('Second.', handlers([], 2));
  return flush().then(() => assert.deepEqual(synth.calls.map((c) => c.text), ['First.', 'Second.']));
});

test('phrases play back to back in the order asked, even when the second is ready first', async () => {
  const { engine, synth, ctx } = setup();
  engine.speak('First.', handlers([], 1));
  engine.speak('Second.', handlers([], 2));
  await flush();
  synth.give(1, 2); // second finishes first
  await flush();
  assert.equal(ctx.started.length, 0, 'nothing plays before the first phrase is ready');
  synth.give(0, 1.5);
  await flush();
  assert.deepEqual(ctx.started.map((s) => s.at), [0, 1.5], 'the second starts where the first ends');
});

test('onStart fires at the scheduled start plus output latency; onEnd when the buffer ends', async () => {
  const { engine, synth, ctx, timers } = setup();
  const log = [];
  ctx.currentTime = 10;
  engine.speak('Hello.', handlers(log, 'a'));
  await flush();
  synth.give(0, 1);
  await flush();
  const [timer] = timers.pending.values();
  assert.equal(Math.round(timer.ms), 20, 'output latency 20 ms');
  timers.fireAll();
  ctx.started[0].src.onended();
  assert.deepEqual(log, ['start a', 'end a']);
});

test('cancel stops what plays, drops audio that arrives later, and tells main', async () => {
  const { engine, synth, ctx, remoteCancels } = setup();
  const log = [];
  engine.speak('Old one.', handlers(log, 'old'));
  engine.speak('Old two.', handlers(log, 'old2'));
  await flush();
  synth.give(0, 1);
  await flush();
  engine.cancel();
  assert.equal(ctx.stopped, 1, 'the playing source is stopped');
  assert.equal(remoteCancels(), 1);
  synth.give(1, 1); // late audio from the cut-off answer
  await flush();
  assert.equal(ctx.started.length, 1, 'late audio never plays');
  assert.deepEqual(log, [], 'no handlers fire for the old answer');
});

test('after cancel the next answer starts at once instead of after the old audio', async () => {
  const { engine, synth, ctx } = setup();
  engine.speak('Old.', handlers([], 'old'));
  await flush();
  synth.give(0, 30);
  await flush();
  ctx.currentTime = 1;
  engine.cancel();
  engine.speak('New.', handlers([], 'new'));
  await flush();
  synth.give(1, 1);
  await flush();
  assert.equal(ctx.started.at(-1).at, 1, 'scheduled now, not at the old tail (30 s)');
});

test('a phrase main could not make goes to the fallback once the scheduled audio has played', async () => {
  const { engine, synth, ctx, timers, fallbacks } = setup();
  engine.speak('Plays.', handlers([], 1));
  engine.speak('Fails.', handlers([], 2));
  await flush();
  synth.give(0, 2);
  synth.fail(1, 'voice process exited');
  await flush();
  const waits = [...timers.pending.values()].map((t) => Math.round(t.ms));
  assert.ok(waits.includes(2000), `fallback waits for the 2 s already scheduled: ${waits}`);
  timers.fireAll();
  assert.equal(fallbacks.length, 1);
  assert.equal(fallbacks[0].text, 'Fails.');
  assert.equal(fallbacks[0].error, 'voice process exited');
  void ctx;
});

test('an empty phrase ends without playing', async () => {
  const { engine, synth, ctx } = setup();
  const log = [];
  engine.speak('...', handlers(log, 'x'));
  await flush();
  synth.calls[0].resolve({ samples: new Float32Array(0), sampleRate: 22050 });
  await flush();
  assert.equal(ctx.started.length, 0);
  assert.deepEqual(log, ['end x']);
});

test('through the speech queue: the first chunk is asked for at once and one phrase is made ahead', async () => {
  const { engine, synth, ctx, timers } = setup();
  const q = createSpeechQueue(engine, { setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  q.push(['In my last role,']);
  await flush();
  assert.deepEqual(synth.calls.map((c) => c.text), ['In my last role,']);
  q.push(['I led the migration.', 'It took a year.']);
  await flush();
  assert.equal(synth.calls.length, 2, 'one more phrase is made while the first plays');
  synth.give(0, 1);
  await flush();
  assert.equal(ctx.started.length, 1);
});

// Pause / resume (Ctrl+`, 2026-12-03): the hook pauses by suspending the
// AudioContext. A phrase that arrives while paused must not resume it, or a
// paused answer would start talking again as soon as the next phrase is made.
test('a suspended context is resumed for a new phrase, unless the user is holding it paused', async () => {
  for (const held of [false, true]) {
    const ctx = fakeContext();
    ctx.state = 'suspended';
    let resumed = 0;
    ctx.resume = () => { resumed += 1; ctx.state = 'running'; return Promise.resolve(); };
    const synth = fakeSynth();
    const engine = createNeuralEngine({ getContext: () => ctx, synthesize: synth.synthesize, held: () => held, setTimer: () => 0, clearTimer: () => {} });
    engine.speak('Next phrase.', handlers([], 1));
    await flush();
    synth.give(0, 1);
    await flush();
    assert.equal(resumed, held ? 0 : 1, held ? 'paused stays paused' : 'a never-unlocked context is started');
    assert.equal(ctx.started.length, 1, 'the phrase is still scheduled, to play once resumed');
  }
});
