// electron/llm/__tests__/InterviewAnswerVoice2026_12_11.test.mjs
//
// 2026-12-11, from the 2026-12-03 and 2026-12-10 interviews (General mode, resume and JD
// loaded): answers at a 60-word median, no yes up front on yes/no questions, hedges read
// aloud ("I'd need to double-check the headcount"), and a written, AI-sounding voice.
// Pins the longer length, the light spoken fillers and the interview shape rules.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = (p) => path.resolve(__dirname, '../../../dist-electron/electron/', p);
const load = (p) => import(pathToFileURL(dist(p)).href);
const v2 = await load('llm/promptSystemV2.js');
const { renderLengthDirectiveForPlan } = await load('llm/AnswerPlanner.js');
const { composePrompt } = await load('context-intelligence/generation/prompt-composer.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');
const { MODE_POLICIES } = await load('context-intelligence/policies/mode-policy-registry.js');
const session = createRequire(import.meta.url)(dist('services/SessionContext.js'));

const block = (over) => session.buildSessionContextBlock({
  enabled: true, resumeText: '', resumeFileName: '', jdText: '', jdFileName: '', answersText: '', answersFileName: '', ...over,
});

describe('the core voice no longer forbids fillers', () => {
  for (const tier of ['cloud', 'local']) {
    test(`${tier} core`, () => {
      const p = v2.buildSystemPromptV2({ mode: 'general', action: 'what_to_say', tier });
      assert.doesNotMatch(p, /Do not force fillers/);
      assert.doesNotMatch(p, /3 to 5 sentences|60 to 100 words|70 to 100 words/);
      assert.match(p, /110 to 150 words/);
    });
  }
  test('the cloud core still bans canned openers', () => {
    assert.match(v2.buildSystemPromptV2({ mode: 'general', action: 'what_to_say', tier: 'cloud' }), /never use phrases such as "great question"/);
  });
});

describe('a loaded resume carries the interview rules', () => {
  const b = block({ resumeText: 'Jane, security engineer at Contoso' });
  test('answer first on a yes or no question', () => {
    assert.match(b, /gets the direct answer in the first few words \("Yes", "No", "Not directly, but…"\)/);
  });
  test('a story is told as a real story, without the STAR labels', () => {
    assert.match(b, /tell one real story from their prepared answers or background/);
    assert.match(b, /Never say the words situation, task, action or result/);
  });
  test('no hedges about their own work, with a WRONG/RIGHT pair', () => {
    assert.match(b, /never say you would need to check, confirm or double-check/);
    assert.match(b, /This overrides any general rule about saying what you would check/);
    assert.match(b, /WRONG: "I'd need to double-check the exact headcount/);
  });
  test('light spoken fillers, kept out of names, numbers and code', () => {
    // 2026-12-17: "you know" left the list with the owner's never-"you" rule.
    assert.match(b, /light touch of spoken fillers such as "I mean", "honestly"/);
    assert.doesNotMatch(b, /fillers such as "you know"|"you know\?" tag/);
    assert.match(b, /about one every two or three sentences/);
    assert.match(b, /never in code, commands or numbered steps/);
    assert.match(b, /No "um", "uh" or filler "like"/);
  });
  test('2026-12-15: no filler opener, no "Well" or "Actually" sentences, no repeats', () => {
    assert.match(b, /never open it with a filler \("So", "Well", "Actually"\), and never start a sentence with "Well" or "Actually"/);
    assert.match(b, /never the same one twice in an answer, and not the ones your last answer used/);
    assert.doesNotMatch(b, /"well"|"actually"|mostly at the start of a sentence/, 'the two fillers every mock answer opened with are out of the list');
  });
  test('2026-12-15: a new example each time, and no goodbye on a misheard line', () => {
    assert.match(b, /Use an example you have not told yet in this interview/);
    assert.match(b, /never say goodbye, thank them for their time or close the conversation yourself/);
  });
  test('2026-12-16: openings vary, "So" is not the first filler, and an outage is fixed before it is explained', () => {
    assert.match(b, /no two answers in an interview start with the same words, and "I start" or "I'd start" at most once/);
    assert.doesNotMatch(b, /start with the first thing you would actually do|fillers such as "so"/, 'the words the mock answers copied into their openings');
    assert.match(b, /restore service first \(roll the change back\), keep the people affected informed/);
    assert.match(b, /own a mistake plainly/);
  });
  test('the old brevity wording is gone', () => {
    assert.doesNotMatch(b, /short sentences that are easy to say aloud|at most two more steps/);
  });
});

test('a job description alone adds no interview voice or fillers', () => {
  const b = block({ jdText: 'Security manager' });
  assert.doesNotMatch(b, /spoken fillers|direct answer in the first few words/);
});

test('a composed live interview answer has no leftover short-answer rule', () => {
  const question = 'Have you managed a team of security analysts?';
  const decision = decide({
    requestId: 'r1', requestSequence: 1, surface: 'what-to-answer', modeId: 'general',
    scope: { userId: 'u1', sessionId: 's1' }, sessionId: 's1', transcriptQuestion: question,
  });
  const lengthLine = renderLengthDirectiveForPlan({ answerType: 'general_meeting_answer', question, source: 'what_to_answer' });
  const { system, user } = composePrompt({
    decision, policy: MODE_POLICIES.general, evidence: [], attachedSourceCount: 0, profileSourceCount: 0,
    heardQuestion: true,
    personaBase: v2.buildSystemPromptV2({ mode: 'general', action: 'what_to_say', tier: 'cloud' }),
    defaultLengthDirective: lengthLine,
  });
  const all = `${system}\n${user}`;
  assert.doesNotMatch(all, /two to four sentences|70 to 100 words|60 to 100 words/);
  assert.match(all, /about a minute/);
  assert.match(lengthLine, /roughly 45 to 75 words \(yes or no \(or the fact\) first/, 'a yes/no question gets the short answer-first band');
});

test('2026-12-16 GPT mock: steps are said in sentences, never a numbered list, and sentences stay repeatable', () => {
  const b = block({ resumeText: 'Jane, network engineer at Contoso' });
  assert.match(b, /never use a numbered or bulleted list, headings or bold, even when they ask for steps: say the steps in plain sentences/);
  assert.doesNotMatch(b, /no list unless they ask for steps/, 'the old rule let "What steps would you take?" become a numbered list');
  assert.match(b, /one idea each, rarely over 20 words, and no more than three things named in a row/);
});

