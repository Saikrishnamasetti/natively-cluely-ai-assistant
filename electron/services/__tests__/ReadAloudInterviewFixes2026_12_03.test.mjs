// Three fixes from a real interview on Windows (2026-12-03):
//
// 1. Pause / Resume Reading Aloud (chat:pauseReadAloud, Ctrl+`): read-aloud could
//    not be stopped mid-answer. First Ctrl+9 (stop); then, at the user's request,
//    the key left of 1 for the left hand, and a pause the next answer clears.
//    Global like What to Answer, since the overlay never has focus in a meeting.
// 2. Read-aloud echo: the voice played into the earphones, Windows loopback
//    recorded it, and it was transcribed as the interviewer (20+ times), so What
//    to Answer answered the previous answer or the voice's own question. The
//    overlay now notes what it speaks; main drops matching interviewer segments
//    (src/lib/readAloudEcho.mjs, unit-tested in src/lib/__tests__).
// 3. Cmd/Ctrl+B showed the launcher behind the foreground app on Windows.
//
// Runs the REAL compiled KeybindManager against a stub `electron` module (the
// AcceptSuggestionShortcut2026_09_27 pattern); the rest are wiring checks.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const require = createRequire(import.meta.url);
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-read-aloud-'));
const registered = new Set();
const electronStub = {
  app: { getPath: () => userData, isReady: () => true, isPackaged: false, getVersion: () => '0.0.0', on() {}, whenReady: () => Promise.resolve() },
  globalShortcut: {
    register(acc) { registered.add(acc); return true; },
    unregister(acc) { registered.delete(acc); },
    unregisterAll() { registered.clear(); },
    isRegistered(acc) { return registered.has(acc); },
  },
  Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle() {}, on() {}, removeHandler() {} },
};
const realLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return electronStub;
  return realLoad.call(this, request, ...rest);
};

let km;
let DEFAULT_KEYBINDS;
before(() => {
  const mod = require(path.resolve(repoRoot, 'dist-electron/electron/services/KeybindManager.js'));
  DEFAULT_KEYBINDS = mod.DEFAULT_KEYBINDS;
  km = mod.KeybindManager.getInstance();
});

describe('Pause / Resume Reading Aloud is a global shortcut on the key left of 1', () => {
  test('defined as chat:pauseReadAloud, Control+`, global, no clash; the old Ctrl+9 id is gone', () => {
    const kb = DEFAULT_KEYBINDS.find((k) => k.id === 'chat:pauseReadAloud');
    assert.ok(kb, 'the keybind exists (and so appears in Settings > Keybinds)');
    assert.equal(kb.accelerator, 'Control+`', 'Control, not CommandOrControl: Cmd+` is macOS window cycling');
    assert.equal(kb.defaultAccelerator, 'Control+`');
    assert.equal(kb.isGlobal, true);
    assert.deepEqual(DEFAULT_KEYBINDS.filter((k) => k.id !== kb.id && k.accelerator === kb.accelerator), []);
    assert.equal(DEFAULT_KEYBINDS.find((k) => k.id === 'chat:stopReadAloud'), undefined,
      'renamed, so a Ctrl+9 saved in keybinds.json under the old id is ignored on load');
  });

  test('registered while the overlay shows, not from the launcher (globalShortcut path)', () => {
    km.setMode('overlay');
    assert.ok(registered.has('Control+`'));
    km.setMode('launcher');
    assert.ok(!registered.has('Control+`'));
  });

  test('left to RegisterHotKey: the Windows stealth hook only knows letters, digits, Enter, Space and arrows', () => {
    km.setMode('overlay');
    assert.equal(km.getGlobalChordTable().find((c) => c.id === 'chat:pauseReadAloud'), undefined);
    km.setMode('launcher');
  });

  test('main relays it to the overlay, which toggles the pause', () => {
    const main = read('electron/main.ts');
    assert.match(main, /actionId === 'chat:pauseReadAloud'/);
    assert.match(main, /'chat:pauseReadAloud': 'pauseReadAloud'/);
    assert.match(read('src/components/NativelyInterface.tsx'), /action === 'pauseReadAloud'\) readAloudRef\.current\.togglePause\(\)/);
  });

  test('pause freezes both voices and the echo guard\'s windows with them', () => {
    const hook = read('src/components/overlay/useReadAloud.ts');
    assert.match(hook, /synth\(\)\?\.pause\(\);\s*void ctx\?\.suspend\(\)/);
    assert.match(hook, /synth\(\)\?\.resume\(\);\s*void ctx\?\.resume\(\)/);
    assert.match(hook, /held: \(\) => pausedRef\.current/, 'the Natural voice does not resume a paused context by itself');
    const setPaused = hook.slice(hook.indexOf('const setPaused = '), hook.indexOf('const unpause = '));
    assert.match(setPaused, /noteVoice\?\.\(on \? 'paused' : 'playing'\)/, 'a long pause must not outlive the echo notes');
    assert.match(read('electron/preload.ts'), /noteVoice: \(state\) => ipcRenderer\.invoke\('tts:voice', state\)/);
    assert.match(read('electron/audio/tts/ttsIpc.ts'), /safeHandle\('tts:voice'[\s\S]{0,200}state === 'stopped'\) readAloudEcho\.noteVoice\(state\)/, 'only the three states cross the IPC boundary');
  });

  test('the next answer (Cmd/Ctrl+1) drops the paused one and is read from its start', () => {
    const hook = read('src/components/overlay/useReadAloud.ts');
    const feed = hook.slice(hook.indexOf('const feed = useCallback'), hook.indexOf('const finish = useCallback'));
    assert.match(feed, /queue\.cancel\(\);\s*unpause\(\);/, 'cancel first, so the stale audio is gone before the voices run');
    const router = hook.slice(hook.indexOf('const router: SpeechEngine'), hook.indexOf('return createSpeechQueue('));
    assert.match(router, /cancel: \(\) => \{[\s\S]*noteVoice\?\.\('stopped'\)/, 'a dropped answer stops counting as echo once the transcriber catches up');
    const cancel = hook.slice(hook.indexOf('const cancel = useCallback'), hook.indexOf('/** Stops the Natural voice'));
    assert.match(cancel, /queue\.cancel\(\);\s*unpause\(\);/, 'turning read-aloud off or ending the meeting never leaves it paused');
  });

  test('the renderer maps it both ways and shows Ctrl+` (⌃` on macOS) by default', () => {
    const hook = read('src/hooks/useShortcuts.ts');
    assert.ok(hook.includes("'chat:pauseReadAloud': 'pauseReadAloud'"));
    assert.ok(hook.includes("backendId = 'chat:pauseReadAloud'"));
    assert.ok(hook.includes("pauseReadAloud: [isMac ? '⌃' : 'Ctrl', '`']"));
    assert.match(read('src/components/SettingsOverlay.tsx'), /id: 'pauseReadAloud', label: 'Pause \/ Resume Reading Aloud'/);
  });
});

describe('read-aloud is not transcribed as the interviewer', () => {
  test('every queued sentence is reported to main, for either engine', () => {
    const hook = read('src/components/overlay/useReadAloud.ts');
    assert.match(hook, /noteSpoken\?\.\(sentences\.join\(' '\)\)/);
    assert.match(read('electron/preload.ts'), /noteSpoken: \(text\) => ipcRenderer\.invoke\('tts:spoken', text\)/);
    assert.match(read('electron/audio/tts/ttsIpc.ts'), /safeHandle\('tts:spoken'[\s\S]*readAloudEcho\.noteSpoken/);
  });

  test('main drops echoes on the meeting-audio (interviewer) channel only, before any consumer', () => {
    const main = read('electron/main.ts');
    const drop = main.indexOf("if (speaker === 'interviewer') {\n        const heard = readAloudEcho.withoutEcho(segment.text);");
    assert.ok(drop > 0, 'the user reading an answer into the mic is real speech and must stay');
    assert.match(main.slice(drop, drop + 300), /if \(!heard\) return;\s*segment = \{ \.\.\.segment, text: heard \};/, 'what the interviewer said in the same segment reaches every consumer');
    const handle = main.indexOf('this.intelligenceManager.handleTranscript({', drop);
    assert.ok(handle > drop && handle - drop < 400, 'dropped before the answer path, RAG feed, auto-answer and the transcript UI');
  });
});

describe('an answer read aloud is not edited after it streamed', () => {
  test('both claim-check passes stand down while read-aloud is reading', () => {
    const engine = read('electron/IntelligenceEngine.ts');
    const verify = engine.slice(engine.indexOf('private async verifyAnswerClaims('), engine.indexOf('private repairFirstUsefulMs('));
    assert.match(verify, /if \(readAloudEcho\.speaking\(\)\) \{[\s\S]{0,160}return opts\.answer;/, 'the hotkey answer it is speaking stays as streamed');
    assert.ok(verify.indexOf('readAloudEcho.speaking()') < verify.indexOf('runClaimVerifier'), 'checked before the second LLM call');
    const ipc = read('electron/ipcHandlers.ts');
    const start = ipc.indexOf('hotkey pass (IntelligenceEngine.verifyAnswerClaims');
    const typed = ipc.slice(start, ipc.indexOf('cv.runClaimVerifier({', start));
    assert.match(typed, /&& !readAloudEcho\.speaking\(\)/, 'the typed row it is speaking stays as streamed');
  });
});

describe('Cmd/Ctrl+B shows the launcher in front on Windows', () => {
  test('an inactive launcher show is raised with moveTop on win32 only', () => {
    const helper = read('electron/WindowHelper.ts');
    const start = helper.indexOf('public switchToLauncher(');
    const body = helper.slice(start, helper.indexOf('// Hide Overlay SECOND', start));
    assert.match(body, /if \(inactive && process\.platform === 'win32'\) this\.launcherWindow\.moveTop\(\);/);
  });
});
