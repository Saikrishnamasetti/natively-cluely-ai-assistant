// Ambient declaration for src/lib/readAloudVoices.mjs. Source of truth is the
// .mjs — keep this file in sync if its exports change.

export interface VoiceLike {
    name: string;
    lang: string;
    voiceURI: string;
    localService: boolean;
    default: boolean;
}

export function isOnlineVoice(v: VoiceLike): boolean;
export function scoreVoice(v: VoiceLike, lang?: string): number;
export function rankVoices<V extends VoiceLike>(voices: readonly V[], lang?: string): V[];
export function pickVoice<V extends VoiceLike>(voices: readonly V[], lang?: string, savedURI?: string | null): V | null;
export function speechLangFor(uiLang: string): string;
