// 临时：新谱通量量纲下，各类合成信号的 onset 分位 + 起跳包络尖度（更新注释里的实测值用）。
// 用法：node .case-tmp/onset-synth.mjs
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
const { analyzeSamples, onsetEnvelope, detectBeats } = await import(src('objects/audio-analysis.js'));
const { AUDIO_SR } = await import(src('objects/audio-assets.js'));

const TAU = Math.PI * 2;
const mk = (sec, fn) => { const s = new Float32Array(Math.round(sec * AUDIO_SR)); for (let i = 0; i < s.length; i++) s[i] = fn(i / AUDIO_SR, i); return s; };
const f = (x) => x.toFixed(4);
const pct = (s, p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];

async function line(name, samples) {
  const cols = (await analyzeSamples(samples)).onset;
  const s = Array.from(cols).filter(Number.isFinite).sort((a, b) => a - b);
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  const env = onsetEnvelope(samples);
  const es = Array.from(env).sort((a, b) => a - b);
  const emean = es.reduce((a, b) => a + b, 0) / es.length;
  const peak = es[es.length - 1] / (emean || 1);
  console.log(`${name.padEnd(22)} onset p50=${f(pct(s, 0.5))} p90=${f(pct(s, 0.9))} p99=${f(pct(s, 0.99))} max=${f(s[s.length - 1])} mean=${f(mean)} | 包络 p99/mean=${peak.toFixed(2)}`);
  return pct(s, 0.99);
}

console.log('—— 合成信号（各 5s）——');
await line('纯正弦 440Hz 0.5', mk(5, (t) => 0.5 * Math.sin(TAU * 440 * t)));
await line('纯正弦 440Hz 0.9', mk(5, (t) => 0.9 * Math.sin(TAU * 440 * t)));
await line('三音和弦 0.5', mk(5, (t) => 0.16 * (Math.sin(TAU * 220 * t) + Math.sin(TAU * 330 * t) + Math.sin(TAU * 440 * t))));
await line('白噪声 0.3', mk(5, (t, i) => 0.3 * (Math.sin(i * 12.9898) * 43758.5453 % 2 - 1)));
// 每 0.5s 一次点击（指数衰减 50Hz 脉冲串）
const clicky = mk(5, (t) => {
  const ph = t % 0.5;
  return 0.9 * Math.exp(-ph * 60) * Math.sin(TAU * 1000 * ph);
});
await line('每 0.5s 点击', clicky);
console.log('  点击 detectBeats →', JSON.stringify(await detectBeats(clicky)));
console.log('  纯音 detectBeats →', JSON.stringify(await detectBeats(mk(5, (t) => 0.5 * Math.sin(TAU * 440 * t)))));
process.exit(0);
