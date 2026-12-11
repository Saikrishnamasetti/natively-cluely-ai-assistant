/**
 * Read-aloud latency: one timing record per spoken answer, and a dev-only bench.
 *
 * Marks (wall clock, so a line can be matched with main's MEASURE_LATENCY trace):
 *   feedAt  first token of the answer reached the renderer (feed())
 *   chunkAt the chunker emitted the first speakable text
 *   startAt the engine reported it started speaking (utterance.onstart). That is
 *           when the engine starts, not proof that sound is audible yet.
 */
export interface ReadAloudTiming {
  engine: string;
  feedAt: number;
  /** Characters fed until the first chunk came out. */
  chunkChars: number;
  chunkAt?: number;
  startAt?: number;
}

export function formatTiming(t: ReadAloudTiming): string {
  const c = (t.chunkAt ?? t.feedAt) - t.feedAt;
  const d = t.startAt != null && t.chunkAt != null ? t.startAt - t.chunkAt : NaN;
  const rate = c > 0 ? Math.round((t.chunkChars * 1000) / c) : null;
  return `[read-aloud] engine=${t.engine} feed→chunk ${c}ms (${t.chunkChars} chars${rate ? ` @ ${rate} c/s` : ''})`
    + ` chunk→start ${Number.isNaN(d) ? '?' : d}ms total ${Number.isNaN(d) ? '?' : c + d}ms @${t.feedAt}`;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Canned answers shaped like real ones: they open the way interview answers do. */
const SAMPLES = [
  'In my last role at a fintech startup, I led the migration of our payments service from a monolith to event-driven microservices. We cut p99 latency by 40%.',
  'The brute-force approach is O(n^2), because for every element we scan the rest of the array. With a hash map we get it down to O(n) time and O(n) space.',
  'Sure. I would start by clarifying the requirements: how many users, what read-to-write ratio, and whether we need strong consistency.',
  'Honestly, the hardest part was not the technology; it was getting three teams to agree on one schema for the events.',
];

/**
 * The manual listening checklist: answers shaped like real LLM output
 * (markdown, code fences, the [[GIST]] line), streamed with listen(n).
 */
export const LISTENING_SAMPLES = [
  // 1. STAR behavioral
  '**Situation:** At my last company, our checkout service went down twice in one quarter during peak sales. **Task:** I was asked to lead the reliability effort. **Action:** I set up SLOs, added circuit breakers between checkout and the payment provider, and ran weekly game days. **Result:** We went from two outages to zero over the next three quarters, and p99 latency dropped from 1.2s to 340ms.\n[[GIST]] SLOs, circuit breakers, zero outages',
  // 2. Big-O explanation
  'The brute-force approach is O(n^2): for every element, we scan the rest of the array. If we sort first, we get O(n log n), and then a two-pointer pass is O(n). With a hash map we can do it in one pass, O(n) time and O(n) space, which is the trade-off I would pick here.',
  // 3. URLs and numbers
  'We migrated 3.5TB of data to AWS in about 6 weeks, e.g. using DMS for the initial copy. The final cutover took ~45 minutes and cost roughly $12k, about 30% under budget. The runbook is at https://wiki.example.com/runbooks/migration-v2, and the dashboards are on www.grafana.example.com/d/abc.',
  // 4. Code block (code is not read; announced once)
  "Here's how I'd write it:\n```python\ndef two_sum(nums, target):\n    seen = {}\n    for i, n in enumerate(nums):\n        if target - n in seen:\n            return [seen[target - n], i]\n        seen[n] = i\n```\nWe walk the list once and store each value's index, so the lookup is O(1).",
  // 5. Long answer (merged utterances, no stalls)
  'I would design the URL shortener in three layers. First, the write path: a client posts a long URL, the API service generates a short key, either from a counter encoded in base62 or from a hash with collision checks, and stores the mapping in a key-value store like DynamoDB. Second, the read path, which is the hot one: a redirect request hits a CDN or edge cache first, then a Redis cache, and only then the database, so the vast majority of reads never touch storage. Third, analytics: every redirect emits an event to Kafka, and a stream processor aggregates click counts per key, so the redirect itself stays fast. For scale, at 100M new URLs a month and a 100 to 1 read-to-write ratio, that is about 40k reads per second at peak, which a handful of cache nodes handles comfortably.',
  // 6. Acronyms and tech names
  'I have worked mostly with C++, C#, and Node.js, deploying to k8s on GCP with a CI/CD pipeline in GitHub Actions. For storage we used PostgreSQL for transactions and a NoSQL store for events, behind a REST API and a GraphQL gateway.',
  // 7. List-heavy markdown
  '## Key trade-offs\n- **Consistency vs. availability:** I would pick availability for the feed, and strong consistency for payments.\n- **Cost:** spot instances cut compute by ~60%.\n- **Latency:** caching gets reads under 50ms.\n1. Start with a monolith.\n2. Split out services when a team owns them.',
  // 8. Arrows, emoji and a short opener
  'Sure. The flow is client → API gateway → auth service → order service 🚀, and each hop adds about 5ms. Honestly, the hardest part was not the tech — it was aligning three teams on one event schema ✅.',
];

export interface ListenDeps {
  feed: (id: string, token: string) => void;
  finish: (id: string) => void;
  forceEnabled: () => () => void;
}

/** Streams LISTENING_SAMPLES[n - 1] like an LLM would (4-char tokens at `charsPerSec`). Dev only. */
export async function listenToSample(deps: ListenDeps, n: number, charsPerSec = 150) {
  const text = LISTENING_SAMPLES[n - 1];
  if (!text) throw new Error(`pick 1-${LISTENING_SAMPLES.length}`);
  const restore = deps.forceEnabled();
  const id = `listen-${Date.now()}`;
  try {
    for (let at = 0; at < text.length; at += 4) {
      deps.feed(id, text.slice(at, at + 4));
      await sleep((4 * 1000) / charsPerSec);
    }
    deps.finish(id);
  } finally {
    restore();
  }
}

export interface BenchDeps {
  feed: (id: string, token: string) => void;
  finish: (id: string) => void;
  cancel: () => void;
  /** Resolves with the timing of the next answer that starts speaking. */
  nextTiming: (timeoutMs: number) => Promise<ReadAloudTiming | null>;
  /** Forces read-aloud on for the bench; returns a restore function. */
  forceEnabled: () => () => void;
}

function pct(xs: number[], p: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
}

/**
 * Streams the samples through the real feed() path at `charsPerSec` (about
 * 4-char tokens, as LLMs send) and reports C (feed→chunk), D (chunk→start) and
 * C+D. Dev only; it speaks out loud.
 */
export async function runReadAloudBench(
  deps: BenchDeps,
  { runs = 8, charsPerSec = 150 }: { runs?: number; charsPerSec?: number } = {},
) {
  const restore = deps.forceEnabled();
  const rows: { c: number; d: number; total: number }[] = [];
  try {
    for (let i = 0; i < runs; i++) {
      const text = SAMPLES[i % SAMPLES.length];
      const id = `bench-${Date.now()}-${i}`;
      const timing = deps.nextTiming(5000);
      for (let at = 0; at < text.length; at += 4) {
        deps.feed(id, text.slice(at, at + 4));
        await sleep((4 * 1000) / charsPerSec);
        if (at > 120) break; // the first audio is what is measured
      }
      deps.finish(id);
      const t = await timing;
      deps.cancel();
      if (t?.chunkAt != null && t.startAt != null) {
        const c = t.chunkAt - t.feedAt;
        const d = t.startAt - t.chunkAt;
        rows.push({ c, d, total: c + d });
      }
      await sleep(400);
    }
  } finally {
    deps.cancel();
    restore();
  }
  const col = (k: 'c' | 'd' | 'total') => rows.map((r) => r[k]);
  const summary = {
    charsPerSec,
    runs: rows.length,
    feedToChunk: { median: pct(col('c'), 50), p95: pct(col('c'), 95) },
    chunkToStart: { median: pct(col('d'), 50), p95: pct(col('d'), 95) },
    total: { median: pct(col('total'), 50), p95: pct(col('total'), 95) },
    rows,
  };
  console.log('[read-aloud bench]', JSON.stringify(summary));
  return summary;
}
