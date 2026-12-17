/** Read-aloud's Natural voice (electron/audio/tts/PiperTtsService.ts), as the renderer sees it. */
export interface TtsStatus {
  /** sherpa-onnx's engine can load on this computer. */
  available: boolean;
  /** Why not, when unavailable. */
  reason?: string;
  installed: boolean;
  downloading: boolean;
  engine: 'stopped' | 'starting' | 'ready' | 'error';
  /** The last download or engine failure, until the next attempt. */
  error?: string;
  /** Folder the voice is saved in (or will be). */
  dir: string;
  sizeBytes: number;
  voiceName: string;
}

/** One phrase of speech: 22.05 kHz mono PCM, or why there is none. */
export type TtsSynthResult =
  | { samples: Float32Array; sampleRate: number; ms: number; error?: undefined }
  | { error: string; samples?: undefined };

/** window.electronAPI.tts */
export interface TtsApi {
  getStatus: () => Promise<TtsStatus>;
  /** Resolves when the download ends (check status.error); progress is 0..1. */
  downloadVoice: () => Promise<TtsStatus>;
  onDownloadProgress: (callback: (fraction: number) => void) => () => void;
  chooseFolder: () => Promise<TtsStatus>;
  /** Starts the voice process and loads the model (warm). */
  start: () => Promise<TtsStatus>;
  stop: () => Promise<TtsStatus>;
  synthesize: (text: string, speed: number) => Promise<TtsSynthResult>;
  /** Drops requests not yet started (the answer was cut off). */
  cancel: () => Promise<void>;
  /** Text queued for speech, by either engine, so main can drop it when meeting audio records it back. */
  noteSpoken: (text: string) => Promise<void>;
  /** The voice paused, played again or stopped, so main's echo windows follow it. */
  noteVoice: (state: 'paused' | 'playing' | 'stopped') => Promise<void>;
  /** Read-aloud has something to read (true) or has said or dropped all of it (false): main holds the Back/Next keys meanwhile. */
  noteReading: (reading: boolean) => Promise<void>;
}
