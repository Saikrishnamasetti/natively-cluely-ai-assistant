// electron/services/__tests__/SessionContext2026_10_24.test.mjs
//
// Session context (launcher "Resume & JD"): the resume/JD block added to every
// live answer's system prompt. Pure builders are exercised from the compiled
// module; the LLMHelper wiring is pinned at source level.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const require = createRequire(import.meta.url);
const mod = require(path.resolve(repoRoot, 'dist-electron/electron/services/SessionContext.js'));

const state = (over = {}) => ({
  enabled: true,
  resumeText: '',
  resumeFileName: '',
  jdText: '',
  jdFileName: '',
  answersText: '',
  answersFileName: '',
  ...over,
});

test('empty when disabled or when nothing is loaded', () => {
  assert.equal(mod.buildSessionContextBlock(state()), '');
  assert.equal(mod.buildSessionContextBlock(state({ enabled: false, resumeText: 'Jane, SWE' })), '');
});

test('resume and JD go in the grounding tags with their rules', () => {
  const block = mod.buildSessionContextBlock(state({ resumeText: 'Jane Doe — 5 yrs Go', jdText: 'Senior Go engineer' }));
  assert.match(block, /<candidate_profile source="user_resume">\nJane Doe — 5 yrs Go\n<\/candidate_profile>/);
  assert.match(block, /<target_job source="user_jd">\nSenior Go engineer\n<\/target_job>/);
  assert.match(block, /first person/);
  // 2026-12-17: a gap is filled with a believable detail, never left as "not there" (AssumeExperience2026_12_17).
  assert.match(block, /make up a realistic one that fits their role, seniority and employers/);
  assert.match(block, /Tailor answers to the role/);
});

test('JD alone has no candidate rules', () => {
  const block = mod.buildSessionContextBlock(state({ jdText: 'PM role' }));
  assert.doesNotMatch(block, /candidate_profile/);
  assert.match(block, /<target_job/);
  assert.doesNotMatch(block, /live interview and the user is the candidate/);
  assert.match(block, /speech-to-text/, 'the interviewer is still heard through STT');
});

// Interview 2026-12-03 (General mode, resume + JD loaded): textbook overviews for
// scenario questions, "If you mean…" openers, "my major would need to be confirmed
// separately", and misheard names ("Apollo Alto" for Palo Alto).
test('a resume turns on the interview voice, the leave-it-out rule and the STT rule', () => {
  const block = mod.buildSessionContextBlock(state({ resumeText: 'Jane, network engineer' }));
  assert.match(block, /live interview and the user is the candidate/);
  assert.match(block, /lead with the first thing you would actually do/);
  assert.match(block, /then the next two or three steps/);
  assert.match(block, /No textbook overview/);
  assert.match(block, /"If you mean"/);
  assert.match(block, /never say it is missing, unconfirmed or needs checking/);
  assert.match(block, /"Apollo Alto" for Palo Alto/);
  assert.match(block, /without mentioning the mishearing/);
});

test('prepared answers: own tag, said in the user\'s words, interview voice on', () => {
  const answers = 'Q: Biggest weakness?\nA: I take on too much, so I now plan the week on Monday.';
  const block = mod.buildSessionContextBlock(state({ answersText: answers }));
  assert.match(block, /<own_answers source="user_prepared">\nQ: Biggest weakness\?\nA: I take on too much/);
  assert.match(block, /keep its facts, stories and wording/);
  assert.match(block, /Never mention that it was prepared/);
  assert.match(block, /live interview and the user is the candidate/);
  assert.doesNotMatch(block, /<candidate_profile/, 'no resume tag without a resume');
});

test('all three: resume, then prepared answers, then the job', () => {
  const block = mod.buildSessionContextBlock(state({ resumeText: 'R', answersText: 'A', jdText: 'J' }));
  const at = (re) => block.search(re);
  assert.ok(at(/<candidate_profile/) < at(/<own_answers/) && at(/<own_answers/) < at(/<target_job/));
  assert.equal(block.match(/live interview and the user is the candidate/g).length, 1);
});

test('the "Use in answers" switch also turns prepared answers off', () => {
  assert.equal(mod.buildSessionContextBlock(state({ enabled: false, answersText: 'Q: x\nA: y' })), '');
});

test('text is normalized and capped per kind', () => {
  const long = 'x'.repeat(Math.max(mod.SESSION_RESUME_MAX_CHARS, mod.SESSION_JD_MAX_CHARS, mod.SESSION_ANSWERS_MAX_CHARS) + 500);
  assert.equal(mod.normalizeSessionText(long, 'resume').length, mod.SESSION_RESUME_MAX_CHARS);
  assert.equal(mod.normalizeSessionText(long, 'jd').length, mod.SESSION_JD_MAX_CHARS);
  assert.equal(mod.normalizeSessionText(long, 'answers').length, mod.SESSION_ANSWERS_MAX_CHARS);
  assert.equal(mod.normalizeSessionText('a\r\nb   \n\n\n\nc  ', 'jd'), 'a\nb\n\nc');
  assert.equal(mod.normalizeSessionText(42, 'jd'), '');
  assert.equal(mod.SESSION_ANSWERS_MAX_CHARS, 12000, 'room for about ten real stories with numbers');
});

test('not added twice when a candidate profile is already in the prompt', () => {
  const block = mod.buildSessionContextBlock(state({ resumeText: 'Jane' }));
  assert.equal(mod.withSessionContext('You are helpful.', block), `You are helpful.${block}`);
  const premium = 'Base\n<candidate_profile>premium</candidate_profile>';
  assert.equal(mod.withSessionContext(premium, block), premium);
  assert.equal(mod.withSessionContext('Base', ''), 'Base');
});

test('LLMHelper adds the block before the language suffix, read live', () => {
  const src = fs.readFileSync(path.join(repoRoot, 'electron/LLMHelper.ts'), 'utf8');
  assert.match(
    src,
    /private injectLanguageInstruction\(systemPrompt: string\): string \{[\s\S]*?return `\$\{withSessionContext\(systemPrompt, getSessionContextBlock\(\)\)\}\$\{this\.buildLanguageInstructionSuffix\(\)\}`;/,
  );
  const ctx = fs.readFileSync(path.join(repoRoot, 'electron/services/SessionContext.ts'), 'utf8');
  assert.doesNotMatch(ctx, /let cached/, 'a module-level cache goes stale across esbuild bundles');
});

test('session context IPC is not Pro-gated', () => {
  const src = fs.readFileSync(path.join(repoRoot, 'electron/ipcHandlers.ts'), 'utf8');
  const start = src.indexOf("safeHandle('session-context:get'");
  const end = src.indexOf("safeHandle('session-context:set-enabled'");
  assert.ok(start > 0 && end > start);
  assert.doesNotMatch(src.slice(start, end + 400), /isProOrTrialActive/);
});

test('prepared answers reach every layer: IPC guard, preload, types, modal, launcher pill', () => {
  const read = (p) => fs.readFileSync(path.join(repoRoot, p), 'utf8');
  assert.match(read('electron/ipcHandlers.ts'), /isSessionContextKind = \(kind: unknown\): kind is SessionContextKind => kind === 'resume' \|\| kind === 'jd' \|\| kind === 'answers'/);
  assert.equal((read('electron/preload.ts').match(/kind: 'resume' \| 'jd' \| 'answers'/g) || []).length, 3);
  const types = read('src/types/electron.d.ts');
  assert.match(types, /export type SessionContextKind = 'resume' \| 'jd' \| 'answers'/);
  assert.match(types, /answers: \{ fileName: string; chars: number; text: string \}/);
  const modal = read('src/components/SessionContextModal.tsx');
  assert.match(modal, /const KINDS: readonly Kind\[\] = \['resume', 'answers', 'jd'\]/);
  assert.match(modal, /KINDS\.map\(\(kind\)/);
  assert.match(read('src/components/Launcher.tsx'), /sessionContext\.answers\.chars > 0/);
  assert.match(read('electron/services/SettingsManager.ts'), /sessionAnswersText\?: string;\s*sessionAnswersFileName\?: string;/);
});
