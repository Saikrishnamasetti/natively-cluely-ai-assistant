// Ambient declaration for src/lib/readAloudEcho.mjs. Source of truth is the
// .mjs — keep this file in sync if its exports change.

export type VoiceState = 'paused' | 'playing' | 'stopped';

export interface EchoGuard {
    /** The overlay queued this text for speech. */
    noteSpoken(text: string): void;
    /** The voice paused, played again, or stopped. */
    noteVoice(state: VoiceState): void;
    /** True while something read-aloud queued can still be playing or being transcribed. */
    speaking(): boolean;
    /** A meeting-audio segment without the read-aloud in it: '' when all of it is, unchanged when none is. */
    withoutEcho(text: string): string;
}

export function createEchoGuard(opts?: { now?: () => number }): EchoGuard;
