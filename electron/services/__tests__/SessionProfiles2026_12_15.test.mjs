// electron/services/__tests__/SessionProfiles2026_12_15.test.mjs
//
// "Resume & JD" profiles (2026-12-15): the user keeps one resume, job description and set of
// prepared answers per job, and picks the one the next interview is for. Answers use only the
// selected profile. Runs the compiled module with the settings singleton slot
// (globalThis.__nativelySettingsManagerV1__) replaced by a stub that stores values the way
// SettingsManager does (by reference; nothing kept when a write is refused).
//
// Run: npm run build:electron && node --test electron/services/__tests__/SessionProfiles2026_12_15.test.mjs

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const require = createRequire(import.meta.url);
const mod = require(path.resolve(repoRoot, 'dist-electron/electron/services/SessionContext.js'));

const SLOT = '__nativelySettingsManagerV1__';
const original = globalThis[SLOT];
let store;
let refuseWrites;
beforeEach(() => {
  store = {};
  refuseWrites = false;
  globalThis[SLOT] = {
    get: (key) => store[key],
    set: (key, value) => {
      if (refuseWrites) return false;
      store[key] = value;
      return true;
    },
  };
});
after(() => { globalThis[SLOT] = original; });

/** The one set a user had before profiles existed. */
const legacy = () => Object.assign(store, {
  sessionResumeText: 'Jane Doe, SOC analyst',
  sessionResumeFileName: 'jane.pdf',
  sessionJdText: 'Security manager at Acme',
  sessionJdFileName: 'Pasted text',
  sessionAnswersText: 'Q: Why Acme?\nA: Their SOC is growing.',
  sessionAnswersFileName: 'Pasted text',
});

test('before any profile is saved, the one existing set is "Profile 1" and still reaches answers', () => {
  legacy();
  const info = mod.describeSessionContext();
  assert.deepEqual(info.profiles, [{ id: 'default', name: 'Profile 1' }]);
  assert.equal(info.activeProfileId, 'default');
  assert.equal(info.resume.text, 'Jane Doe, SOC analyst');
  assert.equal(info.resume.fileName, 'jane.pdf');
  assert.match(mod.getSessionContextBlock(), /Jane Doe, SOC analyst/);
  assert.equal(store.sessionProfiles, undefined, 'reading writes nothing');
});

test('a new profile starts empty and is the one answers use', () => {
  legacy();
  assert.equal(mod.changeSessionProfile('create', undefined, '  Globex   SOC lead '), '');
  const info = mod.describeSessionContext();
  assert.deepEqual(info.profiles.map((p) => p.name), ['Profile 1', 'Globex SOC lead']);
  assert.equal(info.activeProfileId, info.profiles[1].id);
  assert.equal(info.resume.chars + info.jd.chars + info.answers.chars, 0);
  assert.equal(mod.getSessionContextBlock(), '', 'nothing of the other profile reaches the prompt');
});

test('edits land in the selected profile only; switching back brings the first one back whole', () => {
  legacy();
  mod.changeSessionProfile('create', undefined, 'Globex');
  assert.equal(mod.setSessionContextText('jd', 'SOC lead at Globex', 'globex.txt'), true);
  assert.equal(mod.describeSessionContext().jd.fileName, 'globex.txt');
  assert.match(mod.getSessionContextBlock(), /SOC lead at Globex/);
  assert.doesNotMatch(mod.getSessionContextBlock(), /Acme/);

  assert.equal(mod.changeSessionProfile('select', 'default'), '');
  const block = mod.getSessionContextBlock();
  assert.match(block, /Jane Doe, SOC analyst/);
  assert.match(block, /Security manager at Acme/);
  assert.match(block, /Their SOC is growing/);
  assert.doesNotMatch(block, /Globex/);
});

test('clearing one box clears it in the selected profile only', () => {
  legacy();
  mod.changeSessionProfile('create', undefined, 'Globex');
  mod.setSessionContextText('resume', 'Jane Doe, SOC lead resume');
  assert.equal(mod.clearSessionContext('resume'), true);
  assert.equal(mod.describeSessionContext().resume.chars, 0);
  mod.changeSessionProfile('select', 'default');
  assert.equal(mod.describeSessionContext().resume.text, 'Jane Doe, SOC analyst');
});

test('rename tidies spaces, caps the name, and keeps the old name when the new one is blank', () => {
  mod.changeSessionProfile('create', undefined, 'A');
  const id = mod.describeSessionContext().activeProfileId;
  const nameOf = () => mod.describeSessionContext().profiles.find((p) => p.id === id).name;
  assert.equal(mod.changeSessionProfile('rename', id, `  Acme   ${'x'.repeat(60)} `), '');
  assert.equal(nameOf().length, mod.SESSION_PROFILE_NAME_MAX_CHARS);
  assert.ok(nameOf().startsWith('Acme x'));
  const kept = nameOf();
  assert.equal(mod.changeSessionProfile('rename', id, '   '), '');
  assert.equal(nameOf(), kept);
});

test('delete never removes the last profile, and deleting the selected one selects another', () => {
  legacy();
  assert.equal(mod.changeSessionProfile('delete', 'default'), 'invalid');
  mod.changeSessionProfile('create', undefined, 'Globex');
  const globex = mod.describeSessionContext().activeProfileId;
  assert.equal(mod.changeSessionProfile('delete', globex), '');
  const info = mod.describeSessionContext();
  assert.deepEqual(info.profiles.map((p) => p.id), ['default']);
  assert.equal(info.activeProfileId, 'default');
  assert.match(mod.getSessionContextBlock(), /Jane Doe, SOC analyst/);
});

test('deleting a profile that is not selected keeps the selection', () => {
  legacy();
  mod.changeSessionProfile('create', undefined, 'Globex');
  const globex = mod.describeSessionContext().activeProfileId;
  assert.equal(mod.changeSessionProfile('delete', 'default'), '');
  assert.equal(mod.describeSessionContext().activeProfileId, globex);
});

test('unknown profiles and actions change nothing', () => {
  assert.equal(mod.changeSessionProfile('select', 'nope'), 'invalid');
  assert.equal(mod.changeSessionProfile('rename', 42, 'x'), 'invalid');
  assert.equal(mod.changeSessionProfile('explode', 'default'), 'invalid');
  assert.equal(store.sessionProfiles, undefined);
});

test('at most SESSION_PROFILES_MAX profiles', () => {
  for (let i = 1; i < mod.SESSION_PROFILES_MAX; i++) assert.equal(mod.changeSessionProfile('create', undefined, `Job ${i}`), '');
  assert.equal(mod.describeSessionContext().profiles.length, mod.SESSION_PROFILES_MAX);
  assert.equal(mod.changeSessionProfile('create', undefined, 'One more'), 'too_many');
  assert.equal(mod.describeSessionContext().profiles.length, mod.SESSION_PROFILES_MAX);
});

test('a refused write is reported and the saved profiles stay as they were', () => {
  legacy();
  mod.changeSessionProfile('create', undefined, 'Globex');
  const before = JSON.stringify(store.sessionProfiles);
  refuseWrites = true;
  assert.equal(mod.changeSessionProfile('create', undefined, 'Initech'), 'settings_store_degraded');
  assert.equal(mod.changeSessionProfile('select', 'default'), 'settings_store_degraded');
  assert.equal(mod.setSessionContextText('resume', 'new resume'), false);
  assert.equal(JSON.stringify(store.sessionProfiles), before);
});

test('reads hand out copies, so nothing changes the store without a write', () => {
  mod.changeSessionProfile('create', undefined, 'Globex');
  const read = mod.getSessionProfiles();
  read.items[1].name = 'changed';
  read.items[1].resumeText = 'changed';
  assert.equal(mod.getSessionProfiles().items[1].name, 'Globex');
  assert.equal(mod.getSessionProfiles().items[1].resumeText, '');
});

test('a damaged or hand-edited store falls back instead of throwing', () => {
  legacy();
  store.sessionProfiles = { activeId: 'gone', items: [null, { id: '' }, 'x', { id: 'a', name: '  ', resumeText: 7 }] };
  const info = mod.describeSessionContext();
  assert.deepEqual(info.profiles, [{ id: 'a', name: 'Profile 1' }]);
  assert.equal(info.activeProfileId, 'a');
  assert.equal(info.resume.text, '');

  store.sessionProfiles = { activeId: 'x', items: [] };
  assert.equal(mod.describeSessionContext().activeProfileId, 'default', 'an empty list means the old single set');
  store.sessionProfiles = 'garbage';
  assert.equal(mod.describeSessionContext().resume.text, 'Jane Doe, SOC analyst');
});

test('profiles reach every layer: IPC (not Pro-gated), preload, types, modal, launcher pill', () => {
  const read = (p) => fs.readFileSync(path.join(repoRoot, p), 'utf8');
  const ipc = read('electron/ipcHandlers.ts');
  const start = ipc.indexOf("safeHandle('session-context:profile'");
  assert.ok(start > 0);
  const handler = ipc.slice(start, start + 900);
  assert.match(handler, /action !== 'create' && action !== 'select' && action !== 'rename' && action !== 'delete'/);
  assert.doesNotMatch(handler, /isProOrTrialActive/);
  assert.match(
    read('electron/preload.ts'),
    /sessionContextProfile: \(action: 'create' \| 'select' \| 'rename' \| 'delete', id\?: string, name\?: string\) => ipcRenderer\.invoke\('session-context:profile', action, id, name\)/,
  );
  const types = read('src/types/electron.d.ts');
  assert.match(types, /profiles: \{ id: string; name: string \}\[\]\s*activeProfileId: string/);
  assert.match(types, /sessionContextProfile\?: \(action: SessionContextProfileAction, id\?: string, name\?: string\) => Promise<SessionContextResult>/);
  const modal = read('src/components/SessionContextModal.tsx');
  assert.match(modal, /api\?\.sessionContextProfile\?\.\(action, id, name\)/);
  assert.match(modal, /key=\{`\$\{info\.activeProfileId\}:\$\{kind\}`\}/, 'an open edit must not save into the next profile picked');
  assert.doesNotMatch(modal, /<select/, 'a native select popup is its own OS window and shows in screen shares');
  assert.match(read('src/components/Launcher.tsx'), /\{sessionProfileName \|\| t\('Resume & JD'\)\}/);
});
