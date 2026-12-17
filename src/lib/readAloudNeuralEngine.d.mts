// Ambient declaration for src/lib/readAloudNeuralEngine.mjs. Source of truth is
// the .mjs — keep this file in sync if its exports change.
import type { SpeechEngine, SpeechPosition } from './readAloudQueue.mjs';

type Handlers = { onStart: () => void; onEnd: () => void };

export function createNeuralEngine(deps: {
  getContext: () => AudioContext;
  synthesize: (text: string) => Promise<{ samples?: Float32Array; sampleRate?: number; error?: string }>;
  /** A phrase main could not make; called once the audio already scheduled has played. */
  fallback?: (text: string, handlers: Handlers, error: string) => void;
  /** Tells main to drop requests not yet started. */
  cancelRemote?: () => void;
  /** True while the user has paused read-aloud: a suspended context is left suspended. */
  held?: () => boolean;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}): SpeechEngine & { position(): SpeechPosition | null };
