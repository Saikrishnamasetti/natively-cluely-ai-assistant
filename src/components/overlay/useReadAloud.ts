import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createChunker, type ReadAloudChunker } from '../../lib/readAloudChunker.mjs';
import { createSpeechQueue, type SpeechEngine, type SpeechQueue } from '../../lib/readAloudQueue.mjs';
import { createNeuralEngine } from '../../lib/readAloudNeuralEngine.mjs';
import { normalizeForSpeech } from '../../lib/speechNormalizer.mjs';
import { pickVoice, rankVoices, speechLangFor } from '../../lib/readAloudVoices.mjs';
import { useLanguage } from '../../i18n';
import type { TtsStatus } from '../../types/tts';
import { formatTiming, listenToSample, runReadAloudBench, type ReadAloudTiming } from './readAloudBench';

/**
 * Read-aloud for AI answers, all on this computer. The overlay feeds streamed
 * tokens with feed(); the chunker turns them into speakable text (its first
 * chunk early, so speech starts within the first clause), and the speech
 * queue hands that to the voice as merged utterances, so intonation does not
 * reset at every sentence. A token for a different stream cuts off the
 * previous answer.
 *
 * Two engines:
 * - "natural" (the default once downloaded): Piper "Amy", made in a utilityProcess
 *   by main (electron/audio/tts) and played through Web Audio. Its process and
 *   the AudioContext are started when read-aloud is on, so the first answer
 *   does not pay for loading the model.
 * - "system": the OS voices behind the Web Speech API. Used when chosen, and
 *   for any answer that starts while the Natural voice is not loaded, so speech
 *   never waits for it. The engine is picked once per answer, so one answer is
 *   not read in two voices — unless the Natural voice fails mid-answer, when the
 *   rest of that answer falls back to the system voice.
 *
 * System voice: the saved choice, else the best local voice for the UI language
 * (readAloudVoices.mjs). A cloud ("online") voice is used only when the user
 * picked it. Engine, voice and speed are per-window conveniences in
 * localStorage next to the toggle (natively_readAloudEngine/Voice/Rate).
 *
 * The toggle is saved in localStorage (natively_readAloud) and off by default.
 * Turning it off, ending the meeting, or unmounting stops speech at once.
 */
export type ReadAloudEngine = 'natural' | 'system';

export interface ReadAloud {
  supported: boolean;
  enabled: boolean;
  setEnabled: (on: boolean) => void;
  /** One streamed token of the answer identified by streamId. */
  feed: (streamId: string | number | null | undefined, token: string) => void;
  /** The stream ended: speak whatever is left of it. */
  finish: (streamId?: string | number | null) => void;
  /** Stop speaking and forget the current stream. */
  cancel: () => void;
  /**
   * Pause the voice where it is, or resume it (Ctrl+`). A paused answer keeps
   * streaming into the queue; the next answer (Cmd/Ctrl+1) drops it and is read
   * from the start, so the user can pause when the interviewer cuts in and ask
   * for an answer to the new question.
   */
  togglePause: () => void;
  /**
   * Back to the sentence being heard, or the one before it if this one has
   * only just begun (Left arrow), or on to the next sentence (Right arrow). The
   * voice plays on from there, paused or not. Main holds those keys only while
   * an answer is being read (onBusy below).
   */
  back: () => void;
  next: () => void;
  /** Every voice the OS offers, best first; online ones last. */
  voices: SpeechSynthesisVoice[];
  /** The voice answers are spoken with, or null for the OS default. */
  voice: SpeechSynthesisVoice | null;
  setVoice: (voiceURI: string) => void;
  rate: number;
  setRate: (rate: number) => void;
  /** Speak a short sample with the current voice and speed. */
  preview: () => void;
  /** The chosen engine; "natural" speaks with the system voice until Amy is downloaded and loaded. */
  engine: ReadAloudEngine;
  setEngine: (engine: ReadAloudEngine) => void;
  /** The Natural voice as main reports it; null before it is known or outside Electron. */
  natural: TtsStatus | null;
  /** 0..1 while the Natural voice downloads, else null. */
  naturalProgress: number | null;
  downloadNatural: () => void;
  chooseNaturalFolder: () => void;
  /** Load the Natural voice again after it failed. */
  retryNatural: () => void;
}

const STORAGE_KEY = 'natively_readAloud';
const VOICE_KEY = 'natively_readAloudVoice';
const RATE_KEY = 'natively_readAloudRate';
const ENGINE_KEY = 'natively_readAloudEngine';
export const READ_ALOUD_RATE_MIN = 0.8;
export const READ_ALOUD_RATE_MAX = 1.3;
const PREVIEW_TEXT = 'In my last role, I led the migration to Postgres, and we cut p99 latency by 40%.';

const synth = (): SpeechSynthesis | null =>
  typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null;

const clampRate = (r: number) =>
  Number.isFinite(r) ? Math.min(READ_ALOUD_RATE_MAX, Math.max(READ_ALOUD_RATE_MIN, r)) : 1;

const readStored = (key: string): string | null => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const store = (key: string, value: string) => {
  try { localStorage.setItem(key, value); } catch { /* not saved */ }
};

export function useReadAloud(): ReadAloud {
  const supported = synth() !== null;
  const lang = speechLangFor(useLanguage().lang);
  const [enabled, setEnabledState] = useState<boolean>(() => readStored(STORAGE_KEY) === 'true');
  const [rawVoices, setRawVoices] = useState<SpeechSynthesisVoice[]>(() => synth()?.getVoices() ?? []);
  const [savedVoiceURI, setSavedVoiceURI] = useState<string | null>(() => readStored(VOICE_KEY));
  const [rate, setRateState] = useState<number>(() => clampRate(Number(readStored(RATE_KEY) ?? 1)));
  const [engine, setEngineState] = useState<ReadAloudEngine>(() => (readStored(ENGINE_KEY) === 'system' ? 'system' : 'natural'));
  const [natural, setNatural] = useState<TtsStatus | null>(null);
  const [naturalProgress, setNaturalProgress] = useState<number | null>(null);

  const voices = useMemo(() => rankVoices(rawVoices, lang), [rawVoices, lang]);
  const voice = useMemo(() => pickVoice(rawVoices, lang, savedVoiceURI), [rawVoices, lang, savedVoiceURI]);

  const enabledRef = useRef(enabled);
  const streamRef = useRef<string | number | null>(null);
  const chunkerRef = useRef<ReadAloudChunker | null>(null);
  const timingRef = useRef<ReadAloudTiming | null>(null);
  const logTimingRef = useRef(import.meta.env.DEV);
  const timingWaiterRef = useRef<((t: ReadAloudTiming) => void) | null>(null);
  // The engine reads these when it speaks, so a change applies to the next utterance.
  const voiceRef = useRef(voice);
  const rateRef = useRef(rate);
  const langRef = useRef(lang);
  const hasVoicesRef = useRef(rawVoices.length > 0);
  const engineRef = useRef(engine);
  const naturalRef = useRef(natural);
  voiceRef.current = voice;
  rateRef.current = rate;
  langRef.current = lang;
  hasVoicesRef.current = rawVoices.length > 0;
  engineRef.current = engine;
  naturalRef.current = natural;
  /** The engine the current answer is read with, picked when it starts. */
  const answerEngineRef = useRef<ReadAloudEngine>('system');
  const pausedRef = useRef(false);
  const audioRef = useRef<AudioContext | null>(null);
  const audioContext = useCallback(() => (audioRef.current ??= new AudioContext()), []);
  const naturalReady = () => engineRef.current === 'natural' && naturalRef.current?.engine === 'ready';

  const queue = useMemo<SpeechQueue>(() => {
    // Chromium can drop onend for an utterance nothing references any more.
    const live = new Set<SpeechSynthesisUtterance>();
    const system: SpeechEngine = {
      speak(text, h) {
        const s = synth();
        const v = voiceRef.current;
        // No voice picked although voices exist: they are all cloud voices, and
        // the OS default would be one of them. Say nothing rather than send it out.
        if (!s || (!v && hasVoicesRef.current)) { h.onEnd(); return; }
        const u = new SpeechSynthesisUtterance(text);
        if (v) u.voice = v;
        u.lang = v?.lang ?? langRef.current;
        u.rate = rateRef.current;
        u.pitch = 1;
        const done = () => { live.delete(u); h.onEnd(); };
        u.onstart = h.onStart;
        u.onend = done;
        u.onerror = done;
        live.add(u);
        s.speak(u);
      },
      cancel() {
        live.clear();
        synth()?.cancel();
      },
    };
    const neural = createNeuralEngine({
      getContext: audioContext,
      synthesize: (text) => window.electronAPI?.tts?.synthesize(text, rateRef.current) ?? Promise.resolve({ error: 'unavailable' }),
      cancelRemote: () => { void window.electronAPI?.tts?.cancel(); },
      held: () => pausedRef.current,
      // The Natural voice failed mid-answer: the rest of it is read by the system voice.
      fallback: (text, h, error) => {
        console.warn(`[read-aloud] Natural voice failed (${error}); using the system voice for this answer.`);
        answerEngineRef.current = 'system';
        system.speak(text, h);
        void window.electronAPI?.tts?.getStatus().then(setNatural).catch(() => {});
      },
    });
    const router: SpeechEngine = {
      speak: (text, h, index) => (answerEngineRef.current === 'natural' ? neural : system).speak(text, h, index),
      // The system voice cannot say how far into an utterance it is.
      position: () => (answerEngineRef.current === 'natural' ? neural.position() : undefined),
      cancel: () => {
        system.cancel();
        neural.cancel();
        // Main's echo guard stops expecting the dropped text back from meeting audio.
        void window.electronAPI?.tts?.noteVoice?.('stopped').catch(() => {});
      },
    };
    return createSpeechQueue(router, {
      normalize: normalizeForSpeech,
      held: () => pausedRef.current,
      // Main takes the Back/Next keys from other apps only while there is something to read.
      onBusy: (busy) => { void window.electronAPI?.tts?.noteReading?.(busy).catch(() => {}); },
      onStart: ({ index }) => {
        const t = timingRef.current;
        if (index !== 0 || !t || t.startAt != null) return;
        t.startAt = Date.now();
        if (logTimingRef.current) console.log(formatTiming(t));
        timingWaiterRef.current?.(t);
      },
    });
  }, [audioContext]);

  const say = (sentences: string[]) => {
    const t = timingRef.current;
    if (t && sentences.length && t.chunkAt == null) t.chunkAt = Date.now();
    // Main drops meeting audio that repeats this (src/lib/readAloudEcho.mjs).
    if (sentences.length) void window.electronAPI?.tts?.noteSpoken?.(sentences.join(' ')).catch(() => {});
    queue.push(sentences);
  };

  /**
   * Both voices freeze in place: the system voice through speechSynthesis, the
   * Natural voice by suspending its AudioContext (everything it scheduled is
   * timed on that clock, so it resumes mid-word without a gap or a skip).
   */
  const setPaused = (on: boolean) => {
    pausedRef.current = on;
    // Main's echo windows stand still while the voice does.
    void window.electronAPI?.tts?.noteVoice?.(on ? 'paused' : 'playing').catch(() => {});
    const ctx = audioRef.current;
    if (on) {
      synth()?.pause();
      void ctx?.suspend().catch(() => {});
    } else {
      synth()?.resume();
      void ctx?.resume().catch(() => {});
    }
  };
  /** Call after queue.cancel(), so the dropped audio is gone before the voices run again. */
  const unpause = () => { if (pausedRef.current) setPaused(false); };

  /** A silent utterance, so the voice is loaded before the first answer needs it. */
  const warm = useCallback(() => {
    const s = synth();
    const v = voiceRef.current;
    if (!s || !v || v.localService === false || s.speaking || s.pending) return;
    const u = new SpeechSynthesisUtterance('.');
    u.voice = v;
    u.volume = 0;
    s.speak(u);
  }, []);

  const cancel = useCallback(() => {
    streamRef.current = null;
    chunkerRef.current = null;
    timingRef.current = null;
    queue.cancel();
    unpause();
  }, [queue]);

  /** Stops the Natural voice's process (it is started again when needed). */
  const stopNatural = useCallback(() => {
    const s = naturalRef.current;
    if (!s || s.engine === 'stopped') return;
    void window.electronAPI?.tts?.stop().then(setNatural).catch(() => {});
  }, []);

  /** Starts the Natural voice's process and the AudioContext; resolves with the new status. */
  const startNatural = useCallback(async (): Promise<TtsStatus | null> => {
    const tts = window.electronAPI?.tts;
    const s = naturalRef.current;
    if (!tts || !s?.available || !s.installed) return s;
    audioContext();
    if (s.engine === 'ready') return s;
    const starting = { ...s, engine: 'starting' as const, error: undefined };
    naturalRef.current = starting;
    setNatural(starting);
    const next = await tts.start().catch(() => null);
    if (next) { naturalRef.current = next; setNatural(next); }
    return next;
  }, [audioContext]);

  const setEnabled = useCallback((on: boolean) => {
    enabledRef.current = on;
    setEnabledState(on);
    store(STORAGE_KEY, String(on));
    if (on) warm();
    else { cancel(); stopNatural(); }
  }, [cancel, warm, stopNatural]);

  const setEngine = useCallback((next: ReadAloudEngine) => {
    setEngineState(next);
    store(ENGINE_KEY, next);
    if (next === 'system') stopNatural();
  }, [stopNatural]);

  const downloadNatural = useCallback(() => {
    const tts = window.electronAPI?.tts;
    if (!tts || naturalRef.current?.downloading) return;
    setNatural((s) => (s ? { ...s, downloading: true, error: undefined } : s));
    setNaturalProgress(0);
    const off = tts.onDownloadProgress(setNaturalProgress);
    void tts.downloadVoice()
      .then(setNatural)
      .catch(() => {})
      .finally(() => { off(); setNaturalProgress(null); });
  }, []);

  const chooseNaturalFolder = useCallback(() => {
    void window.electronAPI?.tts?.chooseFolder().then(setNatural).catch(() => {});
  }, []);

  const retryNatural = useCallback(() => { void startNatural(); }, [startNatural]);

  // Keeps the stream id, so the rest of the answer's tokens are ignored (as for
  // a finished stream) instead of restarting it mid-sentence.
  const stop = useCallback(() => {
    chunkerRef.current = null;
    timingRef.current = null;
    queue.cancel();
    unpause();
  }, [queue]);

  const togglePause = useCallback(() => {
    if (enabledRef.current) setPaused(!pausedRef.current);
  }, []);

  const lastSeekRef = useRef(0);
  const seek = useCallback((delta: -1 | 1) => {
    if (!enabledRef.current) return;
    // A held arrow key repeats ~30 times a second; a deliberate double press is slower.
    const at = Date.now();
    if (at - lastSeekRef.current < 150) return;
    lastSeekRef.current = at;
    const again = queue.seek(delta);
    if (!again) return;
    console.log(`[read-aloud] ${delta < 0 ? 'back' : 'next'}: ${again.length} sentence(s) left`);
    unpause();
    // The seek told main's echo guard the voice stopped; what is read again may come back from meeting audio again.
    if (again.length) void window.electronAPI?.tts?.noteSpoken?.(again.join(' ')).catch(() => {});
  }, [queue]);
  const back = useCallback(() => seek(-1), [seek]);
  const next = useCallback(() => seek(1), [seek]);

  const setVoice = useCallback((voiceURI: string) => {
    setSavedVoiceURI(voiceURI);
    store(VOICE_KEY, voiceURI);
  }, []);

  const setRate = useCallback((r: number) => {
    const next = clampRate(r);
    setRateState(next);
    store(RATE_KEY, String(next));
  }, []);

  const preview = useCallback(async () => {
    // The next answer cuts the preview off as usual.
    stop();
    // A preview is asked for, so it may wait for the Natural voice to load.
    if (engineRef.current === 'natural') await startNatural();
    answerEngineRef.current = naturalReady() ? 'natural' : 'system';
    queue.push([PREVIEW_TEXT]);
  }, [queue, stop, startNatural]);

  const feed = useCallback((streamId: string | number | null | undefined, token: string) => {
    if (!enabledRef.current || !token) return;
    const id = streamId ?? 'default';
    if (streamRef.current !== id) {
      // A new answer: whatever the previous one was still saying is stale,
      // paused or not, and the new one is read from its start.
      queue.cancel();
      unpause();
      streamRef.current = id;
      chunkerRef.current = createChunker();
      // Never waits for the Natural voice: not loaded yet, this answer gets the system voice.
      answerEngineRef.current = naturalReady() ? 'natural' : 'system';
      timingRef.current = { engine: answerEngineRef.current, feedAt: Date.now(), chunkChars: 0 };
    }
    const t = timingRef.current;
    if (t && t.chunkAt == null) t.chunkChars += token.length;
    // A finished stream keeps its id but no chunker: late tokens are ignored
    // rather than cutting off the tail that is still being spoken.
    if (chunkerRef.current) say(chunkerRef.current.push(token));
  }, [queue]);

  const finish = useCallback((streamId?: string | number | null) => {
    const chunker = chunkerRef.current;
    if (!chunker) return;
    if (streamId != null && streamRef.current !== streamId) return;
    chunkerRef.current = null;
    if (enabledRef.current) say(chunker.flush());
  }, [queue]);

  // Voices load asynchronously (empty until voiceschanged on most platforms).
  useEffect(() => {
    const s = synth();
    if (!s) return;
    const load = () => setRawVoices(s.getVoices());
    load();
    s.addEventListener('voiceschanged', load);
    return () => s.removeEventListener('voiceschanged', load);
  }, []);

  // Once the chosen voice is known, load it while nothing is being said.
  useEffect(() => {
    if (enabledRef.current && voice) warm();
  }, [voice, warm]);

  // The Natural voice: learn its state, then keep it loaded while read-aloud is on with it chosen.
  useEffect(() => {
    void window.electronAPI?.tts?.getStatus().then(setNatural).catch(() => {});
  }, []);
  useEffect(() => {
    if (enabled && engine === 'natural' && natural?.available && natural.installed && natural.engine === 'stopped') {
      void startNatural();
    }
  }, [enabled, engine, natural, startNatural]);

  useEffect(() => {
    window.electronAPI?.getVerboseLogging?.().then((on) => { if (on) logTimingRef.current = true; }).catch(() => {});
    const off = window.electronAPI?.onMeetingStateChanged?.((data) => {
      if (!data?.isActive) cancel();
    });
    return () => {
      off?.();
      cancel();
      void window.electronAPI?.tts?.stop().catch(() => {});
      void audioRef.current?.close().catch(() => {});
      audioRef.current = null;
    };
  }, [cancel]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    // Dev-only console helpers: the latency bench and the listening checklist.
    const w = window as unknown as { __nativelyReadAloudBench?: unknown; __nativelyReadAloudListen?: unknown };
    const forceEnabled = () => {
      const was = enabledRef.current;
      enabledRef.current = true;
      return () => { enabledRef.current = was; };
    };
    w.__nativelyReadAloudBench = (opts?: { runs?: number; charsPerSec?: number }) => runReadAloudBench({
      feed, finish, cancel, forceEnabled,
      nextTiming: (ms) => new Promise((resolve) => {
        const timer = setTimeout(() => { timingWaiterRef.current = null; resolve(null); }, ms);
        timingWaiterRef.current = (t) => { clearTimeout(timer); timingWaiterRef.current = null; resolve(t); };
      }),
    }, opts);
    w.__nativelyReadAloudListen = (n: number, charsPerSec?: number) =>
      listenToSample({ feed, finish, forceEnabled }, n, charsPerSec);
    return () => { delete w.__nativelyReadAloudBench; delete w.__nativelyReadAloudListen; };
  }, [feed, finish, cancel]);

  return {
    supported, enabled, setEnabled, feed, finish, cancel, togglePause, back, next, voices, voice, setVoice, rate, setRate,
    preview: () => { void preview(); },
    engine, setEngine, natural, naturalProgress, downloadNatural, chooseNaturalFolder, retryNatural,
  };
}
