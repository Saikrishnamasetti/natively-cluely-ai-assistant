// The Natural voice's pure parts (piperVoice.mjs): where sherpa-onnx's prebuilt
// engine loads (both platform branches, from the minos in its binaries), the
// pinned download, how text is split for Piper's phonemes, and the pauses put
// after each comma and sentence end (2026-12-10).
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_PHRASE_WORDS, PAUSE_SECONDS, PIPER_VOICE, PIPER_VOICE_BYTES, joinWithPauses, phonemeClauses, piperSupport, respellForPiper } from '../piperVoice.mjs';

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

// 2026-12-15 mock interview: a long sentence ran about 15% faster than a short one (Piper
// speeds up over a long stretch), and eSpeak read OSPF "ahspf", LACP "lackp", ITIL "it-ill".

test('a clause over MAX_PHRASE_WORDS is voiced as phrases, cut before a joining word, with a short breath', async () => {
  const text = 'I checked the physical links and the transceiver status on every port and then I verified the trunk configurations across the core switches before the cutover.';
  assert.deepEqual(await phonemeClauses(text, fakePhonemize), [
    clause('I CHECKED THE PHYSICAL LINKS AND THE TRANSCEIVER STATUS ON EVERY PORT,', 'phrase'),
    clause('AND THEN I VERIFIED THE TRUNK CONFIGURATIONS,', 'phrase'),
    clause('ACROSS THE CORE SWITCHES BEFORE THE CUT-OVER.', 'sentence'), // respelled: eSpeak said "cute-over"
  ]);
  assert.ok(PAUSE_SECONDS.phrase < PAUSE_SECONDS.clause, 'a breath is shorter than a comma');
});

test('a clause of MAX_PHRASE_WORDS or fewer is not cut; with no joining word, the cut is near the middle and not after "the"', async () => {
  const twelve = 'one two three four five six seven eight nine ten eleven twelve.';
  assert.equal(twelve.split(' ').length, MAX_PHRASE_WORDS);
  assert.equal((await phonemeClauses(twelve, fakePhonemize)).length, 1);
  const seen = [];
  const spy = async (t) => { seen.push(t); return [t]; };
  await phonemeClauses('alpha beta gamma delta epsilon zeta the eta theta iota kappa lambda mu nu.', spy);
  assert.deepEqual(seen, ['alpha beta gamma delta epsilon zeta', 'the eta theta iota kappa lambda mu nu']);
});

test('respelling: vowel acronyms spelled letter by letter, a middle A as "Eh", plurals as "\'s"', () => {
  assert.equal(respellForPiper('Check OSPF and EIGRP.'), 'Check O-S-P-F and E-I-G-R-P.');
  assert.equal(respellForPiper('LACP, ACLs and VLAN IDs'), "L-Eh-C-P, Eh-C-L's and vee-lan I-D's");
  assert.equal(respellForPiper('AWS IAM'), 'Eh-W-S I-Eh-M');
});

test('respelling: acronyms said as words stay words, in lower case so eSpeak does not spell them', () => {
  assert.equal(respellForPiper('LAN or WAN, NAT rules, MAC address, SD-WAN'), 'lan or wan, nat rules, mac address, SD-wan');
  assert.equal(respellForPiper('SIEM and SOAR'), 'SIEM and SOAR');
  assert.equal(respellForPiper('BGP, HSRP and MPLS'), 'BGP, HSRP and MPLS', 'no vowel: eSpeak already spells them');
});

test('respelling: names, standards, numbers and slashes', () => {
  assert.equal(respellForPiper('ITIL, QoS, Cisco ISE, VeloCloud'), 'eye-till, Q-o-S, Cisco ice, Vello Cloud');
  assert.equal(respellForPiper('802.1X and 802.1Q'), 'eight-oh-two dot 1 X and eight-oh-two dot 1 Q');
  assert.equal(respellForPiper('24/7, CI/CD, IDS/IPS'), 'twenty-four seven, C-I C-D, I-D-S I-P-S');
  assert.equal(respellForPiper('20ms on 10Gbps and 100 Mbps links'), '20 milliseconds on 10 gig and 100 meg links');
  assert.equal(respellForPiper('OSPFv3 over IPv6 and IPsec'), 'O-S-P-F v3 over I-P v6 and I-P-sec');
  assert.equal(respellForPiper('ISO 27001'), 'eye-so twenty-seven oh oh 1');
  // 2026-12-16 mock: eSpeak said "cute-over".
  assert.equal(respellForPiper('Cutover night: two cutovers, devices prestaged, the demarc checked.'),
    'Cut-over night: two cut-overs, devices pre-staged, the dee-mark checked.');
});

test('respelling leaves plain prose alone, and phonemeClauses voices the respelled text', async () => {
  const plain = 'Honestly, the hard part was alignment; we fixed it: slowly.';
  assert.equal(respellForPiper(plain), plain);
  const seen = [];
  await phonemeClauses('We run OSPF.', async (t) => { seen.push(t); return [t]; });
  assert.deepEqual(seen, ['We run O-S-P-F']);
});

test('a phrase pause is silence of PAUSE_SECONDS.phrase', () => {
  const pcm = joinWithPauses([{ samples: Float32Array.from([0.5]), pause: 'phrase' }], 1000, 1);
  assert.equal(pcm.length, 1 + 1000 * PAUSE_SECONDS.phrase);
});
