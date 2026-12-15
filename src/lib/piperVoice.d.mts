export interface PiperVoiceFile {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
}

export const PIPER_VOICE: {
  readonly id: string;
  readonly name: string;
  readonly repo: string;
  readonly model: string;
  readonly tokens: string;
  readonly files: readonly PiperVoiceFile[];
};

export const PIPER_VOICE_BYTES: number;

export function piperSupport(
  platform: string,
  arch: string,
  osRelease: string,
): { ok: true } | { ok: false; reason: string };

export type PiperPause = 'phrase' | 'clause' | 'sentence' | null;

export const PAUSE_SECONDS: { readonly phrase: number; readonly clause: number; readonly sentence: number };

export const MAX_PHRASE_WORDS: number;

export function respellForPiper(text: string): string;

export function phonemeClauses(
  text: string,
  phonemize: (text: string, lang: string) => Promise<string[]>,
): Promise<Array<{ ipa: string; pause: PiperPause }>>;

export function joinWithPauses(
  clips: ReadonlyArray<{ samples: Float32Array; pause: PiperPause }>,
  sampleRate: number,
  speed: number,
): Float32Array;
