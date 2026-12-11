// Session context: the resume and job description the user loads from the
// launcher ("Resume & JD") before a session. Stored as plain text in
// SettingsManager and appended to the system prompt of every live answer by
// LLMHelper.injectLanguageInstruction, so all providers and all answer paths
// (what to answer, typed questions, follow-ups) see it.
//
// This is a free, standalone feature. The premium Profile Intelligence
// pipeline injects its own <candidate_profile>; when that is already in a
// prompt this block is not added again.
//
// The tag names match what the answer prompts already treat as grounding
// (<candidate_profile>, <target_job>), so the model uses the resume as the
// candidate's own experience instead of saying "no profile is loaded".

import type { SettingsManager as SettingsManagerType } from './SettingsManager';

// Required lazily, like LLMHelper's provider-scope read: LLMHelper is inlined
// into many esbuild bundles, some of which load without a settings store.
const settings = (): SettingsManagerType =>
  (require('./SettingsManager') as typeof import('./SettingsManager')).SettingsManager.getInstance();

/** 'answers': the user's own prepared answers to common interview questions,
 *  the free counterpart of Profile Intelligence's Pro-only Cue Cards. */
export type SessionContextKind = 'resume' | 'jd' | 'answers';

/** Caps keep the block near the 8k-char profile budget used elsewhere
 *  (IntelligenceEngine sanitizeManualContextText) so a long resume does not
 *  push the latest interviewer turn out of the model's attention. */
export const SESSION_RESUME_MAX_CHARS = 6000;
export const SESSION_JD_MAX_CHARS = 3000;
/** About ten spoken answers of 80 words. */
export const SESSION_ANSWERS_MAX_CHARS = 4000;

export interface SessionContextState {
  enabled: boolean;
  resumeText: string;
  resumeFileName: string;
  jdText: string;
  jdFileName: string;
  answersText: string;
  answersFileName: string;
}

const MAX_CHARS: Record<SessionContextKind, number> = {
  resume: SESSION_RESUME_MAX_CHARS,
  jd: SESSION_JD_MAX_CHARS,
  answers: SESSION_ANSWERS_MAX_CHARS,
};
const maxFor = (kind: SessionContextKind) => MAX_CHARS[kind];

/** SettingsManager keys for each kind's [text, fileName]. */
const KEYS = {
  resume: ['sessionResumeText', 'sessionResumeFileName'],
  jd: ['sessionJdText', 'sessionJdFileName'],
  answers: ['sessionAnswersText', 'sessionAnswersFileName'],
} as const;

// Measured in a real interview (2026-12-03, General mode, resume and JD loaded):
// scenario questions got textbook overviews, "If you mean…" openers and lines
// like "my academic major would need to be confirmed separately". The core
// prompt treats General mode as a neutral explainer, and the interview mode that
// speaks as the candidate is Pro-only, so these rules ride on the free block.
const INTERVIEW_VOICE_RULE =
  'This is a live interview and the user is the candidate: every answer is the exact words they will say, as themselves. ' +
  'For a scenario, troubleshooting or "how would you" question, start with the first thing you would actually do, in first person, then at most two more steps, ' +
  'and tie one of them to a real example from their background when one fits ("At my last job, I…"). ' +
  'No textbook overview, no definition first, and no list unless they ask for steps. ' +
  'Use contractions and short sentences that are easy to say aloud. ' +
  'Never open with a disclaimer or with "If you mean" or "Assuming you mean".';

// The same interview: the STT heard "Apollo Alto" for Palo Alto and "rude card"
// for Root Guard, and answers either hedged on the odd word or answered it.
const SPEECH_TO_TEXT_RULE =
  'The other person\'s words come from live speech-to-text, which often mishears technical names ("Apollo Alto" for Palo Alto, "rude card" for Root Guard). ' +
  'Read each question by what fits the role and the conversation, and answer the term they meant without mentioning the mishearing.';

export function normalizeSessionText(text: unknown, kind: SessionContextKind): string {
  if (typeof text !== 'string') return '';
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxFor(kind));
}

/** The prompt block for a given state; '' when off or empty. Pure. */
export function buildSessionContextBlock(state: SessionContextState): string {
  if (!state.enabled) return '';
  const resume = state.resumeText.trim();
  const jd = state.jdText.trim();
  const answers = state.answersText.trim();
  if (!resume && !jd && !answers) return '';
  const parts: string[] = [];
  if (resume) parts.push(`<candidate_profile source="user_resume">\n${resume}\n</candidate_profile>`);
  if (answers) parts.push(`<own_answers source="user_prepared">\n${answers}\n</own_answers>`);
  if (jd) parts.push(`<target_job source="user_jd">\n${jd}\n</target_job>`);
  const rules: string[] = [];
  if (resume) rules.push('The user is the candidate in <candidate_profile>: when asked about their background, answer in the first person using only facts from it, and never invent experience, employers, numbers or skills that are not there. If a detail is not there, leave it out; never say it is missing, unconfirmed or needs checking.');
  if (answers) rules.push('<own_answers> holds answers the user wrote in their own words. When the question matches one, say that answer: keep its facts, stories and wording, and only smooth it to fit the exact question. Its facts are the user\'s own background. Never mention that it was prepared.');
  if (jd) rules.push('Tailor answers to the role in <target_job>: connect the candidate\'s experience to its requirements where it fits naturally.');
  if (resume || answers) rules.push(INTERVIEW_VOICE_RULE);
  rules.push(SPEECH_TO_TEXT_RULE);
  return `\n\n${parts.join('\n')}\n${rules.join(' ')}`;
}

/** Appends `block` to a system prompt unless the prompt already carries a
 *  candidate profile (premium Profile Intelligence). Pure. */
export function withSessionContext(systemPrompt: string, block: string): string {
  if (!block) return systemPrompt;
  if (systemPrompt.includes('<candidate_profile')) return systemPrompt;
  return `${systemPrompt}${block}`;
}

export function getSessionContext(): SessionContextState {
  const sm = settings();
  return {
    enabled: sm.get('sessionContextEnabled') !== false,
    resumeText: String(sm.get('sessionResumeText') ?? ''),
    resumeFileName: String(sm.get('sessionResumeFileName') ?? ''),
    jdText: String(sm.get('sessionJdText') ?? ''),
    jdFileName: String(sm.get('sessionJdFileName') ?? ''),
    answersText: String(sm.get('sessionAnswersText') ?? ''),
    answersFileName: String(sm.get('sessionAnswersFileName') ?? ''),
  };
}

/** Read LIVE on every call, never memoised: esbuild inlines this module into
 *  several bundles, and a cache in one would go stale when another writes.
 *  SettingsManager is anchored on globalThis, so this read is one truth. */
export function getSessionContextBlock(): string {
  try {
    return buildSessionContextBlock(getSessionContext());
  } catch {
    return '';
  }
}

/** @returns false when the settings store refused the write. */
export function setSessionContextText(kind: SessionContextKind, text: unknown, fileName = ''): boolean {
  const sm = settings();
  const clean = normalizeSessionText(text, kind);
  const [textKey, nameKey] = KEYS[kind];
  return sm.set(textKey, clean) && sm.set(nameKey, clean ? fileName : '');
}

export function clearSessionContext(kind: SessionContextKind): boolean {
  return setSessionContextText(kind, '', '');
}

export function setSessionContextEnabled(enabled: boolean): boolean {
  return settings().set('sessionContextEnabled', enabled);
}

/** What the renderer shows: names, sizes and the text itself (for editing). */
export function describeSessionContext() {
  const s = getSessionContext();
  return {
    enabled: s.enabled,
    resume: { fileName: s.resumeFileName, chars: s.resumeText.length, text: s.resumeText },
    jd: { fileName: s.jdFileName, chars: s.jdText.length, text: s.jdText },
    answers: { fileName: s.answersFileName, chars: s.answersText.length, text: s.answersText },
    limits: MAX_CHARS,
  };
}
