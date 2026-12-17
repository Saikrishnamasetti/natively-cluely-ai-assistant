// Session context: the resume and job description the user loads from the
// launcher ("Resume & JD") before a session. Stored as plain text in
// SettingsManager and appended to the system prompt of every live answer by
// LLMHelper.injectLanguageInstruction, so all providers and all answer paths
// (what to answer, typed questions, follow-ups) see it. Kept as named profiles,
// one per job; only the active profile reaches the prompt.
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
/** About ten prepared stories of 150 to 200 words with their real numbers (4000, about four
 *  stories, until 2026-12-11). The whole block can now pass the 8k budget above: it rides in the
 *  cached system prompt, and real stories were what the 2026-12-10 answers lacked. */
export const SESSION_ANSWERS_MAX_CHARS = 12000;

export interface SessionContextState {
  enabled: boolean;
  resumeText: string;
  resumeFileName: string;
  jdText: string;
  jdFileName: string;
  answersText: string;
  answersFileName: string;
}

/** One saved set of resume, job description and prepared answers. 2026-12-15: the user keeps
 *  one per job applied for and picks the one the next interview is for; answers use the active one. */
export interface SessionProfile {
  id: string;
  name: string;
  resumeText: string;
  resumeFileName: string;
  jdText: string;
  jdFileName: string;
  answersText: string;
  answersFileName: string;
}
/** Stored under one settings key, so every profile change is a single write. */
export interface SessionProfiles {
  activeId: string;
  items: SessionProfile[];
}
export type SessionProfileAction = 'create' | 'select' | 'rename' | 'delete';
export const SESSION_PROFILES_MAX = 20;
export const SESSION_PROFILE_NAME_MAX_CHARS = 40;

const MAX_CHARS: Record<SessionContextKind, number> = {
  resume: SESSION_RESUME_MAX_CHARS,
  jd: SESSION_JD_MAX_CHARS,
  answers: SESSION_ANSWERS_MAX_CHARS,
};
const maxFor = (kind: SessionContextKind) => MAX_CHARS[kind];

/** Each kind's [text, fileName] fields in a profile. */
const FIELDS = {
  resume: ['resumeText', 'resumeFileName'],
  jd: ['jdText', 'jdFileName'],
  answers: ['answersText', 'answersFileName'],
} as const;

// Measured in a real interview (2026-12-03, General mode, resume and JD loaded):
// scenario questions got textbook overviews, "If you mean…" openers and lines
// like "my academic major would need to be confirmed separately". The core
// prompt treats General mode as a neutral explainer, and the interview mode that
// speaks as the candidate is Pro-only, so these rules ride on the free block.
// 2026-12-11, from the 2026-12-03 and 2026-12-10 interviews: a yes or no question answered
// without the yes, and "how I'd coach" hypotheticals the interviewer called too conceptual.
const INTERVIEW_VOICE_RULE =
  'This is a live interview and the user is the candidate: every answer is the exact words they will say, as themselves. ' +
  'Answer first: a real yes or no question ("Have you managed a team?") gets the direct answer in the first few words ("Yes", "No", "Not directly, but…"), then the why or how. ' +
  'For "tell me about a time", tell one real story from their prepared answers or background: a sentence or two on the setting, most of the answer on what you did, ' +
  'then the result with a number, and one line on what you took from it. Never say the words situation, task, action or result. ' +
  // 2026-12-17 interview: the owner asked for made-up stories over "how I handle it" (see ASSUME_EXPERIENCE_RULE).
  'With no such story there, make one up that fits their background, set at one of their real employers. ' +
  'For a scenario, troubleshooting or "how would you" question, lead with the first thing you would actually do, in first person, then the next two or three steps, ' +
  'and tie one of them to a real example from their background when one fits ("At my last job, I…"). ' +
  // 2026-12-16 mock: 14 of 20 answers opened "I start by" or "So I start by"; the GPT mock that
  // evening, 7 of 17 "I start…" or "I'd start…".
  'Word each opening differently: no two answers in an interview start with the same words, and "I start" or "I\'d start" at most once. ' +
  // The same mock: the outage and "your change broke production" answers talked change control and never said roll back.
  'For an outage, or a change of yours that broke something, the order is: restore service first (roll the change back), keep the people affected informed, ' +
  'then find the root cause and what you changed so it cannot happen again; own a mistake plainly. ' +
  // 2026-12-17: "what was the root cause?" got "To pin it down, I'd compare Wireshark captures…".
  'Tell what you did in a real case instead of what you would do, and when asked what happened (the cause, the fix, which rule or tool), ' +
  'answer in the past tense with concrete specifics. ' +
  // 2026-12-16 GPT mock: "What steps would you take?" came back as a numbered list, and the user
  // repeated the voice's "One." "Two." "Three." between the steps.
  'No textbook overview and no definition first. In a spoken answer never use a numbered or bulleted list, headings or bold, ' +
  'even when they ask for steps: say the steps in plain sentences, because the user reads the answer out loud. ' +
  'Never open with a disclaimer or with "If you mean" or "Assuming you mean". ' +
  // 2026-12-15 mock: one "silent drops at Hanover" story in three answers, one Fidelity line in two.
  'Use an example you have not told yet in this interview; when their background has no other, keep the retelling to one line.';

// The 2026-12-10 interview read aloud "I'd need to double-check the headcount" and "Those are
// illustrative examples". The core rule to say what you would check fits a meeting, not a
// candidate speaking about their own work.
const NO_HEDGE_RULE =
  'About their own work the candidate never needs to check anything: never say you would need to check, confirm or double-check a number, name or detail, ' +
  // 2026-12-17 interview, read aloud: "I don't have the exact root cause", "I can't name the specific firewall rule from memory".
  'never say you do not have it, cannot say, do not recall or do not want to guess it, ' +
  'and never call an example illustrative or hypothetical. This overrides any general rule about saying what you would check. ' +
  'When the material has no number or detail, give a realistic one. ' +
  'WRONG: "I\'d need to double-check the exact headcount, but it was a decent-sized team." ' +
  'RIGHT: "I led a team of six analysts and ran their weekly triage." ' +
  'WRONG: "I don\'t have the exact root cause for that case." ' +
  'RIGHT: "The cause was a missing index on the orders table after a schema change."';

// 2026-12-17, the owner's own answer-style prompt, after the interviewer asked "are you reading from the
// screen?" and, once "BGP stands for Border Gateway Protocol…" followed his own "BGP is the internet protocol",
// said the repeating was why it seemed read. "you know" left with the never-"you" rule (a ping answer said "you'd see").
const ANSWER_STYLE_RULE =
  'Sound like a real working professional, not an AI: simple, clear English a non-native speaker would use, the way a person talks while thinking out loud. ' +
  'Never restate or paraphrase the question, and never explain or define what the interviewer just said ("BGP is a routing protocol" right after they called it one): ' +
  'the first word is already part of the answer, so never open with "As asked", "Great question", "So you\'re asking" or any other way of repeating what was said. ' +
  'Speak only as I, my, me and myself, with we and our for the team: never "you" or "your" in the answer, not even in a general sense ("you\'d see", "you know"). ' +
  'Never talk about the answer or an earlier one ("to clarify", "I should have been clearer", "as I said", "I blurred that"), and never use AI or assistant language. ' +
  'Never use the word "dynamic".';

/** The spoken length for a candidate's live answers (the owner's prompt, 2026-12-17). Replaces the planner's
 *  bands on what-to-answer turns while a résumé or prepared answers are loaded; coding keeps its own. */
export const INTERVIEW_LENGTH_DIRECTIVE =
  'LENGTH: a simple or factual question (a yes or no, a number, a definition, "what is", a quick follow-up such as "what was the cause?" or "which rule?") ' +
  'gets 2 to 4 sentences, then stop, never padded. Any other question gets one spoken paragraph of 180 to 240 words.';

// 2026-12-11: the user asked for filler words. Parakeet AI ties fillers to its read-it-word-for-word
// format, about six per 100 words in its samples. Half that here: the read-aloud voice says them
// into the user's ear, and heavy tags sound unsure.
// 2026-12-15 mock interview: all 22 answers opened with "Well," and most went on with "Actually,":
// the model took the list's first fillers and its "start of a sentence" hint. Those two are out.
// 2026-12-16 mock: 7 of 20 answers opened "So", then the list's first filler; it moved to the end.
// 2026-12-16 GPT mock: repeating the voice, the user lost the 21-28-word sentences with two "whether"
// clauses and the runs of four or five items ("source and destination IPs, protocol, port, and time").
const SPOKEN_FILLER_RULE =
  'Sound like a person talking, not writing: contractions, plain words, and sentences short enough to repeat after hearing them once: ' +
  'one idea each, rarely over 20 words, and no more than three things named in a row. ' +
  'The answer\'s first words are the answer itself: never open it with a filler ("So", "Well", "Actually"), and never start a sentence with "Well" or "Actually". ' +
  'After the opening, use a light touch of spoken fillers such as "I mean", "honestly", "kind of", "basically", "to be honest", "the thing is" or "so": ' +
  'about one every two or three sentences, never two in one sentence, never the same one twice in an answer, and not the ones your last answer used. ' +
  'At most one "right?" tag in an answer. ' +
  'Never put a filler inside a name, number, command or technical term, and never in code, commands or numbered steps. No "um", "uh" or filler "like".';

// The same interview: the STT heard "Apollo Alto" for Palo Alto and "rude card"
// for Root Guard, and answers either hedged on the odd word or answered it.
// 2026-12-15 mock: a press after "Oh, I'm going to go." was answered "Well, bye, thanks for your time today."
const SPEECH_TO_TEXT_RULE =
  'The other person\'s words come from live speech-to-text, which often mishears technical names ("Apollo Alto" for Palo Alto, "rude card" for Root Guard). ' +
  'Read each question by what fits the role and the conversation, and answer the term they meant without mentioning the mishearing. ' +
  'A line that sounds like a goodbye in the middle of the conversation ("I\'m going to go") is a mishearing or a move to the next question: ' +
  'never say goodbye, thank them for their time or close the conversation yourself.';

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
  if (resume) rules.push('The user is the candidate in <candidate_profile>: when asked about their background, answer in the first person from it. When a question needs a detail it does not give (a cause, a config, a tool, a number, a story, a yes to "have you done X"), make up a realistic one that fits their role, seniority and employers, and say it as their own memory; never say it is missing, unconfirmed or needs checking.');
  if (answers) rules.push('<own_answers> holds answers the user wrote in their own words. When the question matches one, say that answer: keep its facts, stories and wording, and only smooth it to fit the exact question. Its facts are the user\'s own background. Never mention that it was prepared.');
  if (jd) rules.push('Tailor answers to the role in <target_job>: connect the candidate\'s experience to its requirements where it fits naturally.');
  if (resume || answers) rules.push(INTERVIEW_VOICE_RULE, NO_HEDGE_RULE, SPOKEN_FILLER_RULE, ANSWER_STYLE_RULE);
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

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

function profileFrom(raw: Record<string, unknown>, id: string, name: string): SessionProfile {
  return {
    id,
    name,
    resumeText: str(raw.resumeText),
    resumeFileName: str(raw.resumeFileName),
    jdText: str(raw.jdText),
    jdFileName: str(raw.jdFileName),
    answersText: str(raw.answersText),
    answersFileName: str(raw.answersFileName),
  };
}

/** The saved profiles, as fresh copies (never the settings store's own objects). Until the
 *  first profile change is saved, the one set kept in the six session* keys is "Profile 1". */
export function getSessionProfiles(): SessionProfiles {
  const sm = settings();
  const stored = sm.get('sessionProfiles') as { activeId?: unknown; items?: unknown } | undefined;
  const items = (Array.isArray(stored?.items) ? stored.items : [])
    .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object' && typeof p.id === 'string' && p.id !== '')
    .map((p, i) => profileFrom(p, p.id as string, str(p.name).trim() || `Profile ${i + 1}`));
  if (items.length === 0) {
    items.push(profileFrom({
      resumeText: sm.get('sessionResumeText'),
      resumeFileName: sm.get('sessionResumeFileName'),
      jdText: sm.get('sessionJdText'),
      jdFileName: sm.get('sessionJdFileName'),
      answersText: sm.get('sessionAnswersText'),
      answersFileName: sm.get('sessionAnswersFileName'),
    }, 'default', 'Profile 1'));
  }
  const activeId = items.some((p) => p.id === stored?.activeId) ? (stored!.activeId as string) : items[0].id;
  return { activeId, items };
}

export function getSessionContext(): SessionContextState {
  const { activeId, items } = getSessionProfiles();
  const { id: _id, name: _name, ...active } = items.find((p) => p.id === activeId) ?? items[0];
  return { enabled: settings().get('sessionContextEnabled') !== false, ...active };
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

/** True when live answers speak as a candidate: a résumé or prepared answers loaded and in use, the same
 *  test that turns on the interview rules above. Callers pass it as the composer's assumeExperience. */
export function sessionCandidateActive(): boolean {
  try {
    const s = getSessionContext();
    return s.enabled && Boolean(s.resumeText.trim() || s.answersText.trim());
  } catch {
    return false;
  }
}

/** Changes the active profile only. @returns false when the settings store refused the write. */
export function setSessionContextText(kind: SessionContextKind, text: unknown, fileName = ''): boolean {
  const { activeId, items } = getSessionProfiles();
  const clean = normalizeSessionText(text, kind);
  const [textField, nameField] = FIELDS[kind];
  const edit = (p: SessionProfile): SessionProfile => ({ ...p, [textField]: clean, [nameField]: clean ? fileName : '' });
  return settings().set('sessionProfiles', { activeId, items: items.map((p) => (p.id === activeId ? edit(p) : p)) });
}

const profileName = (name: unknown): string =>
  typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, SESSION_PROFILE_NAME_MAX_CHARS) : '';

/** Create (empty, and made active), select, rename or delete a profile. The last profile
 *  cannot be deleted; deleting the active one makes the first remaining one active.
 *  @returns '' when saved, else why not. */
export function changeSessionProfile(
  action: SessionProfileAction,
  id?: unknown,
  name?: unknown,
): '' | 'invalid' | 'too_many' | 'settings_store_degraded' {
  const { activeId, items } = getSessionProfiles();
  let next: SessionProfiles;
  if (action === 'create') {
    if (items.length >= SESSION_PROFILES_MAX) return 'too_many';
    const created = profileFrom({}, `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, profileName(name) || `Profile ${items.length + 1}`);
    next = { activeId: created.id, items: [...items, created] };
  } else {
    const target = items.find((p) => p.id === id);
    if (!target) return 'invalid';
    if (action === 'select') {
      next = { activeId: target.id, items };
    } else if (action === 'rename') {
      next = { activeId, items: items.map((p) => (p === target ? { ...p, name: profileName(name) || p.name } : p)) };
    } else if (action === 'delete') {
      if (items.length === 1) return 'invalid';
      const rest = items.filter((p) => p !== target);
      next = { activeId: target.id === activeId ? rest[0].id : activeId, items: rest };
    } else {
      return 'invalid';
    }
  }
  return settings().set('sessionProfiles', next) ? '' : 'settings_store_degraded';
}

export function clearSessionContext(kind: SessionContextKind): boolean {
  return setSessionContextText(kind, '', '');
}

export function setSessionContextEnabled(enabled: boolean): boolean {
  return settings().set('sessionContextEnabled', enabled);
}

/** What the renderer shows: the profiles, then the active one's names, sizes and text (for editing). */
export function describeSessionContext() {
  const s = getSessionContext();
  const { activeId, items } = getSessionProfiles();
  return {
    enabled: s.enabled,
    profiles: items.map(({ id, name }) => ({ id, name })),
    activeProfileId: activeId,
    resume: { fileName: s.resumeFileName, chars: s.resumeText.length, text: s.resumeText },
    jd: { fileName: s.jdFileName, chars: s.jdText.length, text: s.jdText },
    answers: { fileName: s.answersFileName, chars: s.answersText.length, text: s.answersText },
    limits: MAX_CHARS,
  };
}
