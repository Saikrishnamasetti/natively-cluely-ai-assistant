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
