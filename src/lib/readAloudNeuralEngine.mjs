/**
 * Read-aloud's Natural-voice engine, for the speech queue (readAloudQueue.mjs).
 *
 * speak() asks main for the phrase's audio at once, so while one phrase plays
 * the next is already being made (the queue keeps one queued ahead), and plays
 * the results in the order asked, back to back, through Web Audio. onStart fires
 * when the phrase is scheduled to be heard (its start time plus the output
 * latency), onEnd when its buffer has played. cancel() stops every source at
 * once and drops audio that arrives afterwards.
 *
 * Raw PCM in an AudioBuffer fetches no URL, so the page's CSP is untouched.
 *
 * A phrase main could not make (the voice process died, say) goes to
 * `fallback`, which the hook points at the system voice; it is started when the
 * audio already scheduled has played, so the two never talk over each other.
 *
 * @param {{
 *   getContext: () => AudioContext,
 *   synthesize: (text: string) => Promise<{ samples?: Float32Array, sampleRate?: number, error?: string }>,
 *   fallback?: (text: string, handlers: { onStart: () => void, onEnd: () => void }, error: string) => void,
 *   cancelRemote?: () => void,
 *   held?: () => boolean,
 *   setTimer?: (fn: () => void, ms: number) => unknown,
 *   clearTimer?: (handle: unknown) => void,
 * }} deps
 */
export function createNeuralEngine(deps) {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(/** @type {any} */ (h)));
  let generation = 0;
  let chain = Promise.resolve();
  let tail = 0; // context time at which the audio scheduled so far ends
  const sources = new Set();
  const timers = new Set();

  const later = (fn, ms) => {
    const t = setTimer(() => { timers.delete(t); fn(); }, Math.max(0, ms));
    timers.add(t);
  };

  return {
    speak(text, handlers) {
      const gen = generation;
      const audio = Promise.resolve()
        .then(() => deps.synthesize(text))
        .catch((err) => ({ error: err?.message ?? String(err) }));
      chain = chain.then(() => audio).then((a) => {
        if (gen !== generation) return;
        const ctx = deps.getContext();
        // A context the page never unlocked starts suspended; one the user paused stays paused.
        if (ctx.state === 'suspended' && !deps.held?.()) ctx.resume?.().catch?.(() => {});
        if (!a || a.error || !a.samples) {
          const error = a?.error ?? 'no audio';
          if (deps.fallback) {
            later(() => { if (gen === generation) deps.fallback(text, handlers, error); }, (tail - ctx.currentTime) * 1000);
          } else handlers.onEnd();
          return;
        }
        if (a.samples.length === 0) { handlers.onEnd(); return; }
        const buffer = ctx.createBuffer(1, a.samples.length, a.sampleRate);
        buffer.copyToChannel(a.samples, 0);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        const at = Math.max(ctx.currentTime, tail);
        tail = at + buffer.duration;
        source.onended = () => {
          sources.delete(source);
          if (gen === generation) handlers.onEnd();
        };
        sources.add(source);
        source.start(at);
        later(() => { if (gen === generation) handlers.onStart(); }, (at - ctx.currentTime + (ctx.outputLatency || 0)) * 1000);
      });
    },

    cancel() {
      generation += 1;
      for (const source of sources) {
        source.onended = null;
        try { source.stop(); } catch { /* never started */ }
      }
      sources.clear();
      for (const t of timers) clearTimer(t);
      timers.clear();
      chain = Promise.resolve();
      tail = 0;
      deps.cancelRemote?.();
    },
  };
}
