// electron/llm/__tests__/AssumeExperience2026_12_17.test.mjs
//
// 2026-12-17 real interview (General mode, résumé, JD and prepared answers loaded): "what was the root
// cause?" got "I don't have the exact root cause for that case", "what was that rule?" got "I can't name the
// specific firewall rule from memory", later answers walked the story back, and "BGP stands for Border Gateway
// Protocol" followed the interviewer calling it a routing protocol. He asked twice whether the user was
// reading. The owner asked for made-up answers that fit their background (Interview Pilot's "Assume
// Experience") and for their own answer-style rules. Pins all three prompt layers: the persona core, the
// composer's rules and notices, and the session block.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/AssumeExperience2026_12_17.test.mjs

import { test, describe, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = (p) => path.resolve(__dirname, '../../../dist-electron/electron/', p);
const load = (p) => import(pathToFileURL(dist(p)).href);
const v2 = await load('llm/promptSystemV2.js');
const composer = await load('context-intelligence/generation/prompt-composer.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');
const { MODE_POLICIES } = await load('context-intelligence/policies/mode-policy-registry.js');
const session = createRequire(import.meta.url)(dist('services/SessionContext.js'));

const heard = (question) => decide({
  requestId: 'r1', requestSequence: 1, surface: 'what-to-answer', modeId: 'general',
  scope: { userId: 'u1', sessionId: 's1' }, sessionId: 's1', transcriptQuestion: question,
});
const compose = (question, assumeExperience, extra = {}) => composer.composePrompt({
  decision: heard(question), policy: MODE_POLICIES.general, evidence: [],
  attachedSourceCount: 0, profileSourceCount: 0, heardQuestion: true, assumeExperience, ...extra,
});
const ruleCount = (system) => (system.match(/# Rules\n([\s\S]*?)\n\n#/)?.[1].match(/^- /gm) ?? []).length;
const OWN_HISTORY_GUARDS = /Never fabricate personal experience|Never state that a technology was used|use ONLY the technologies|Never treat job-description requirements|Never state a specific figure or fact|Never state a REASON|When a question turns on something only the user knows|Speaking as the user, never state a fact|Personal claims require RESUME/;

describe('composer: the root-cause question from the interview', () => {
  const q = 'So what was the root cause?';
  const off = compose(q, false);
  const on = compose(q, true);

  test('off: the own-history rules and the invent-nothing notice are still there', () => {
    assert.match(off.system, OWN_HISTORY_GUARDS);
    assert.doesNotMatch(off.system, /make up realistic specifics/);
    assert.doesNotMatch(off.user, /Nothing retrieved covers this part of the user's background/);
  });

  test('on: the rule to make it up replaces all eight own-history rules', () => {
    assert.ok(on.system.includes(composer.ASSUME_EXPERIENCE_RULE));
    assert.doesNotMatch(on.system, OWN_HISTORY_GUARDS);
    assert.equal(ruleCount(on.system), ruleCount(off.system) - 8 + 1, 'every OWN_HISTORY_RULE_STARTS entry still matches its rule');
    assert.match(on.system, /never contradict, correct, walk back or apologise for it/);
    assert.match(on.system, /never given made-up values/, 'what the interviewer shows is named, not invented');
  });

  test('on: the gap is filled, never narrated', () => {
    assert.ok(on.user.includes(composer.ASSUME_EXPERIENCE_GAP_NOTICE));
    assert.doesNotMatch(on.user, /Invent nothing about the user|do NOT state one|is fabrication|tell no story/);
  });

  test('"only answer from references" stays strict', () => {
    const d = { ...heard(q), generalKnowledgeAllowed: false, groundingPolicy: 'STRICT_SOURCE_ONLY' };
    const strict = composer.composePrompt({ decision: d, policy: MODE_POLICIES.general, evidence: [],
      attachedSourceCount: 0, profileSourceCount: 0, heardQuestion: true, assumeExperience: true });
    assert.doesNotMatch(strict.system, /make up realistic specifics/);
    assert.match(strict.system, /Never fabricate personal experience/);
  });
});

test('composer: earlier answers become the user\'s history only under assumeExperience', () => {
  const convo = 'Question heard in the meeting: What was the root cause?\nAssistant: The cause was a stale static route.';
  const extra = { conversationSummary: convo, conversationHasContent: true };
  assert.match(compose('What did you change?', true, extra).user, /Assistant lines are earlier answers the user said aloud: their facts are now part of the user's history/);
  assert.match(compose('What did you change?', false, extra).user,
    /Assistant lines are prior generated output — for resolving references only, never a source of facts\. They are, however, the record of what YOU said: asked what you said/);
});

describe('persona core gives way, and is unchanged when off', () => {
  for (const tier of ['cloud', 'local']) {
    test(tier, () => {
      const base = { mode: 'general', action: 'what_to_say', tier };
      const off = v2.buildSystemPromptV2(base);
      const on = v2.buildSystemPromptV2({ ...base, assumeExperience: true });
      assert.equal(v2.buildSystemPromptV2({ ...base, assumeExperience: false }), off);
      assert.match(off, /never manufacture a scene|claiming no event/);
      assert.doesNotMatch(on, /never manufacture a scene|claiming no event|Never invent personal history|never assumed|never a guess|only grounded user facts|leave out the specific you do not have/);
      assert.match(on, /fill it in with believable detail/);
      assert.match(on, /a believable (?:detail|fit)/, 'the final check agrees with the core');
      // The owner's length rule replaces the 110-150 word bands, so the prompt carries one length rule.
      assert.match(off, /110 to 150 words/);
      assert.doesNotMatch(on, /110 to 150 words|45 to 75 words|170 to 230 words|A small hedge is fine when it is honest/);
      assert.match(on, /180 to 240 words/);
      assert.match(on, /2 to 4 sentences, then stop/);
    });
  }
});

describe('session block', () => {
  const block = (over) => session.buildSessionContextBlock({
    enabled: true, resumeText: '', resumeFileName: '', jdText: '', jdFileName: '', answersText: '', answersFileName: '', ...over,
  });
  const b = block({ resumeText: 'Sam, senior network engineer at Contoso' });

  test('a missing detail is made up to fit, never left out or called missing', () => {
    assert.match(b, /make up a realistic one that fits their role, seniority and employers/);
    assert.doesNotMatch(b, /using only facts from it|never invent experience|leave it out|without claiming an event|say what you did without one/);
    assert.match(b, /make one up that fits their background, set at one of their real employers/);
    assert.match(b, /never say you do not have it, cannot say, do not recall or do not want to guess it/);
    assert.match(b, /answer in the past tense with concrete specifics/);
  });

  test("the owner's style rules", () => {
    assert.match(b, /Never restate or paraphrase the question, and never explain or define what the interviewer just said/);
    assert.match(b, /never open with "As asked", "Great question", "So you're asking"/);
    assert.match(b, /never "you" or "your" in the answer/);
    assert.match(b, /never use AI or assistant language/);
    assert.match(b, /Never use the word "dynamic"/);
  });

  test('a job description alone gets none of it', () => {
    assert.doesNotMatch(block({ jdText: 'NOC engineer' }), /make up|Never use the word "dynamic"/);
  });

  test('length: 2 to 4 sentences for a simple question, 180 to 240 words otherwise', () => {
    assert.match(session.INTERVIEW_LENGTH_DIRECTIVE, /gets 2 to 4 sentences, then stop/);
    assert.match(session.INTERVIEW_LENGTH_DIRECTIVE, /one spoken paragraph of 180 to 240 words/);
  });
});

describe('sessionCandidateActive', () => {
  const SLOT = '__nativelySettingsManagerV1__';
  const original = globalThis[SLOT];
  let store;
  beforeEach(() => {
    store = {};
    globalThis[SLOT] = { get: (key) => store[key], set: (key, value) => { store[key] = value; return true; } };
  });
  after(() => { globalThis[SLOT] = original; });

  test('on with a résumé or prepared answers, off with only a job description or when switched off', () => {
    assert.equal(session.sessionCandidateActive(), false);
    store.sessionJdText = 'NOC engineer';
    assert.equal(session.sessionCandidateActive(), false);
    store.sessionAnswersText = 'Q: Why us?\nA: The NOC is growing.';
    assert.equal(session.sessionCandidateActive(), true);
    store.sessionContextEnabled = false;
    assert.equal(session.sessionCandidateActive(), false);
  });
});

test('wiring: each answer path passes the switch on, and the hotkey path and the typed box take the length rule', async () => {
  const fs = await import('node:fs');
  const src = (p) => fs.readFileSync(path.resolve(__dirname, '../..', p), 'utf8');
  const engine = src('IntelligenceEngine.ts');
  assert.match(engine, /surface: 'what-to-answer',\n\s*assumeExperience: _assumeExperience,/);
  assert.match(engine, /if \(_assumeExperience && !isCodingAnswerType\(answerPlan\.answerType\)\) \{\n\s*return \(require\('\.\/services\/SessionContext'\)[^\n]*\.INTERVIEW_LENGTH_DIRECTIVE;/);
  assert.match(engine, /activeMode: snapshotModeInfo \?\? undefined,\n\s*assumeExperience: _assumeExperience,/);
  assert.match(engine, /pathTag: 'engine',\n[^\n]*\n\s*assumeExperience: \(\(\) => \{/);
  const ipc = src('ipcHandlers.ts');
  assert.match(ipc, /const v3AssumeExperience = answerSurface === 'live' && /);
  assert.equal(ipc.match(/assumeExperience: v3AssumeExperience,/g)?.length, 2, 'composer and persona');
  assert.match(ipc, /if \(v3AssumeExperience && !isCodingAnswerType\(lengthPlan\.answerType\)\) \{\n\s*return \(require\('\.\/services\/SessionContext'\)[^\n]*\.INTERVIEW_LENGTH_DIRECTIVE;/, 'the typed box takes the length rule too');
  assert.match(src('context-intelligence/orchestration/engine-bridge.ts'), /assumeExperience: input\.assumeExperience === true,/);
});
