// 拍速探测的 Node 侧校验：合成点击轨（有真值）+ 示例工程里的真实歌曲（打印证据）。
// 依赖（不进 package.json）：npm install --no-save node-web-audio-api；用后 npm prune。
// 用法：node .case-tmp/check-beats.mjs
//
// 真值来源：合成点击轨自己知道 BPM/首拍偏移；"Taishi - Strayer" 取 ITGDb 谱面标称 138 BPM。
// 界面看到的 bpm/beats 由 detectBeats → beatGrid 写进资产，本脚本走的是同一对函数。
// 与 bake.mjs 同款的三行引导（读工程、开 Web Audio、动态 import src），几段脚本各留一份更好读
import fs from 'node:fs';
import path from 'node:path';
// noinspection DuplicatedCode
import { fileURLToPath, pathToFileURL } from 'node:url';
// noinspection NpmUsedModulesInstalled
import { AudioContext, OfflineAudioContext } from 'node-web-audio-api';

globalThis.window = { AudioContext, webkitAudioContext: AudioContext };
globalThis.OfflineAudioContext = OfflineAudioContext;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;
const TAU = Math.PI * 2;
const SR = 44100;

const { detectBeats, decodeToMono44100, onsetEnvelope } = await import(src('objects/audio-analysis.js'));
const { beatGrid, AUDIO_SR, AUDIO_FFT } = await import(src('objects/audio-assets.js'));
const { unpackProject } = await import(src('project/project-file.js'));
const { base64ToBytes } = await import(src('export/crypto.js'));

// 合成点击轨：每拍一个 70Hz 衰减脉冲（可选叠噪声、可选起始偏移）
function clicks(bpm, seconds, offsetMs = 0, noise = 0) {
  const n = Math.round(seconds * SR);
  const s = new Float32Array(n);
  const step = (60 / bpm) * SR;
  for (let k = 0; ; k++) {
    const at = Math.round((offsetMs / 1000) * SR + k * step);
    if (at >= n) break;
    for (let i = 0; i < 3000 && at + i < n; i++) s[at + i] += Math.exp(-i / 400) * Math.sin((TAU * 70 * i) / SR) * 0.9;
  }
  if (noise > 0) {
    let seed = 12345;
    for (let i = 0; i < n; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; s[i] += ((seed / 0x7fffffff) * 2 - 1) * noise; }
  }
  return s;
}

// 证据里的包络就用探测自己那一份（onsetEnvelope），不另抄公式
const novelty = onsetEnvelope;

// 证据：
//  折叠 = 把起跳包络按拍周期折成 16 格（每格均值 / 最大格），拍位（第 0 格）应当是全拍最响处；
//  自相关 = 检测周期及其 1/2、2 倍处的自相关，与全 lag 范围的最大值比（真有拍才有这种谐波结构）。
function evidence(samples, bpm, offsetMs) {
  const env = novelty(samples);
  const period = (AUDIO_SR / AUDIO_FFT) * 60 / bpm;
  const phase = offsetMs / ((AUDIO_FFT / AUDIO_SR) * 1000);
  const bins = 16;
  const acc = new Float64Array(bins), cnt = new Float64Array(bins);
  for (let i = 0; i < env.length; i++) {
    let f = ((i - phase) / period) % 1;
    if (f < 0) f += 1;
    const b = Math.min(bins - 1, Math.floor(f * bins));
    acc[b] += env[i]; cnt[b]++;
  }
  let mx = 0;
  const prof = [];
  for (let b = 0; b < bins; b++) { const v = cnt[b] ? acc[b] / cnt[b] : 0; prof.push(v); if (v > mx) mx = v; }
  const rel = prof.map(v => (mx > 0 ? v / mx : 0));
  let sum = 0, n = 0, onSum = 0, onN = 0, offSum = 0, offN = 0;
  for (let i = 0; i < env.length; i++) { sum += env[i]; n++; }
  for (let x = phase; x < env.length; x += period) {
    const i = Math.floor(x), fr = x - i;
    if (i + 1 >= env.length) break;
    onSum += env[i] + (env[i + 1] - env[i]) * fr; onN++;
    const j = x + period / 2, jf = j - Math.floor(j);
    if (Math.floor(j) + 1 < env.length) { offSum += env[Math.floor(j)] + (env[Math.floor(j) + 1] - env[Math.floor(j)]) * jf; offN++; }
  }
  // 自相关（整数帧 lag）——只看结构，用不到高精度
  const maxLag = Math.ceil((AUDIO_SR / AUDIO_FFT) * 60 / 55);
  const acf = new Float64Array(maxLag + 1);
  for (let lag = 1; lag <= maxLag; lag++) {
    let s = 0; const m = env.length - lag;
    for (let t = 0; t < m; t++) s += env[t] * env[t + lag];
    acf[lag] = m > 0 ? s / m : 0;
  }
  let acfMax = 0;
  for (let lag = 2; lag <= maxLag - 1; lag++) if (acf[lag] > acfMax) acfMax = acf[lag];
  const at = (lag) => (acfMax > 0 ? acf[Math.round(lag)] / acfMax : 0);
  return {
    prof: rel.map(v => v.toFixed(2)).join(' '),
    beatVsMean: onSum / onN / (sum / n),
    onOff: offN ? (onSum / onN) / (offSum / offN) : 0,
    acfHarm: [at(period / 2), at(period), at(period * 2)].map(v => v.toFixed(2)).join(' / '),
    acfRel: at(period),
    beats: onN,
  };
}

console.log('=== 合成点击轨：探测值与真值差 ===');
let worst = 0;
for (const [bpm, sec, off, noise] of [[120, 20, 0, 0], [120, 20, 137, 0.05], [140, 20, 0, 0.05], [140, 10, 500, 0], [96, 20, 33, 0.02], [128, 30, 0, 0.1], [174, 20, 12, 0.02], [75, 20, 0, 0.02], [100, 20, 0, 0], [60, 40, 0, 0.02], [200, 20, 0, 0.02], [123.7, 25, 250, 0.03]]) {
  const s = clicks(bpm, sec, off, noise);
  const r = await detectBeats(s);
  const err = r.bpm ? r.bpm - bpm : NaN;
  if (r.bpm) worst = Math.max(worst, Math.abs(err));
  const beats = beatGrid(Math.round(s.length / SR * 1000), r.bpm, r.offsetMs);
  console.log(`  真值 ${String(bpm).padStart(6)} (${sec}s, off ${off}ms, 噪声 ${noise}) → bpm ${String(r.bpm).padStart(7)} 误差 ${Number.isNaN(err) ? '—' : err.toFixed(3).padStart(6)} offset ${String(r.offsetMs).padStart(5)}ms 拍点 ${beats.length}`);
}
console.log(`  合成点击轨最大误差 ${worst.toFixed(3)} BPM`);

console.log('=== 边界：应当报「未知」(bpm 0) ===');
const sine = (() => { const s = new Float32Array(SR * 10); for (let i = 0; i < s.length; i++) s[i] = 0.5 * Math.sin(TAU * 440 * i / SR); return s; })();
const chord = (() => { const s = new Float32Array(SR * 20); for (let i = 0; i < s.length; i++) s[i] = 0.4 * Math.sin(TAU * 220 * i / SR) + 0.3 * Math.sin(TAU * 330 * i / SR) + 0.2 * Math.sin(TAU * 440 * i / SR); return s; })();
const freeTempo = (() => {   // 自由速度：点击间隔在 0.3～0.8s 之间乱跳，没有固定拍
  const n = SR * 30, s = new Float32Array(n);
  let seed = 4242;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  let at = 0;
  while (at < n) {
    for (let i = 0; i < 2500 && at + i < n; i++) s[at + i] += Math.exp(-i / 400) * Math.sin(TAU * 70 * i / SR) * 0.9;
    at += Math.round(SR * (0.3 + rnd() * 0.5));
  }
  return s;
})();
for (const [name, s] of [['静音 10s', new Float32Array(SR * 10)], ['单次点击', clicks(120, 0.1)], ['0.3s', clicks(120, 0.3)], ['1.0s', clicks(120, 1.0)], ['2.0s', clicks(120, 2.0)], ['白噪声 10s', clicks(0, 10, 0, 0.5)], ['纯正弦 10s', sine], ['持续和弦 20s', chord]]) {
  const r = await detectBeats(s);
  console.log(`  ${name.padEnd(12)} → bpm ${r.bpm}${r.bpm === 0 ? '（未知）' : '  ← 不该有值'}`);
}
// 已知限制：散拍素材（拍距一直在变）自相关总能挑到某个最高峰，会给一个「平均」速度，
// 这类素材的 bpm/拍点表没有意义 —— 但也不会给 0 或假默认值糊过去。
{
  const r = await detectBeats(freeTempo);
  console.log(`  自由速度 30s   → bpm ${r.bpm}（已知限制：散拍素材会给「平均」速度，拍点表无意义）`);
}
// 合法但难缠的素材：点击叠在响亮的持续音上（底鼓 + 持续 pad），应当照常测出速度
{
  const base = clicks(120, 16);
  const mix = new Float32Array(base.length);
  for (let i = 0; i < mix.length; i++) mix[i] = (base[i] + 0.6 * Math.sin(TAU * 220 * i / SR)) / 2;
  const r = await detectBeats(mix);
  console.log(`  点击叠持续音 16s → bpm ${r.bpm}（真值 120，不该判未知）`);
}

console.log('=== 真实歌曲 ===');
for (const f of ['音频调用解析案例.pdraw', '示波器（示波器音乐冠军）.pdraw']) {
  const bytes = new Uint8Array(fs.readFileSync(path.join(root, 'cases', f)));
  const { doc, audio } = unpackProject(bytes);
  const a = doc.audios[0];
  if (!a) { console.log(`  ${f}: 工程里没有音频资产`); continue; }
  const samples = await decodeToMono44100(audio ? audio.get(a.id) : base64ToBytes(doc.audioData[a.name]));
  const t0 = Date.now();
  const r = await detectBeats(samples);
  const grid = beatGrid(a.durMs || Math.round(samples.length / SR * 1000), r.bpm, r.offsetMs);
  const ev = r.bpm ? evidence(samples, r.bpm, r.offsetMs) : null;
  console.log(`  ${f} / ${a.name}`);
  console.log(`    ${(samples.length / SR).toFixed(1)}s  存盘 bpm=${a.bpm} 拍点=${(a.beats || []).length}  →  探测 bpm ${r.bpm} offsetMs ${r.offsetMs} 拍点 ${grid.length}  用时 ${Date.now() - t0}ms`);
  if (ev) {
    console.log(`    折叠剖面(16 格，拍位在第 0 格): ${ev.prof}`);
    console.log(`    拍位起跳 ${ev.beatVsMean.toFixed(2)}× 全段均值，拍上/拍间 ${ev.onOff.toFixed(2)}×；自相关(1/2 拍 / 1 拍 / 2 拍，占全 lag 最大值的比) ${ev.acfHarm}；共 ${ev.beats} 拍`);
  }
}
