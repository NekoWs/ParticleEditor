// 示波器工程的构建：整曲（不切）→ 96kHz OGG q10 → 编辑器的特征烘焙 → 拼成 .pdraw。
// 依赖（不进 package.json）：npm install --no-save node-web-audio-api，用后 npm prune。
// 用法：node .case-tmp/scope/build-scope.mjs [--no-cut]
//
// 为什么整曲是 192kHz 的 WAV：素材是 24bit/192kHz 的 FLAC，直接按原采样率、无损转成 PCM WAV
//   · 片尾署名是「高频扫出来的笔画」，44.1kHz + q6 会把笔画抹成糊块（带宽 + 有损双重损失）；
//     实测 q10 在 96k/192k 下笔画清楚，q6 不行，48k 无损也偏糊。
//   · 无损 WAV 96k 整曲 130MB（工程 JSON 里 base64 到 170MB+），编辑器打开吃力；
//     q10/96k 约 48MB，是「清楚」与「能打开」之间的平衡点。
//   · 编辑器解码采样率是 PCM_DECODE_RATE=96k（objects/audio-analysis.js），这段带宽能原样
//     送到 a.sampleAt；播放端按文件采样率解码，没有额外损失。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AudioContext, OfflineAudioContext } from 'node-web-audio-api';

globalThis.window = { AudioContext, webkitAudioContext: AudioContext };
globalThis.OfflineAudioContext = OfflineAudioContext;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;
const here = path.join(root, '.case-tmp', 'scope');
const SEC_DIR = path.join(here, 'sections');
const FLAC = path.join(here, 'primer.flac');
const WAVOUT = path.join(SEC_DIR, 'primer-96k.wav');
const OUT = path.join(root, 'cases', '示波器（示波器音乐冠军）.pdraw');
const FFMPEG = 'C:\\Program Files\\FFmpeg\\bin\\ffmpeg.exe';

const { decodeToMono44100, analyzeSamples, detectBeats } = await import(src('objects/audio-analysis.js'));
const { quantizeColumns, beatGrid, AUDIO_SR } = await import(src('objects/audio-assets.js'));
const { generateKeyPair, bytesToBase64 } = await import(src('export/crypto.js'));
const { parseProgram } = await import(src('script/script-lang.js'));
const { checkProjectVersion, parseProjectDoc } = await import(src('project/project-format.js'));
const { packProject, unpackProject } = await import(src('project/project-file.js'));
const { FX, SECTIONS, AUDIO_NAME } = await import(pathToFileURL(path.join(here, 'fx.mjs')).href);

const u16ToB64 = (arr) => {
  const b = new Uint8Array(arr.length * 2);
  const dv = new DataView(b.buffer);
  for (let i = 0; i < arr.length; i++) dv.setUint16(i * 2, arr[i], true);
  return bytesToBase64(b);
};
const r3 = (x) => Math.round(x * 1000) / 1000;

fs.mkdirSync(SEC_DIR, { recursive: true });

if (!process.argv.includes('--no-cut')) {
  if (!fs.existsSync(FLAC)) throw new Error('缺少素材 ' + FLAC);
  const t0 = Date.now();
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-i', FLAC,
    '-ac', '2', '-ar', '192000', '-c:a', 'pcm_s16le', '-y', WAVOUT], { stdio: 'inherit' });
  console.log(`整曲转码 → ${path.basename(WAVOUT)} ${(fs.statSync(WAVOUT).size / 1024 / 1024).toFixed(1)}MB (${Date.now() - t0}ms)`);
}
if (!fs.existsSync(WAVOUT)) throw new Error('缺少整曲 ' + WAVOUT);

console.log('1/3 解码 + 特征烘焙…');
const bytes = new Uint8Array(fs.readFileSync(WAVOUT));
const samples = await decodeToMono44100(bytes);
const asset = {
  id: 'aud1', name: AUDIO_NAME, fmt: 'wav', data: bytes,
  st: 0, durMs: Math.round((samples.length / AUDIO_SR) * 1000),
  hopCount: 0, bpm: 0, beatOffsetMs: 0, onsetMax: 1, beats: [],
  rms: null, peak: null, centroid: null, onset: null, rolloff: null, bands: null,
};
quantizeColumns(asset, await analyzeSamples(samples));
const beat = await detectBeats(samples);
asset.bpm = beat.bpm;
asset.beatOffsetMs = beat.offsetMs;
asset.beats = beatGrid(asset.durMs, asset.bpm, asset.beatOffsetMs);
console.log(`   ${asset.name}: ${(asset.durMs / 1000).toFixed(1)}s hop ${asset.hopCount} bpm ${asset.bpm} 拍点 ${asset.beats.length}`);

console.log('2/3 脚本语法校验…');
for (const fx of FX) parseProgram(fx.source);

// 正视机位：+Z 方向正对 XY 平面 —— 示波器的 X/Y 就是屏幕的横竖
const FRONT_CAM = { id: 'cam1', name: '正视机位', pos: [0, 0, 12], target: [0, 0, 0], roll: 0, fov: 35 };

console.log('3/3 组装工程…');
const key = await generateKeyPair();
const project = {
  v: 19,
  loop: true,
  g: {},
  p: [],
  t: [],
  f: FX.map((fx) => ({
    id: fx.id, name: fx.name, center: fx.center.slice(), source: fx.source, seed: fx.seed,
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
    id: asset.id, name: asset.name, fmt: asset.fmt, st: 0, durMs: asset.durMs, hopCount: asset.hopCount,
    bpm: r3(asset.bpm || 0), beatOffsetMs: r3(asset.beatOffsetMs || 0), onsetMax: r3(asset.onsetMax || 1),
    beats: (asset.beats || []).map((x) => Math.round(Number(x) || 0)),
    vol: 1, speed: 1, pan: 0, fadeIn: 0, fadeOut: 0,
    rms: u16ToB64(asset.rms), peak: u16ToB64(asset.peak), centroid: u16ToB64(asset.centroid),
    onset: bytesToBase64(asset.onset), rolloff: bytesToBase64(asset.rolloff), bands: bytesToBase64(asset.bands),
  }],
  audioData: { [asset.name]: bytesToBase64(asset.data) },
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
// 存成容器（zip：project.json + 音频原始条目），与编辑器存盘路径一致
fs.writeFileSync(OUT, packProject(project, [{ id: asset.id, name: asset.name, fmt: asset.fmt, data: asset.data }]));
console.log('写出:', OUT, (fs.statSync(OUT).size / 1024 / 1024).toFixed(1) + 'MB', '| 段落名:', SECTIONS.join(','));
const gate = checkProjectVersion(project);
const parsed = parseProjectDoc(project);
console.log('版本闸门:', gate.code || 'ok v' + gate.version, '| parseProjectDoc:', parsed.ok ? 'ok' : parsed.reason);
