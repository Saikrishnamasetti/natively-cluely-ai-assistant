// Ambient declaration for src/lib/readAloudQueue.mjs. Source of truth is the
// .mjs — keep this file in sync if its exports change.

export const MAX_UTTERANCE: number;

/** The utterance heard now (or next up, at frac 0), by the index speak() was given. */
export interface SpeechPosition {
    index: number;
    /** 0..1 of the way through it. */
    frac: number;
}

/** What the queue needs from a speech engine (system voice, Natural voice). */
export interface SpeechEngine {
    speak(text: string, handlers: { onStart: () => void; onEnd: () => void }, index?: number): void;
    cancel(): void;
    /** What is audible: null when nothing is playing or scheduled, undefined when the engine cannot tell. */
    position?(): SpeechPosition | null | undefined;
}

export interface SpeechQueueOptions {
    maxChars?: number;
    normalize?: (text: string) => string;
    /** Called when an utterance starts; index 0 is the first of the answer. */
    onStart?: (info: { index: number; text: string }) => void;
    /** Called when the queue starts having something to say, and when all of it has been said or dropped. */
    onBusy?: (busy: boolean) => void;
    /** True while the voice is paused: the stall guard then waits instead of ending the utterance. */
    held?: () => boolean;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
    now?: () => number;
}

export interface SpeechQueue {
    push(sentences: string[]): void;
    /** Back (-1) or ahead (+1) one sentence from the one being heard; the raw text queued again, or null. */
    seek(delta: -1 | 1): string[] | null;
    cancel(): void;
}

export function createSpeechQueue(engine: SpeechEngine, opts?: SpeechQueueOptions): SpeechQueue;
