import test from 'node:test';
import assert from 'node:assert/strict';
import { createChunker, cleanForSpeech, CODE_NOTICE, SOFT_CAP, EARLY_CHARS } from '../readAloudChunker.mjs';

const run = (tokens) => {
    const c = createChunker();
    const out = [];
    for (const t of tokens) out.push(...c.push(t));
    out.push(...c.flush());
    return out;
};

test('emits a sentence as soon as it is complete, across token boundaries', () => {
    const c = createChunker();
    assert.deepEqual(c.push('I led the migr'), []);
    assert.deepEqual(c.push('ation to Postgres. Then'), ['I led the migration to Postgres.']);
    assert.deepEqual(c.push(' we cut latency'), []);
    assert.deepEqual(c.flush(), ['Then we cut latency']);
});

test('splits on newlines and question/exclamation marks', () => {
    assert.deepEqual(run(['Why? Because it scales!\nNext line']), ['Why?', 'Because it scales!', 'Next line']);
});

test('decimals and versions do not split a sentence', () => {
    assert.deepEqual(run(['It ran 3.5x faster on v2.1 builds.']), ['It ran 3.5x faster on v2.1 builds.']);
});

test('strips markdown', () => {
    assert.equal(cleanForSpeech('## **Bold** point with `code` and [a link](https://x.y)'), 'Bold point with code and a link');
    assert.equal(cleanForSpeech('- first item'), 'first item');
    assert.equal(cleanForSpeech('1. numbered'), 'numbered');
    assert.equal(cleanForSpeech('keeps snake_case_names'), 'keeps snake_case_names');
});

test('skips fenced code and announces it once', () => {
    const out = run(['Here is the fix:\n``', '`python\nprint("hi")\n``', '`\nThat is it.\n```js\nx()\n```\nDone.']);
    assert.deepEqual(out, ['Here is the fix:', CODE_NOTICE, 'That is it.', 'Done.']);
});

test('unclosed fence at end of stream is dropped', () => {
    assert.deepEqual(run(['Look:\n```\nconst a = 1;']), ['Look:', CODE_NOTICE]);
});

test('drops the trailing [[GIST]] line even when the marker is split', () => {
    assert.deepEqual(run(['Use a hash map.\n[[GI', 'ST]] Hash map, O(n). More']), ['Use a hash map.']);
});

test('cuts long runs without punctuation at the soft cap on a space', () => {
    const words = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ');
    const out = run([words]);
    assert.ok(out.length >= 2);
    for (const s of out) assert.ok(s.length <= SOFT_CAP);
    // The early first chunk is cut between words and carries a comma; the rest is untouched.
    assert.match(out[0], /,$/);
    assert.equal(out.join(' ').replace(',', ''), words);
});

test('nothing after flush', () => {
    const c = createChunker();
    c.push('Hello.');
    c.flush();
    assert.deepEqual(c.push(' More.'), []);
});

// ── Early first chunk (2026-11-10): speech starts before the first sentence ends ──

/** Feeds `text` in 4-char tokens; returns what came out of the first push that produced anything. */
const firstOut = (text) => {
    const c = createChunker();
    for (let i = 0; i < text.length; i += 4) {
        const out = c.push(text.slice(i, i + 4));
        if (out.length) return out[0];
    }
    return c.flush()[0];
};

test('first chunk flushes at a comma once it has four words', () => {
    assert.equal(firstOut('In my last role, I led the migration to event-driven services.'), 'In my last role,');
});

test('a comma further than EARLY_CHARS away is not waited for: the cut between words gets a comma', () => {
    // 2026-11-25: 4 words / 32 chars (was 6 / 60). With the Natural voice in Electron at
    // 150 chars/s, first token to audio went from 637 ms to 408 ms median.
    assert.equal(
        firstOut('In my last role at a fintech startup, I led the migration to event-driven services.'),
        'In my last role at a fintech,',
    );
});

test('a short opener before a comma waits for more words', () => {
    // "Sure," and "Great question:" are too short to stand alone.
    assert.equal(firstOut('Sure, I would start by clarifying the requirements. Then'), 'Sure, I would start,');
});

test('first chunk flushes at a word boundary once EARLY_CHARS arrive with no break', () => {
    const text = 'The approach I would take here is to build an inverted index over every document we ingest';
    const out = firstOut(text);
    assert.match(out, /,$/, 'a cut between words carries a comma (continuing intonation)');
    const words = out.slice(0, -1);
    assert.ok(words.length <= EARLY_CHARS, out);
    assert.ok(text.startsWith(words));
    assert.ok(words.split(' ').length >= 3);
});

test('the early cut does not end on "the", "is", "was"…', () => {
    assert.equal(firstOut('Honestly, the hardest part was not the technology; it was the people.'), 'Honestly, the hardest part,');
    assert.equal(firstOut('The brute-force approach is O(n^2), because for every element we scan.'), 'The brute-force approach,');
});

test('a short sentence that arrives whole is not cut', () => {
    assert.deepEqual(run(['We moved the whole stack to Kubernetes.']), ['We moved the whole stack to Kubernetes.']);
});

test('only the first chunk is early; later ones wait for the sentence', () => {
    const out = run(['In my last role at a fintech startup, I led the migration, and then, after that, we scaled it.']);
    assert.deepEqual(out, ['In my last role at a fintech startup,', 'I led the migration, and then, after that, we scaled it.']);
});

test('no early cut inside parentheses, a link, bold or code', () => {
    assert.equal(
        firstOut('The brute-force approach is O(n log n, roughly) in the worst case. Then'),
        'The brute-force approach,', // before the paren, never at the comma inside it
    );
    assert.equal(
        firstOut('I would read **the official guide, then the RFC** before coding anything. Then'),
        'I would read,', // before the bold, never at the comma inside it
    );
    assert.equal(
        firstOut('See [the design doc, section two](https://x.y/a,b) for the full write-up here. Then'),
        'See the design doc, section two for the full write-up here.', // "See" alone is too short; the link stays whole
    );
});

test('a 1,000-style number is not a clause break', () => {
    assert.equal(firstOut('We served about 1,000 requests per second at peak load. Then'), 'We served about 1,000 requests,');
});

test('a dash is a clause break for the first chunk', () => {
    assert.equal(firstOut('Honestly, the hard part — it was the people, not the tech.'), 'Honestly, the hard part —');
});

test('a bullet "* " does not count as open emphasis', () => {
    assert.equal(firstOut('* First, we profiled the hot path in production, then we fixed it.'), 'First, we profiled the hot,');
});

test('code first: the code notice is the first chunk and nothing after it is early', () => {
    assert.deepEqual(run(['```js\nx()\n```\nAfter that, we shipped it to the whole team, and it held.']), [CODE_NOTICE, 'After that, we shipped it to the whole team, and it held.']);
});

test('e.g. / i.e. / vs. do not end a sentence', () => {
    // "Sure." takes the early first chunk, so the rest is split by sentence only.
    assert.deepEqual(run(['Sure. Use a cache, e.g. Redis, in front. Then i.e. warm it. SQL vs. NoSQL matters.']), [
        'Sure.',
        'Use a cache, e.g. Redis, in front.',
        'Then i.e. warm it.',
        'SQL vs. NoSQL matters.',
    ]);
});

test('money is not stripped as inline math, but math still is', () => {
    assert.equal(cleanForSpeech('It saved $2M in year one and $3M in year two.'), 'It saved $2M in year one and $3M in year two.');
    assert.equal(cleanForSpeech('The bound is $O(n)$ here.'), 'The bound is O(n) here.');
});

test('a numbered step is read without its number (2026-12-16: "One." "Two." were read out and repeated)', () => {
    const answer = "1. I'd start with an affected user and get the exact error.\n2. From that device, I'd check DNS.\n10. Then I'd retest.";
    assert.deepEqual(run([answer]), [
        "I'd start with an affected user and get the exact error.",
        "From that device, I'd check DNS.",
        "Then I'd retest.",
    ]);
    // Streamed word by word, the number is still never a piece of its own.
    for (const piece of run(answer.split(/(?<=\s)/))) assert.doesNotMatch(piece, /^\d/, piece);
    // A number ending a sentence inside a line is still a sentence end.
    assert.deepEqual(run(['We had 12. Then 13 more.']), ['We had 12.', 'Then 13 more.']);
});
