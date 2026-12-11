import test from 'node:test';
import assert from 'node:assert/strict';
import { rankVoices, pickVoice, speechLangFor } from '../readAloudVoices.mjs';

const v = (name, lang, extra = {}) => ({ name, lang, voiceURI: name, localService: true, default: false, ...extra });

// What Chromium listed on the Windows 11 dev machine on 2026-11-10 (SAPI voices).
const WINDOWS = [
    v('Microsoft David - English (United States)', 'en-US', { default: true }),
    v('Microsoft Ravi - English (India)', 'en-IN'),
    v('Microsoft Heera - English (India)', 'en-IN'),
    v('Microsoft Mark - English (United States)', 'en-US'),
    v('Microsoft Zira - English (United States)', 'en-US'),
];

// Shaped like a macOS list with a downloaded Premium voice and novelty voices.
const MAC = [
    v('Albert', 'en-US'),
    v('Bubbles', 'en-US'),
    v('Samantha', 'en-US', { default: true }),
    v('Ava (Premium)', 'en-US'),
    v('Daniel', 'en-GB'),
    v('Grandpa (English (US))', 'en-US'),
    v('Amélie', 'fr-CA'),
];

test('Windows: an en-US voice wins, the OS default breaks the tie', () => {
    assert.equal(pickVoice(WINDOWS, 'en-US').name, 'Microsoft David - English (United States)');
    assert.equal(rankVoices(WINDOWS, 'en-US').slice(-2).every((x) => x.lang === 'en-IN'), true);
});

test('macOS: a Premium voice beats the default, novelty voices sink', () => {
    const ranked = rankVoices(MAC, 'en-US');
    assert.equal(ranked[0].name, 'Ava (Premium)');
    assert.equal(ranked[1].name, 'Samantha');
    assert.deepEqual(ranked.slice(-2).map((x) => x.name).sort(), ['Albert', 'Bubbles']);
});

test('a Natural/Neural/Enhanced name ranks above a plain one of the same language', () => {
    const list = [v('Plain', 'en-US', { default: true }), v('Jenny Neural', 'en-US'), v('Zoe (Enhanced)', 'en-US')];
    assert.notEqual(pickVoice(list, 'en-US').name, 'Plain');
});

test('an online voice is never picked on its own, even if it sounds better', () => {
    const list = [v('Microsoft Aria Online (Natural) - English (United States)', 'en-US', { localService: false }), ...WINDOWS];
    assert.equal(pickVoice(list, 'en-US').localService, true);
    assert.equal(rankVoices(list, 'en-US').at(-1).localService, false);
});

test('only online voices: nothing is picked rather than sending text out', () => {
    assert.equal(pickVoice([v('Google US English', 'en-US', { localService: false })], 'en-US'), null);
});

test('a saved voice is used when it still exists, including an online one the user chose', () => {
    const aria = v('Aria Online', 'en-US', { localService: false });
    assert.equal(pickVoice([aria, ...WINDOWS], 'en-US', 'Aria Online'), aria);
    assert.equal(pickVoice(WINDOWS, 'en-US', 'Gone voice').name, 'Microsoft David - English (United States)');
});

test('language: same language beats English, English is the fallback', () => {
    const list = [v('English', 'en-US', { default: true }), v('Español', 'es-MX'), v('Castellano', 'es-ES')];
    assert.equal(pickVoice(list, 'es-ES').name, 'Castellano');
    assert.equal(pickVoice(list.slice(0, 2), 'es-ES').name, 'Español');
    assert.equal(pickVoice([v('English', 'en-GB'), v('Deutsch', 'de-DE')], 'ja-JP').name, 'English');
    assert.equal(pickVoice([v('Underscore', 'en_US')], 'en-US').name, 'Underscore');
});

test('empty or missing lists', () => {
    assert.equal(pickVoice([], 'en-US'), null);
    assert.deepEqual(rankVoices(undefined), []);
});

test('UI language maps to a speech language, defaulting to en-US', () => {
    assert.equal(speechLangFor('ja'), 'ja-JP');
    assert.equal(speechLangFor('xx'), 'en-US');
});
