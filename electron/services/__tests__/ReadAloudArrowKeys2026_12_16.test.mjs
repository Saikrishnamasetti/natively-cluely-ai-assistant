// Read-aloud Back / Next on the bare Left / Right arrows (2026-12-16 mock
// interview request). A bare arrow taken from every app for a whole meeting
// would break the cursor keys everywhere, so main holds them only while the
// overlay says read-aloud has an answer to read (tts:reading). Also: a shortcut
// another app holds (Ctrl+Alt+arrows on this PC's graphics driver) is retried
// by the health check quietly, not logged as an error every 10 s.
//
// Runs the REAL compiled KeybindManager against a stub `electron` module (the
// ReadAloudInterviewFixes2026_12_03 pattern); the rest are wiring checks.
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

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'read-aloud-arrows-'));
const registered = new Set();
/** Accelerators another app holds: register() does not take them. */
const heldElsewhere = new Set(['CommandOrControl+Alt+Left', 'CommandOrControl+Alt+Right']);
const electronStub = {
  app: { getPath: () => userData, isReady: () => true, isPackaged: false, getVersion: () => '0.0.0', on() {}, whenReady: () => Promise.resolve() },
  globalShortcut: {
    register(acc) { if (!heldElsewhere.has(acc)) registered.add(acc); return !heldElsewhere.has(acc); },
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

describe('Back / Next on the arrows, held only while reading', () => {
  test('defined as global bare Left / Right, clashing with no other default', () => {
    for (const [id, acc] of [['chat:readAloudBack', 'Left'], ['chat:readAloudNext', 'Right']]) {
      const kb = DEFAULT_KEYBINDS.find((k) => k.id === id);
      assert.ok(kb, `${id} exists (and so appears in Settings > Keybinds)`);
      assert.equal(kb.accelerator, acc);
      assert.equal(kb.defaultAccelerator, acc);
      assert.equal(kb.isGlobal, true);
      assert.deepEqual(DEFAULT_KEYBINDS.filter((k) => k.id !== id && k.accelerator === acc), []);
    }
  });

  test('in a meeting the arrows stay free until read-aloud has something to read, and are freed after', () => {
    km.setMode('overlay');
    assert.ok(registered.has('Control+`'), 'the pause key is held for the whole meeting');
    assert.ok(!registered.has('Left') && !registered.has('Right'), 'arrows untouched while nothing is read');
    km.setReadAloudActive(true);
    assert.ok(registered.has('Left') && registered.has('Right'));
    km.setReadAloudActive(false);
    assert.ok(!registered.has('Left') && !registered.has('Right'));
    assert.ok(registered.has('Control+`'), 'the other shortcuts are not touched');
  });

  test('a full re-registration while reading keeps them; outside a meeting they are never held', () => {
    km.setMode('overlay');
    km.setReadAloudActive(true);
    km.registerGlobalShortcuts();
    assert.ok(registered.has('Left'));
    km.setMode('launcher');
    assert.ok(!registered.has('Left') && !registered.has('Right'));
    // The meeting ended mid-answer without "stopped reading": the next one starts with the arrows free.
    km.setMode('overlay');
    assert.ok(!registered.has('Left') && !registered.has('Right'));
    km.setMode('launcher');
  });

  test('not in the Windows stealth-hook chord table (it needs Ctrl): RegisterHotKey alone', () => {
    km.setMode('overlay');
    km.setReadAloudActive(true);
    const table = km.getGlobalChordTable();
    assert.equal(table.find((c) => c.id === 'chat:readAloudBack'), undefined);
    assert.equal(table.find((c) => c.id === 'chat:readAloudNext'), undefined);
    km.setReadAloudActive(false);
    km.setMode('launcher');
  });

  test('main relays them to the overlay, which steps the voice back or on', () => {
    const main = read('electron/main.ts');
    assert.match(main, /actionId === 'chat:readAloudBack' \|\|/);
    assert.match(main, /'chat:readAloudBack': 'readAloudBack'/);
    assert.match(main, /'chat:readAloudNext': 'readAloudNext'/);
    const overlay = read('src/components/NativelyInterface.tsx');
    assert.match(overlay, /action === 'readAloudBack'\) readAloudRef\.current\.back\(\)/);
    assert.match(overlay, /action === 'readAloudNext'\) readAloudRef\.current\.next\(\)/);
  });

  test('the overlay reports when it is reading, and main holds the keys meanwhile', () => {
    const hook = read('src/components/overlay/useReadAloud.ts');
    assert.match(hook, /onBusy: \(busy\) => \{ void window\.electronAPI\?\.tts\?\.noteReading\?\.\(busy\)/);
    assert.match(hook, /held: \(\) => pausedRef\.current,\n/, 'a paused answer stays busy, so the keys stay held');
    assert.match(read('electron/preload.ts'), /noteReading: \(reading\) => ipcRenderer\.invoke\('tts:reading', reading\)/);
    assert.match(read('electron/audio/tts/ttsIpc.ts'), /safeHandle\('tts:reading'[\s\S]{0,160}setReadAloudActive\(reading === true\)/);
  });

  test('Settings lists and maps them both ways, showing ← and →', () => {
    const shortcuts = read('src/hooks/useShortcuts.ts');
    assert.ok(shortcuts.includes("'chat:readAloudBack': 'readAloudBack'"));
    assert.ok(shortcuts.includes("backendId = 'chat:readAloudNext'"));
    assert.ok(shortcuts.includes("readAloudBack: ['←']"));
    assert.ok(shortcuts.includes("readAloudNext: ['→']"));
    assert.match(read('src/components/SettingsOverlay.tsx'), /id: 'readAloudBack', label: 'Read Aloud: Back a Sentence'/);
  });
});

describe('a shortcut another app holds is retried quietly', () => {
  test('the health check logs it once, not every 10 s', () => {
    km.setMode('overlay');
    const errors = [];
    const realError = console.error;
    const realWarn = console.warn;
    console.error = (...a) => errors.push(a.join(' '));
    console.warn = (...a) => errors.push(a.join(' '));
    try {
      for (let i = 0; i < 5; i++) km.revalidateShortcuts();
    } finally {
      console.error = realError;
      console.warn = realWarn;
    }
    const left = errors.filter((l) => l.includes('Could not recover shortcut CommandOrControl+Alt+Left'));
    assert.equal(left.length, 1, errors.join('\n'));
    assert.ok(errors.filter((l) => l.includes('Health check:')).length <= 1);
    // The other app lets go: it is taken back and said so.
    heldElsewhere.delete('CommandOrControl+Alt+Left');
    const logs = [];
    console.warn = (...a) => logs.push(a.join(' '));
    try { km.revalidateShortcuts(); } finally { console.warn = realWarn; }
    assert.ok(registered.has('CommandOrControl+Alt+Left'));
    assert.ok(logs.some((l) => l.includes('Recovered lost shortcut: CommandOrControl+Alt+Left')));
    km.setMode('launcher');
  });
});
