// 2026-12-10 InfoSec Manager interview (Ctrl+1, GPT-6.2-Sol). Two complaints:
//  - asked for more detail, the answer was no longer: "give me a little more detail…
//    more detailed examples" got 81 words — "more detailed" matched none of the
//    detail patterns, so it took the normal 70-100 band;
//  - follow-ups repeated earlier answers word for word ("reported progress to
//    management and client stakeholders" six times, one patching example seven).
// Fixes: speakability.isElaborationRequest + an elaboration length line on heard
// questions (AnswerPlanner), and repeatGuardNotice in the V3 composer.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = (p) => pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron/', p)).href;
const { renderLengthDirectiveForPlan } = await import(dist('llm/AnswerPlanner.js'));
const { isElaborationRequest, classifyTargetSpeakability, ELABORATION_TARGET, SPOKEN_FULL_MAX_WORDS } = await import(dist('llm/speakability.js'));
const { repeatGuardNotice } = await import(dist('context-intelligence/generation/prompt-composer.js'));

const heard = (question, answerType = 'general_meeting_answer', answerStyle) => ({ answerType, answerStyle, question, source: 'what_to_answer' });

describe('asks for more detail are recognised', () => {
  for (const q of [
    'Kind of give me some. More more detailed examples.',
    'So give me a little more detail.',
    'Tell me more about roadmap.',
    'Tell me a little bit more about that.',
    'Can you elaborate on that?',
    'So give me a specific example of which particular finding.',
    'Can you go deeper on how the automation worked?',
    'Explain that in more detail.',
    'Give me some examples of how you coached them.',
  ]) test(q, () => assert.equal(isElaborationRequest(q), true));

  for (const q of [
    'How many people were there?',
    'What is a roadmap?',
    'Give me an example of a tool you used.',
    'Who did you work with in CVS?',
    'Did that have automated patching?',
  ]) test(`not: ${q}`, () => assert.equal(isElaborationRequest(q), false));
});

describe('a heard ask for more detail gets a longer answer', () => {
  test('a floor and a ceiling, both above the normal band, under the spoken telemetry ceiling', () => {
    const d = renderLengthDirectiveForPlan(heard('So give me a little more detail. More detailed examples.'));
    assert.match(d, new RegExp(`about ${ELABORATION_TARGET.min} to ${ELABORATION_TARGET.max} words`));
    assert.match(d, new RegExp(`Hard ceiling: ${ELABORATION_TARGET.ceiling} words`));
    assert.match(d, /NEW specifics/);
    assert.ok(ELABORATION_TARGET.min > 150 && ELABORATION_TARGET.ceiling <= SPOKEN_FULL_MAX_WORDS);
  });

  test('the ask can be in the interviewer\'s latest line rather than the planned question', () => {
    const d = renderLengthDirectiveForPlan(heard('What kind of coaching did you do?'), 'Kind of give me some more detailed examples.');
    assert.match(d, /MORE DETAIL/);
  });

  test('"can you elaborate" (the detailed style) gets it too on a heard question', () => {
    assert.match(renderLengthDirectiveForPlan(heard('Can you elaborate on that?', 'general_meeting_answer', 'detailed')), /MORE DETAIL/);
  });

  test('it is a fuller spoken answer, so telemetry does not count it over budget', () => {
    assert.equal(classifyTargetSpeakability('general_meeting_answer', undefined, 'Tell me more about roadmap.'), 'SPOKEN_FULL');
  });

  test('typed chat, code and system design are unchanged', () => {
    assert.doesNotMatch(renderLengthDirectiveForPlan({ ...heard('Tell me more about roadmap.'), source: 'manual_input' }), /MORE DETAIL/);
    assert.equal(renderLengthDirectiveForPlan(heard('Explain that in more detail.', 'system_design_answer')), '');
    assert.doesNotMatch(renderLengthDirectiveForPlan(heard('Explain that in more detail.', 'coding_question_answer')), /MORE DETAIL/);
  });

  test('a normal heard question keeps the normal band', () => {
    assert.match(renderLengthDirectiveForPlan(heard('How did you get the vulnerabilities identified?')), /110 to 150 words/);
  });
});

describe('earlier answers are not repeated', () => {
  const CONVO = '[INTERVIEWER]: How big was the team?\n\nQuestion heard in the meeting: How big was the team?\nAssistant: At Contoso Health, I coordinated remediation across both onsite and offshore security analysts. I assigned the work, reviewed the analysts\' findings for quality, and reported progress to management and client stakeholders.';

  test('a heard question after an earlier answer is told the interviewer heard it', () => {
    const n = repeatGuardNotice(CONVO, true);
    assert.match(n, /already heard them/);
    assert.match(n, /Do not reuse their sentences or stock phrases/);
    assert.match(n, /add to it rather than repeat it/);
  });

  test('nothing without an earlier answer, and nothing for typed turns', () => {
    assert.equal(repeatGuardNotice('[INTERVIEWER]: Tell me about yourself.', true), '');
    assert.equal(repeatGuardNotice('', true), '');
    assert.equal(repeatGuardNotice(CONVO, false), '');
  });
});
