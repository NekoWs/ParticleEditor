// 构建「示波器原理演示（节选 55s）」工程：
//   primer.flac（192kHz/24bit）→ 前 55s → 192kHz 16bit WAV → 特征烘焙 → packProject 成 .pdraw。
// 为什么是节选：整曲 5:56 有 274MB，演示只要「前几秒竖线 + 17~24s 蝴蝶结」这几段，55s 足够。
// 为什么是 192kHz 16bit 无损 WAV：素材本来就是 192kHz，笔画是高频扫出来的，
//   降到 44.1k 或有损编码会把笔画糊掉（见成品工程 build-scope.mjs 的实测说明）。
// 用法：node .case-tmp/scope-demo/build-demo.mjs [--no-cut]
// 依赖：ffmpeg（路径见 FFMPEG）；node-web-audio-api 只用在特征分析那一步（离线预热，不进 package.json）。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AudioContext, OfflineAudioContext } from 'node-web-audio-api';

globalThis.window = { AudioContext, webkitAudioContext: AudioContext };
globalThis.OfflineAudioContext = OfflineAudioContext;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;
const here = path.join(root, '.case-tmp', 'scope-demo');
const SEC_DIR = path.join(here, 'sections');
const FLAC = path.join(root, '.case-tmp', 'scope', 'primer.flac');
const WAVOUT = path.join(SEC_DIR, 'excerpt-55s-192k.wav');
const OUT = path.join(root, 'cases', '示波器原理演示（节选55s）.pdraw');
const FFMPEG = 'C:\\Program Files\\FFmpeg\\bin\\ffmpeg.exe';
const SECONDS = 55;              // 节选长度（用户要求 45~60s：既要前几秒的竖线，也要 17~24s 的蝴蝶结）

const { decodeToMono44100, analyzeSamples, detectBeats } = await import(src('objects/audio-analysis.js'));
const { quantizeColumns, beatGrid, AUDIO_SR } = await import(src('objects/audio-assets.js'));
const { generateKeyPair, bytesToBase64 } = await import(src('export/crypto.js'));
const { parseProgram } = await import(src('script/script-lang.js'));
const { checkProjectVersion, parseProjectDoc } = await import(src('project/project-format.js'));
const { packProject, unpackProject } = await import(src('project/project-file.js'));
const { parseWav } = await import(src('objects/wav-pcm.js'));
const { FX, AUDIO_NAME } = await import(pathToFileURL(path.join(here, 'fx-demo.mjs')).href);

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
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-t', String(SECONDS), '-i', FLAC,
    '-ac', '2', '-ar', '192000', '-c:a', 'pcm_s16le', '-y', WAVOUT], { stdio: 'inherit' });
  console.log(`切出前 ${SECONDS}s → ${path.basename(WAVOUT)} ${(fs.statSync(WAVOUT).size / 1048576).toFixed(1)}MB (${Date.now() - t0}ms)`);
}
if (!fs.existsSync(WAVOUT)) throw new Error('缺少节选 ' + WAVOUT);

console.log('1/4 解码 + 特征烘焙（时间轴的波形/节拍显示要用）…');
const bytes = new Uint8Array(fs.readFileSync(WAVOUT));
const wav = parseWav(bytes);
const samples = await decodeToMono44100(bytes);
const asset = {
  id: 'aud1', name: AUDIO_NAME, fmt: 'wav', data: bytes,
  st: 0, durMs: Math.round((samples.length / AUDIO_SR) * 1000),
  hopCount: 0, bpm: 0, beatOffsetMs: 0, onsetMax: 1, beats: [],
  rms: null, peak: null, centroid: null, onset: null, rolloff: null, bands: null,
  vol: 1, speed: 1, pan: 0, fadeIn: 0, fadeOut: 0,
};
quantizeColumns(asset, await analyzeSamples(samples));
const beat = await detectBeats(samples);
asset.bpm = beat.bpm;
asset.beatOffsetMs = beat.offsetMs;
asset.beats = beatGrid(asset.durMs, asset.bpm, asset.beatOffsetMs);
asset.durMs = Math.round((wav.frames / wav.rate) * 1000);   // 用 WAV 自己的帧数，别让重采样误差改时长
console.log(`   ${asset.name}: ${(asset.durMs / 1000).toFixed(3)}s ${wav.channels}ch ${wav.rate}Hz hop ${asset.hopCount} bpm ${asset.bpm} 拍点 ${asset.beats.length}`);

console.log('2/4 脚本语法校验…');
for (const fx of FX) parseProgram(fx.source);

// 正视机位：+Z 方向正对 XY 平面 —— 示波器的 X/Y 就是屏幕的横竖
const FRONT_CAM = { id: 'cam1', name: '正视机位', pos: [0, 0, 12], target: [0, 0, 0], roll: 0, fov: 35 };

console.log('3/4 组装工程…');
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
};

console.log('4/4 打包（STORE-only zip：project.json + 音频原始条目）…');
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, packProject(project, [{ id: asset.id, name: asset.name, fmt: asset.fmt, data: asset.data }]));
const gate = checkProjectVersion(project);
const parsed = parseProjectDoc(project);
console.log(`写出 ${OUT}  ${(fs.statSync(OUT).size / 1048576).toFixed(1)}MB`);
console.log(`版本闸门 ${gate.code || 'ok v' + gate.version} | parseProjectDoc ${parsed.ok ? 'ok' : '✗ ' + parsed.reason}`);

// 回读一遍：确认容器里的音频条目、版本、函数对象数量都对得上（不是写完就算）
const back = unpackProject(new Uint8Array(fs.readFileSync(OUT)));
const a0 = (back.doc.audios || [])[0];
const wavBack = back.audio.get(a0.id);
const wb = parseWav(wavBack);
console.log(`回读：函数对象 ${back.doc.f.length} 个 / 音频 ${a0.name} ${(a0.durMs / 1000).toFixed(3)}s ` +
  `条目 ${(wavBack.length / 1048576).toFixed(1)}MB ${wb.channels}ch ${wb.rate}Hz ${wb.frames} 帧`);
if (wb.frames !== wav.frames || wb.rate !== wav.rate) throw new Error('回读的音频与源不一致');
