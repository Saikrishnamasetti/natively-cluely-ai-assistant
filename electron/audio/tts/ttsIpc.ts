/**
 * IPC for read-aloud's Natural voice (PiperTtsService). The overlay sends the
 * answer text it wants spoken and gets PCM back; the text never leaves the
 * computer. The only network use is the voice download, started by the user.
 */
import { BrowserWindow, dialog } from 'electron';
import { piperTts } from './PiperTtsService';
import { readAloudEcho } from './readAloudEchoGuard';
import { KeybindManager } from '../../services/KeybindManager';

type SafeHandle = (channel: string, listener: (event: any, ...args: any[]) => Promise<any> | any) => void;

export function registerTtsIpc(safeHandle: SafeHandle): void {
  const tts = piperTts();
  const message = (err: unknown) => (err as Error)?.message ?? String(err);

  safeHandle('tts:status', () => tts.status());

  safeHandle('tts:download', async (event) => {
    try {
      await tts.download((fraction) => {
        if (!event.sender.isDestroyed()) event.sender.send('tts:download-progress', fraction);
      });
    } catch { /* reported in status().error */ }
    return tts.status();
  });

  safeHandle('tts:choose-folder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const options = {
      title: 'Folder for the Natural voice',
      defaultPath: tts.status().dir,
      properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>,
    };
    const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (!picked.canceled && picked.filePaths[0]) tts.setDir(picked.filePaths[0]);
    return tts.status();
  });

  safeHandle('tts:start', async () => {
    try { await tts.start(); } catch { /* reported in status() */ }
    return tts.status();
  });

  safeHandle('tts:stop', () => {
    tts.stop();
    return tts.status();
  });

  safeHandle('tts:synthesize', async (_event, text: unknown, speed: unknown) => {
    if (typeof text !== 'string' || !text.trim()) return { error: 'nothing to say' };
    try {
      const audio = await tts.synthesize(text, Number(speed));
      return { samples: audio.samples, sampleRate: audio.sampleRate, ms: audio.ms };
    } catch (err) {
      return { error: message(err) };
    }
  });

  safeHandle('tts:cancel', () => { tts.cancel(); });

  // Every engine (Natural and system voice) reports the text it queues.
  safeHandle('tts:spoken', (_event, text: unknown) => {
    if (typeof text === 'string') readAloudEcho.noteSpoken(text.slice(0, 20_000));
  });
  safeHandle('tts:voice', (_event, state: unknown) => {
    if (state === 'paused' || state === 'playing' || state === 'stopped') readAloudEcho.noteVoice(state);
  });
  // The overlay has an answer to read, or has finished or dropped it: the Back/Next keys are held meanwhile.
  safeHandle('tts:reading', (_event, reading: unknown) => {
    KeybindManager.getInstance().setReadAloudActive(reading === true);
  });
}

/** will-quit: the voice process is a child of the app and would otherwise keep it alive. */
export function stopTtsOnQuit(): void {
  piperTts().stop();
}
