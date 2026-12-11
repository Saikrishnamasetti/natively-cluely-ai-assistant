#!/usr/bin/env node
/**
 * ensure-sherpa-mac-deps.js — guarantee BOTH darwin arches of sherpa-onnx (the
 * engine behind read-aloud's Natural voice, electron/audio/tts) are installed
 * before a universal macOS pack.
 *
 * sherpa-onnx-node resolves its native addon per arch (sherpa-onnx-darwin-arm64 /
 * sherpa-onnx-darwin-x64). npm installs only the HOST arch, so building both mac
 * slices on one machine would ship the other slice without its addon; that Mac
 * would fall back to the system voice instead of the Natural one.
 *
 * Mirrors scripts/ensure-napi-canvas-mac-deps.js; the shared logic lives in
 * scripts/lib/ensure-mac-optional-deps.cjs. A no-op on Windows.
 */

const path = require('node:path');
const { ensureMacOptionalDeps } = require('./lib/ensure-mac-optional-deps.cjs');

ensureMacOptionalDeps({
  label: 'ensure-sherpa-mac-deps',
  rootDir: path.resolve(__dirname, '..'),
  lockKey: 'node_modules/sherpa-onnx-node',
  required: ['sherpa-onnx-darwin-arm64', 'sherpa-onnx-darwin-x64'],
  tmpPrefix: 'sherpa-darwin-dep-',
});
