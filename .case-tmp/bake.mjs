// 生成「音频调用解析」案例工程：用 node-web-audio-api 在 Node 里提供 Web Audio，
// 跑编辑器自己的 decodeToMono44100 → analyzeSamples → quantizeColumns → detectBeats 全链路，
// 把 Taishi - Strayer.ogg 烘焙进 .pdraw，再拼上三个函数对象 + 一个「正视机位」摄像机。
//
// 依赖（不进 package.json）：npm install --no-save node-web-audio-api，用后 npm prune 还原。
// 运行：node .case-tmp/bake.mjs
// 三个函数对象的定义在 .case-tmp/fx.mjs（与离线预览器 preview.mjs 共用，改效果只改那一份）。
//
// 特征量纲（本曲实测，脚本增益按它标定）：
//   a.loud     0.30..0.64（RMS，很平，不适合直接当波形）
//   a.peak     0.71..1.00（动态更大，波形用它）
//   a.onset    真谱通量：p50≈0.19 p90≈0.36 p99≈0.78 max≈1.61（不是 0..1；旧的时域整流差标定已作废）
//   a.centroid 20..112 谱峰序号（不是 Hz）
//   a.rolloff  12k..18k Hz
//   a.band(i)  0..0.18（0~7 号带能量充足，8 号以上基本是量化噪声）
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
// noinspection DuplicatedCode
import { fileURLToPath, pathToFileURL } from 'node:url';
// noinspection NpmUsedModulesInstalled
import { AudioContext, OfflineAudioContext } from 'node-web-audio-api';

globalThis.window = { AudioContext, webkitAudioContext: AudioContext };
globalThis.OfflineAudioContext = OfflineAudioContext;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;

const { decodeToMono44100, analyzeSamples, detectBeats } = await import(src('objects/audio-analysis.js'));
const { quantizeColumns, beatGrid, AUDIO_SR } = await import(src('objects/audio-assets.js'));
const { generateKeyPair, bytesToBase64 } = await import(src('export/crypto.js'));
const { parseProgram } = await import(src('script/script-lang.js'));
const { checkProjectVersion, parseProjectDoc } = await import(src('project/project-format.js'));
const { FX } = await import(pathToFileURL(path.join(root, '.case-tmp/fx.mjs')).href);

const OGG_PATH = path.join(os.homedir(), 'Downloads', 'Taishi - Strayer.ogg');
const OUT_PATH = path.join(root, 'cases', '音频调用解析案例.pdraw');
const ASSET = 'Taishi - Strayer';

// 与 io.js serializeAudioAsset 一致的列编码（u16/u8 小端 → base64）
function u16ToB64(arr) {
  const b = new Uint8Array(arr.length * 2);
  const dv = new DataView(b.buffer);
  for (let i = 0; i < arr.length; i++) dv.setUint16(i * 2, arr[i], true);
  return bytesToBase64(b);
}
function u8ToB64(arr) { return bytesToBase64(arr); }
const r3 = (x) => Math.round(x * 1000) / 1000;

const bytes = new Uint8Array(fs.readFileSync(OGG_PATH));
console.log('OGG 字节:', bytes.length);

console.log('1/4 解码（decodeToMono44100，Web Audio 同款路径）…');
const t0 = Date.now();
const samples = await decodeToMono44100(bytes);
console.log('   样本数:', samples.length, '≈', (samples.length / AUDIO_SR).toFixed(2) + 's', '用时', Date.now() - t0 + 'ms');

console.log('2/4 特征烘焙（analyzeSamples + quantizeColumns）…');
const asset = {
  id: 'aud1', name: ASSET, fmt: 'ogg', data: bytes,
  st: 0, durMs: Math.round((samples.length / AUDIO_SR) * 1000),
  hopCount: 0, bpm: 0, beatOffsetMs: 0, onsetMax: 1, beats: [],
  rms: null, peak: null, centroid: null, onset: null, rolloff: null, bands: null,
};
const cols = await analyzeSamples(samples);
quantizeColumns(asset, cols);
console.log('   hopCount:', asset.hopCount, 'durMs:', asset.durMs, 'onsetMax:', asset.onsetMax.toFixed(4));

console.log('3/4 BPM/首拍（detectBeats，自实现的纯 JS 探测）…');
const beat = await detectBeats(samples);
asset.bpm = beat.bpm;
asset.beatOffsetMs = beat.offsetMs;
asset.beats = beatGrid(asset.durMs, asset.bpm, asset.beatOffsetMs);
console.log('   bpm:', asset.bpm, 'offsetMs:', asset.beatOffsetMs, '拍点数:', asset.beats.length);

console.log('4/4 脚本语法校验 + 组装工程…');
for (const fx of FX) parseProgram(fx.source);

// 正视机位：站在 +Z 正对 XY 平面，点一下这个摄像机选项卡就是纯二维视图
const FRONT_CAM = { id: 'cam1', name: '正视机位', pos: [0, 0.4, 15], target: [0, 0.4, 0], roll: 0, fov: 40 };

const key = await generateKeyPair();
const project = {
  v: 19,
  loop: true,
  g: {},
  p: [],
  t: [],
  f: FX.map((fx) => ({
    id: fx.id, name: fx.name, center: fx.center.slice(), source: fx.source,
    seed: fx.seed,
    vars: Object.fromEntries(Object.entries(fx.vars).map(([k, v]) => [k, { b: v, kf: [] }])),
    duration: 0,
  })),
  tex: [],
  guv: {},
  effects: [],
  timeline: { blocks: [] },
  cam: [{
    id: FRONT_CAM.id, name: FRONT_CAM.name,
    pos: FRONT_CAM.pos.map(r3), target: FRONT_CAM.target.map(r3),
    roll: r3(FRONT_CAM.roll), fov: r3(FRONT_CAM.fov),
  }],
  key,
  audios: [{
    id: asset.id, name: asset.name, fmt: asset.fmt, st: asset.st || 0,
    durMs: asset.durMs, hopCount: asset.hopCount,
    bpm: r3(asset.bpm || 0), beatOffsetMs: r3(asset.beatOffsetMs || 0),
    onsetMax: r3(asset.onsetMax || 1),
    beats: (asset.beats || []).map((x) => Math.round(Number(x) || 0)),
    rms: u16ToB64(asset.rms), peak: u16ToB64(asset.peak), centroid: u16ToB64(asset.centroid),
    onset: u8ToB64(asset.onset), rolloff: u8ToB64(asset.rolloff), bands: u8ToB64(asset.bands),
  }],
  audioData: { [asset.name]: bytesToBase64(asset.data) },
};

fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(OUT_PATH, JSON.stringify(project));
console.log('写出:', OUT_PATH, (fs.statSync(OUT_PATH).size / 1024 / 1024).toFixed(1) + 'MB');

const gate = checkProjectVersion(project);
const parsed = parseProjectDoc(project);
console.log('版本闸门:', gate.code || 'ok v' + gate.version, '| parseProjectDoc:', parsed.ok ? 'ok' : parsed.reason);