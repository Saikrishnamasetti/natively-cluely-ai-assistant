// Ambient declaration for src/lib/readAloudQueue.mjs. Source of truth is the
// .mjs — keep this file in sync if its exports change.

export const MAX_UTTERANCE: number;

/** What the queue needs from a speech engine (system voice, later neural). */
export interface SpeechEngine {
    speak(text: string, handlers: { onStart: () => void; onEnd: () => void }): void;
    cancel(): void;
}

export interface SpeechQueueOptions {
    maxChars?: number;
    normalize?: (text: string) => string;
    /** Called when an utterance starts; index 0 is the first of the answer. */
    onStart?: (info: { index: number; text: string }) => void;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
}

export interface SpeechQueue {
    push(sentences: string[]): void;
    cancel(): void;
}

export function createSpeechQueue(engine: SpeechEngine, opts?: SpeechQueueOptions): SpeechQueue;
