// On a "What to answer" press, wait briefly for the interviewer's last words.
//
// Real interview, 2026-12-10 12:57: the new question was finalized 0.1 s after the
// press, so the answer went to the previous topic. Speech-to-text sends a partial
// line only when its text changes (LocalWhisperSTT skips identical partials) and
// main.ts stamps it on arrival, so the partial's timestamp is when words last
// arrived. Local Parakeet sends one every 500 ms at most, hence a 900 ms quiet window.
//
// Pure: the clock, the sleep and the pending line are injected.

export type SettleReason = 'idle' | 'finalized' | 'quiet' | 'timeout' | 'cancelled';

export interface SettleOptions {
  /** The interviewer line still being spoken, or null once it is final. */
  pendingInterim: () => { text: string; timestamp: number } | null;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** True once a newer press has replaced this one. */
  cancelled: () => boolean;
  maxWaitMs?: number;
  quietMs?: number;
  pollMs?: number;
}

export async function waitForInterviewerSettle(o: SettleOptions): Promise<{ waitedMs: number; reason: SettleReason }> {
  const { maxWaitMs = 1500, quietMs = 900, pollMs = 100 } = o;
  const start = o.now();
  const done = (reason: SettleReason) => ({ waitedMs: o.now() - start, reason });
  if (!o.pendingInterim()?.text.trim()) return done('idle');
  for (;;) {
    if (o.cancelled()) return done('cancelled');
    const pending = o.pendingInterim();
    if (!pending?.text.trim()) return done('finalized');
    if (o.now() - pending.timestamp >= quietMs) return done('quiet');
    if (o.now() - start >= maxWaitMs) return done('timeout');
    await o.sleep(pollMs);
  }
}
