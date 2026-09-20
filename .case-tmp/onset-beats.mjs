// 临时：onset 量纲下 detectBeats 的检视（拍速/首拍有没有被量纲变化带偏）。
// 用法：node .case-tmp/onset-beats.mjs [ogg路径...]
import fs from 'node:fs';
import os from 'node:os';
//noinspection DuplicatedCode
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
//noinspection NpmUsedModulesInstalled
import { AudioContext, OfflineAudioContext } from 'node-web-audio-api';

globalThis.window = { AudioContext, webkitAudioContext: AudioContext };
globalThis.OfflineAudioContext = OfflineAudioContext;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;
const { decodeToMono44100, detectBeats, onsetEnvelope } = await import(src('objects/audio-analysis.js'));
const { AUDIO_SR } = await import(src('objects/audio-assets.js'));

const files = process.argv.slice(2);
if (!files.length) files.push(path.join(os.homedir(), 'Downloads', 'Taishi - Strayer.ogg'));
for (const f of files) {
  const samples = await decodeToMono44100(new Uint8Array(fs.readFileSync(f)));
  const env = onsetEnvelope(samples);
  const s = Array.from(env).sort((a, b) => a - b);
  const mean = env.reduce((a, b) => a + b, 0) / env.length;
  const p99 = s[Math.min(s.length - 1, Math.floor(s.length * 0.99))];
  const beat = await detectBeats(samples);
  console.log(path.basename(f));
  console.log('  时长', (samples.length / AUDIO_SR).toFixed(1) + 's',
    '包络 p99', p99.toFixed(4), 'mean', mean.toFixed(4), 'p99/mean', (p99 / mean).toFixed(2));
  console.log('  detectBeats →', JSON.stringify(beat));
}
process.exit(0);
