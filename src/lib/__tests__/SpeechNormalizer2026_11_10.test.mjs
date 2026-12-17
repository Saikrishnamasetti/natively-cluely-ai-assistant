import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeForSpeech as n } from '../speechNormalizer.mjs';
import { createChunker } from '../readAloudChunker.mjs';

test('Big-O, theta and omega read as words', () => {
    assert.equal(
        n('The brute-force approach is O(n^2), but with a hash map it is O(n) time and O(1) extra space.'),
        'The brute-force approach is O of n squared, but with a hash map it is O of n time and O of one extra space.',
    );
    assert.equal(n('Sorting first gives O(n log n); a heap gets top-k in O(n log k).'), 'Sorting first gives O of n log n; a heap gets top-k in O of n log k.');
    assert.equal(n('Dijkstra runs in O((V + E) log V) with a binary heap.'), 'Dijkstra runs in O of V plus E log V with a binary heap.');
    assert.equal(n('The time is Θ(n) and the lower bound Ω(n log n).'), 'The time is theta of n and the lower bound omega of n log n.');
    assert.equal(n('Subsets take O(2^n) and permutations O(n!).'), 'Subsets take O of 2 to the n and permutations O of n factorial.');
});

test('languages, frameworks and infra names', () => {
    assert.equal(
        n('I have used C++, C#, .NET and Node.js, plus Next.js on the frontend.'),
        'I have used C plus plus, C sharp, dot net and Node J S, plus Next J S on the frontend.',
    );
    assert.equal(
        n('We moved to k8s and set up CI/CD with GitHub Actions, e.g., for every PR.'),
        'We moved to Kubernetes and set up C I C D with GitHub Actions, for example, for every PR.',
    );
    assert.equal(n('Check the config.json and main.py files.'), 'Check the config dot JSON and main dot P Y files.');
});

test('percentiles, multipliers, percentages and durations', () => {
    assert.equal(
        n('Our p99 dropped from 800ms to 120ms, a 6.5x improvement, and errors fell 95%.'),
        'Our P 99 dropped from 800 milliseconds to 120 milliseconds, a 6.5 times improvement, and errors fell 95 percent.',
    );
    assert.equal(n('Latency was ~200ms at peak.'), 'Latency was about 200 milliseconds at peak.');
});

test('money and scales', () => {
    assert.equal(
        n('It saved $2M in year one and $3.5B over the deal, about $1 per user.'),
        'It saved 2 million dollars in year one and 3.5 billion dollars over the deal, about 1 dollar per user.',
    );
    assert.equal(n('A ₹50k budget and €2 million in revenue.'), 'A 50 thousand rupees budget and 2 million euros in revenue.');
    assert.equal(n('We hit 10k QPS, then 2M users.'), 'We hit 10 thousand QPS, then 2 million users.');
    assert.equal(n('It was $5 more.'), 'It was 5 dollars more.');
});

test('URLs become "a link" and keep the sentence end', () => {
    assert.equal(n('Read the docs at https://example.com/docs/setup?x=1. Then deploy.'), 'Read the docs at a link. Then deploy.');
    assert.equal(n('See www.github.com/foo for details.'), 'See a link for details.');
});

test('emoji and arrows are dropped, arrows leave a pause', () => {
    assert.equal(n('Results 🚀 were great ✅ → we shipped it.'), 'Results were great, we shipped it.');
    assert.equal(n('Input -> parse -> store.'), 'Input, parse, store.');
});

test('abbreviations and acronyms voices misread', () => {
    assert.equal(
        n('We used AWS and GCP, exposed a REST API, and stored data in PostgreSQL vs. MongoDB.'),
        'We used A-W-S and G C P, exposed a REST A-P-I, and stored data in post-gress versus MongoDB.',
    );
    // 2026-11-25, checked with Whisper on Piper amy and Windows David/Zira (all misheard before).
    assert.equal(
        n('We kept sessions in Redis, tested with pytest, and called two APIs on Postgres.'),
        "We kept sessions in Reddiss, tested with pie test, and called two A-P-I's on post-gress.",
    );
    assert.equal(
        n('Use SQL, i.e. a relational store, for the ledger, etc. and NoSQL for events.'),
        'Use sequel, that is a relational store, for the ledger, et cetera and no sequel for events.',
    );
    assert.equal(n('Kafka, Redis, etc.'), 'Kafka, Reddiss, et cetera.');
    assert.equal(n('I use VS Code daily, React vs. Vue.'), 'I use VS Code daily, React versus Vue.');
    assert.equal(n('Spot instances & autoscaling w/o downtime.'), 'Spot instances and autoscaling without downtime.');
});

test('plain prose passes through untouched', () => {
    const s = 'I led a team of five engineers, and we shipped the redesign in two quarters.';
    assert.equal(n(s), s);
    assert.equal(n('keeps snake_case_names'), 'keeps snake_case_names');
    assert.equal(n(''), '');
});

// ── The whole path: streamed tokens → chunker (clean) → normalizer ──

const speak = (text, size = 4) => {
    const c = createChunker();
    const out = [];
    for (let i = 0; i < text.length; i += size) out.push(...c.push(text.slice(i, i + size)));
    out.push(...c.flush());
    return out.map(n).filter(Boolean);
};

test('pipeline: two amounts in one chunk both stay money', () => {
    // "Sure." takes the early first chunk, so both amounts land in the next one.
    assert.deepEqual(speak('Sure. The deal was worth $2M up front and $3M on renewal.'), [
        'Sure.',
        'The deal was worth 2 million dollars up front and 3 million dollars on renewal.',
    ]);
});

test('pipeline: O(n log n) near the early-cut mark is never split', () => {
    const out = speak('With the heap we get the whole thing down to O(n log n) overall, which is fine.');
    assert.ok(out[0].includes('O of n log n') || !out[0].includes('O of'), out[0]);
    assert.ok(out.join(' ').includes('O of n log n'), out.join(' | '));
});

test('pipeline: bold and links across the early cut are cleaned whole', () => {
    const out = speak('I would read **the official guide, then the RFC** and [the design doc](https://x.y/a) first. Done.');
    for (const s of out) assert.ok(!/[*[\]()]/.test(s) && !s.includes('https'), s);
    // The early cut lands before the bold and adds its continuing comma.
    assert.equal(out.join(' '), 'I would read, the official guide, then the RFC and the design doc first. Done.');
});

test('pipeline: a realistic technical answer reads cleanly', () => {
    const answer = [
        '## Approach\n',
        'The naive solution is **O(n^2)**: for each element we scan the rest. ',
        'Instead, I would use a hash map, e.g. a `HashMap<Integer, Integer>`, which gets us to O(n).\n',
        '```java\nMap<Integer,Integer> seen = new HashMap<>();\n```\n',
        'In production at my last job this cut p99 from 900ms to 150ms 🚀.\n',
        '[[GIST]] hash map, O(n)',
    ].join('');
    const out = speak(answer, 5);
    const all = out.join(' ');
    assert.ok(all.includes('O of n squared'), all);
    assert.ok(all.includes('for example'), all);
    assert.ok(all.includes('Code shown on screen.'), all);
    assert.ok(all.includes('P 99 from 900 milliseconds to 150 milliseconds'), all);
    assert.ok(!/[`*#🚀]|GIST|seen = new/.test(all), all);
});

test('security terms are spelled out or respelled so the voice says them right (2026-12-10)', () => {
    assert.equal(n('I led IAM with Saviynt and CyberArk EPM.'), 'I led I A-M with Savvy ent and CyberArk E P M.');
    assert.equal(n('Qualys scans, DigiCert PKI, HITRUST and ISO 27001.'), 'Kwahliss scans, Dijee cert PKI, high trust and Iso twenty-seven oh oh one.');
    assert.equal(n('We wrote SOPs; the SOP covers EDR, IDS and IPS.'), "We wrote S O P's; the S O P covers E D R, I D S and I P S.");
    assert.equal(n('I hold CISSP, CISM and CISA, and follow OWASP.'), 'I hold C I S S P, C I S M and C I S A, and follow oh wasp.');
    assert.equal(n('Azure AD joined.'), 'Azure A-D joined.');
});

test('words that only contain a security acronym are left alone', () => {
    assert.equal(n('Cisco ASAs and IAMs and Ad hoc and qa.'), 'Cisco ASAs and IAMs and Ad hoc and qa.');
});

test('802.1X is a standard, not a multiplier (2026-12-16 mock: "802.1 times")', () => {
    assert.equal(n('For an 802.1X network, check RADIUS.'), 'For an 802.1X network, check RADIUS.');
    assert.equal(n('It ran 3.5x faster, 10X cheaper.'), 'It ran 3.5 times faster, 10 times cheaper.');
});

