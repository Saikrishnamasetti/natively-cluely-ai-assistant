// The Natural voice's pure parts (piperVoice.mjs): where sherpa-onnx's prebuilt
// engine loads (both platform branches, from the minos in its binaries), the
// pinned download, how text is split for Piper's phonemes, and the pauses put
// after each comma and sentence end (2026-12-10).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PAUSE_SECONDS, PIPER_VOICE, PIPER_VOICE_BYTES, joinWithPauses, phonemeClauses, piperSupport } from '../piperVoice.mjs';

test('Windows: 64-bit loads, 32-bit does not', () => {
  assert.deepEqual(piperSupport('win32', 'x64', '10.0.26300'), { ok: true });
  assert.deepEqual(piperSupport('win32', 'arm64', '10.0.22631'), { ok: true });
  assert.equal(piperSupport('win32', 'ia32', '10.0.19045').ok, false);
});

test('macOS: Apple silicon needs macOS 14 (Darwin 23), Intel macOS 15 (Darwin 24)', () => {
  assert.equal(piperSupport('darwin', 'arm64', '23.0.0').ok, true);
  assert.equal(piperSupport('darwin', 'arm64', '24.6.0').ok, true);
  const ventura = piperSupport('darwin', 'arm64', '22.6.0');
  assert.equal(ventura.ok, false);
  assert.match(ventura.reason, /macOS 14/);
  assert.equal(piperSupport('darwin', 'x64', '23.6.0').ok, false, 'Intel on Sonoma: addon minos is 15.0');
  assert.match(piperSupport('darwin', 'x64', '23.6.0').reason, /macOS 15/);
  assert.equal(piperSupport('darwin', 'x64', '24.1.0').ok, true);
});

test('other systems are not offered the voice', () => {
  assert.equal(piperSupport('linux', 'x64', '6.8.0').ok, false);
});

test('the download is pinned by size and SHA-256', () => {
  assert.equal(PIPER_VOICE.files.length, 2);
  for (const f of PIPER_VOICE.files) {
    assert.match(f.sha256, /^[0-9a-f]{64}$/);
    assert.ok(f.size > 0);
  }
  assert.ok(PIPER_VOICE.files.some((f) => f.path === PIPER_VOICE.model));
  assert.ok(PIPER_VOICE.files.some((f) => f.path === PIPER_VOICE.tokens));
  assert.equal(PIPER_VOICE_BYTES, 63201425 + 921);
});

/** Stands in for eSpeak: upper-cases, and drops punctuation the way phonemize does. */
const fakePhonemize = async (text) => [text.replace(/[,.!?;:]/g, '').toUpperCase()];

const clause = (ipa, pause) => ({ ipa, pause });

test('each sentence keeps its own end, so questions keep their intonation, and is followed by a sentence pause', async () => {
  assert.deepEqual(
    await phonemeClauses('We used Postgres. Why? Scale!', fakePhonemize),
    [clause('WE USED POSTGRES.', 'sentence'), clause('WHY?', 'sentence'), clause('SCALE!', 'sentence')],
  );
});

test('a comma inside a sentence splits it, keeps its continuing mark and gets a clause pause', async () => {
  assert.deepEqual(
    await phonemeClauses('Honestly, the hard part was alignment; we fixed it: slowly.', fakePhonemize),
    [clause('HONESTLY,', 'clause'), clause('THE HARD PART WAS ALIGNMENT;', 'clause'), clause('WE FIXED IT:', 'clause'), clause('SLOWLY.', 'sentence')],
  );
});

test('numbers with a comma or a decimal point are not split', async () => {
  const seen = [];
  const spy = async (text) => { seen.push(text); return [text]; };
  await phonemeClauses('We served 1,000 users at 3.5 times the load.', spy);
  assert.deepEqual(seen, ['We served 1,000 users at 3.5 times the load']);
});

test('the early first chunk, cut at a comma, keeps the comma and gets no pause (it goes on)', async () => {
  assert.deepEqual(await phonemeClauses('In my last role at a fintech startup,', fakePhonemize), [clause('IN MY LAST ROLE AT A FINTECH STARTUP,', null)]);
  assert.deepEqual(await phonemeClauses('Honestly, in my last role,', fakePhonemize), [clause('HONESTLY,', 'clause'), clause('IN MY LAST ROLE,', null)]);
});

test('a phrase cut with no punctuation gets a falling end but no pause', async () => {
  assert.deepEqual(await phonemeClauses('No punctuation at all', fakePhonemize), [clause('NO PUNCTUATION AT ALL.', null)]);
});

test('nothing to say gives no clauses', async () => {
  assert.deepEqual(await phonemeClauses('   ', fakePhonemize), []);
  assert.deepEqual(await phonemeClauses('...', fakePhonemize), []);
  assert.deepEqual(await phonemeClauses(', , .', fakePhonemize), []);
});

test('clips are joined with silence after each pause, longer when the voice is slower', () => {
  const rate = 1000;
  const one = Float32Array.from([0.5, 0.5]);
  const pcm = joinWithPauses([{ samples: one, pause: 'clause' }, { samples: one, pause: 'sentence' }, { samples: one, pause: null }], rate, 1);
  const clauseGap = rate * PAUSE_SECONDS.clause;
  const sentenceGap = rate * PAUSE_SECONDS.sentence;
  assert.equal(pcm.length, 6 + clauseGap + sentenceGap);
  assert.deepEqual(Array.from(pcm.slice(0, 2)), [0.5, 0.5]);
  assert.ok(pcm.slice(2, 2 + clauseGap).every((x) => x === 0), 'the clause pause is silence');
  assert.deepEqual(Array.from(pcm.slice(2 + clauseGap, 4 + clauseGap)), [0.5, 0.5]);
  assert.ok(pcm.slice(4 + clauseGap, 4 + clauseGap + sentenceGap).every((x) => x === 0), 'the sentence pause is silence');
  assert.ok(PAUSE_SECONDS.sentence > PAUSE_SECONDS.clause, 'a full stop pauses longer than a comma');

  const slow = joinWithPauses([{ samples: one, pause: 'sentence' }], rate, 0.5);
  assert.equal(slow.length, 2 + sentenceGap * 2, 'at half speed the pause doubles');
  assert.equal(joinWithPauses([], rate, 1).length, 0);
});
