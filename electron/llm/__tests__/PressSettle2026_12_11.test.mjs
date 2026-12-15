// electron/llm/__tests__/PressSettle2026_12_11.test.mjs
//
// A "What to answer" press while the interviewer is still talking waits for their last
// words (2026-12-10 interview: the new question was finalized 0.1 s after the press and
// the previous topic got answered). Fake clock: sleep advances time.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const { waitForInterviewerSettle } = await import(pathToFileURL(path.join(repoRoot, 'dist-electron/electron/llm/pressSettle.js')).href);

/** `line(t)` is the pending interviewer partial at time t, or null once final. */
const run = (line, cancelledAt = Infinity) => {
  let t = 0;
  return waitForInterviewerSettle({
    pendingInterim: () => line(t),
    now: () => t,
    sleep: async (ms) => { t += ms; },
    cancelled: () => t >= cancelledAt,
  });
};

test('no partial line: answers at once', async () => {
  assert.deepEqual(await run(() => null), { waitedMs: 0, reason: 'idle' });
});

test('a partial whose words stopped a while ago: answers at once', async () => {
  assert.deepEqual(await run(() => ({ text: 'how many analysts', timestamp: -1200 })), { waitedMs: 0, reason: 'quiet' });
});

test('the line is finalized while waiting', async () => {
  assert.deepEqual(await run((t) => (t < 300 ? { text: 'and how did you', timestamp: 0 } : null)), { waitedMs: 300, reason: 'finalized' });
});

test('words stop arriving: waits out the quiet window after the last ones', async () => {
  // New words at 0, 200 and 400 ms, then silence: quiet at 400 + 900.
  const line = (t) => ({ text: `words ${Math.min(t, 400)}`, timestamp: Math.min(Math.floor(t / 200) * 200, 400) });
  assert.deepEqual(await run(line), { waitedMs: 1300, reason: 'quiet' });
});

test('the interviewer keeps talking: never waits past 1.5 s', async () => {
  assert.deepEqual(await run((t) => ({ text: `still talking ${t}`, timestamp: t })), { waitedMs: 1500, reason: 'timeout' });
});

test('a newer press stops the wait', async () => {
  assert.deepEqual(await run((t) => ({ text: 'so tell me', timestamp: t }), 200), { waitedMs: 200, reason: 'cancelled' });
});

test('wired into the manual press only, before the transcript is read', () => {
  const src = fs.readFileSync(path.join(repoRoot, 'electron/IntelligenceEngine.ts'), 'utf8');
  const wait = src.indexOf('await waitForInterviewerSettle(');
  assert.ok(wait > 0);
  assert.match(src.slice(wait - 400, wait), /if \(!isSpeculative && forceFresh && !question\?\.trim\(\)\)/);
  assert.ok(src.indexOf('const contextItems = this.session.getContext(180);', wait) > wait, 'the wait comes before the context read');
});

// 2026-12-15 mock interview: two presses came 0.2-0.4 s before the question's final with no
// partial line yet. The capture's speech marks now say words are still on their way.
const { SessionTracker } = await import(pathToFileURL(path.join(repoRoot, 'dist-electron/electron/SessionTracker.js')).href);

/** No partial line; `flying(t)` says whether the interviewer's words are still in flight. */
const runInFlight = (flying) => {
  let t = 0;
  return waitForInterviewerSettle({
    pendingInterim: () => null,
    wordsInFlight: () => flying(t),
    now: () => t,
    sleep: async (ms) => { t += ms; },
    cancelled: () => false,
  });
};

test('no partial yet but words in flight: waits for their line', async () => {
  assert.deepEqual(await runInFlight((t) => t < 400), { waitedMs: 400, reason: 'finalized' });
});

test('words in flight that never land: never waits past 1.5 s', async () => {
  assert.deepEqual(await runInFlight(() => true), { waitedMs: 1500, reason: 'timeout' });
});

test('a quiet partial still answers at once while words are in flight', async () => {
  let t = 0;
  const r = await waitForInterviewerSettle({
    pendingInterim: () => ({ text: 'how many analysts', timestamp: -1200 }),
    wordsInFlight: () => true,
    now: () => t,
    sleep: async (ms) => { t += ms; },
    cancelled: () => false,
  });
  assert.deepEqual(r, { waitedMs: 0, reason: 'quiet' });
});

const finalLine = (session, text) =>
  session.handleTranscript({ speaker: 'interviewer', text, timestamp: Date.now(), final: true, confidence: 1 });

test('session: in flight from the start mark until a line comes after the end mark', () => {
  const s = new SessionTracker();
  const t0 = Date.now();
  assert.equal(s.interviewerWordsInFlight(t0), false, 'nothing heard yet');
  s.noteInterviewerSpeech(true, t0 - 3000);
  assert.equal(s.interviewerWordsInFlight(t0), true, 'talking');
  s.noteInterviewerSpeech(false, t0 - 100);
  assert.equal(s.interviewerWordsInFlight(t0), true, 'stopped, line not in yet');
  finalLine(s, 'What would you do if OSPF neighbors were not forming?');
  assert.equal(s.interviewerWordsInFlight(Date.now()), false, 'the line came in');
});

test('session: a line that beat the end mark counts; an old end gives up after 2.5 s', () => {
  const s = new SessionTracker();
  const t0 = Date.now();
  s.noteInterviewerSpeech(true, t0 - 2000);
  finalLine(s, 'Tell me about yourself.');
  s.noteInterviewerSpeech(false, Date.now() + 300); // the mark lands 300 ms after the line
  assert.equal(s.interviewerWordsInFlight(Date.now() + 400), false);

  const old = new SessionTracker();
  old.noteInterviewerSpeech(true, t0 - 6000);
  old.noteInterviewerSpeech(false, t0 - 3000);
  assert.equal(old.interviewerWordsInFlight(t0), false);
});

test('session: an end with no start taken (read-aloud echo) is ignored, and reset clears', () => {
  const s = new SessionTracker();
  const t0 = Date.now();
  s.noteInterviewerSpeech(false, t0);
  assert.equal(s.interviewerWordsInFlight(t0 + 100), false);
  s.noteInterviewerSpeech(true, t0);
  s.reset();
  assert.equal(s.interviewerWordsInFlight(t0 + 100), false);
});

test('wired: main forwards interviewer marks, gated on read-aloud heard; the press reads them', () => {
  const main = fs.readFileSync(path.join(repoRoot, 'electron/main.ts'), 'utf8');
  assert.match(main, /if \(!edge\.speaking \|\| !ownVoiceHeard\) this\.intelligenceManager\?\.noteInterviewerSpeech\(edge\.speaking, edge\.atMs\)/);
  assert.match(main, /this\.readAloudEchoSeenAt = Date\.now\(\);\n\s+if \(!heard\) return;/);
  const engine = fs.readFileSync(path.join(repoRoot, 'electron/IntelligenceEngine.ts'), 'utf8');
  assert.match(engine, /wordsInFlight: \(\) => this\.session\.interviewerWordsInFlight\(\)/);
});
