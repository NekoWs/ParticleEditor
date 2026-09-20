// 工程自检：容器内容、函数对象字节码编译、段-槽几何不变式（查错位一格这类几何 bug）。
//
// 用法：node tools/selfcheck.mjs [工程路径]
// 前置：仓库里有 cases/示波器示例.pdraw（cases/ 在 .gitignore 里，需要先用
//       .case-tmp/scope/build-example.mjs 生成）。缺工程时打印一句提示并正常退出。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

// 仓库根 = 本文件往上一级（tools/ → 根）；不用 cwd，在哪儿调都一样
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;
globalThis.window = { AudioContext, webkitAudioContext: AudioContext };

const FILE = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'cases', '示波器示例.pdraw');
if (!fs.existsSync(FILE)) {
  console.log(`没有找到工程文件：${FILE}`);
  console.log('先跑 node .case-tmp/scope/build-example.mjs 生成 cases/示波器示例.pdraw（需要 .case-tmp/scope/primer.flac 素材）。');
  process.exit(0);
}

const { setAssetWavPcm } = await import(src('objects/audio-pcm.js'));
const wavSampleMod = await import(src('objects/wav-pcm.js'));
const { parseWav } = wavSampleMod;
const { parseProgram, createObjectState, runTopLevel, runSetup, runProcessFrame, audioValue } =
  await import(src('script/script-lang.js'));
const { unpackProject } = await import(src('project/project-file.js'));
const { checkProjectVersion, parseProjectDoc } = await import(src('project/project-format.js'));
const { normalizeProject } = await import(src('effects/effect-model.js'));

const bytes = fs.readFileSync(FILE);
const { doc, audio } = unpackProject(new Uint8Array(bytes));
console.log(`文件 ${(bytes.length / 1048576).toFixed(2)}MB`);
console.log(`版本闸门 ${checkProjectVersion(doc).ok ? 'ok v' + doc.v : 'FAIL'}`);
console.log(`parseProjectDoc ${parseProjectDoc(doc).ok ? 'ok' : 'FAIL'} | normalizeProject ${normalizeProject(doc) ? 'ok' : 'FAIL'}`);
console.log(`函数对象 ${doc.f.length}：` + doc.f.map((f) => `${f.id}/${f.name}(${f.source.split('\n').length}行, ${Object.keys(f.vars).length}变量)`).join(' '));
const a0 = doc.audios[0];
console.log(`音频 ${a0.name} id=${a0.id} fmt=${a0.fmt} ${(a0.durMs / 1000).toFixed(2)}s hop=${a0.hopCount}`
  + ` bpm=${a0.bpm} 拍点=${(a0.beats || []).length} vol=${a0.vol} speed=${a0.speed} 条目字节=${audio.get(a0.id).length}`);
console.log(`工程段：p=${doc.p.length} t=${doc.t.length} tex=${doc.tex.length} effects=${doc.effects.length} cam=${doc.cam.length} loop=${doc.loop}`);

const wav = parseWav(audio.get(a0.id));
setAssetWavPcm(a0.id, audio.get(a0.id), wav);
const asset = {
  id: a0.id, name: a0.name, fmt: 'wav', st: 0, durMs: a0.durMs, channels: wav.channels, hopCount: a0.hopCount,
  bpm: 0, beatOffsetMs: 0, onsetMax: 1, beats: [], rms: null, peak: null, centroid: null, onset: null,
  rolloff: null, bands: null,
};

// 素材逐声道峰值：定 gain（固定偏转因数）用
{
  const { pcmSampleAt } = await import(src('objects/audio-pcm.js'));
  const entry = { wav: true, bytes: audio.get(a0.id), wavInfo: wav, rate: wav.rate, channelCount: wav.channels, frameCount: wav.frames };
  const pk = [0, 0];
  for (let ms = 0; ms < asset.durMs; ms += 50) {
    for (let ch = 0; ch < 2; ch++) {
      const v = Math.abs(pcmSampleAt(entry, ms, ch));
      if (v > pk[ch]) pk[ch] = v;
    }
  }
  console.log(`素材峰值 L=${pk[0].toFixed(4)} R=${pk[1].toFixed(4)}  →  gain=${(1 / Math.max(pk[0], pk[1])).toFixed(2)} 时峰值正好贴半高`);
}

// 只跑迹线，逐时刻核对「槽 i 的线段 = 采样 i-1 → i」
const trace = doc.f.find((f) => f.name === '迹线');
const vars = Object.fromEntries(Object.entries(trace.vars).map(([k, v]) => [k, v.b]));
const program = parseProgram(trace.source);
const objState = createObjectState(trace.seed);
const particles = [];
const spawn = () => {
  const w = {
    pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0], scale: 1, glow: false, light: 0, life: -1,
    rotation: [0, 0, 0], billboard: true, spinSpace: 'local', index: particles.length, cf: Object.create(null),
    alive: true, _spawnMs: 0, kill() { this.alive = false; },
  };
  particles.push(w);
  return w;
};
const env = {
  t: 0, st: 0, duration: 0, maxMs: 0, delta: 0, vars, particles, spawn,
  get: () => audioValue(asset, env.t, true, 1), fastMath: false, print: () => {}, view: { scale: 1, offset: [0, 0, 0] },
};
runTopLevel(program, objState, env);
runSetup(program, objState, env);
const n = objState.globals.get('n');
const w = objState.globals.get('w');
console.log(`环槽位 ${n}，一段 ${w.toFixed(7)}ms（= ${(w * wav.rate / 1000).toFixed(2)} 个采样），窗口 ${(n * w).toFixed(3)}ms，粒子 ${particles.length}`);

let clock = 0, prev = null;
const step = (target) => {
  while (clock < target) {
    const t = Math.min(target, clock + 6.25);
    env.t = t; env.delta = prev == null ? 0 : t - prev; prev = t; clock = t;
    runProcessFrame(program, objState, env);
  }
};
step(5000);
// 几何核对：以「槽 i 的段 = 采样 i-1 → 采样 i」为不变式，反推每个被画的槽 → 采样下标，
// 再与该槽存着的中点/方向/长度比。比在脚本外猜「哪一槽是哪一段」可靠。
const S = { wav: true, bytes: audio.get(a0.id), wavInfo: wav, rate: wav.rate, channelCount: wav.channels, frameCount: wav.frames };
step(5020);
const wn = objState.globals.get('wn');
const nDrw = Math.max(1, Math.min(4, objState.globals.get('nNew')));
console.log(`\n几何核对（t=${(clock / 1000).toFixed(4)}s，本帧画 ${objState.globals.get('nNew')} 段，写槽 wn=${wn}）：`);
let bad = 0;
for (let k = 1; k <= nDrw; k++) {
  const slot = (wn - k + n) % n;
  const p = particles[slot];
  const tEnd = objState.globals.get('nt') - k * w;
  const iEnd = Math.round((tEnd / 1000) * wav.rate);
  const sPrev = wavSampleAt(iEnd - Math.round((w / 1000) * wav.rate));
  const sCur = wavSampleAt(iEnd);
  const mx = (sPrev[0] + sCur[0]) / 2, my = (sPrev[1] + sCur[1]) / 2;
  const dx = sCur[0] - sPrev[0], dy = sCur[1] - sPrev[1];
  const len = Math.sqrt(dx * dx + dy * dy);
  const rot = Math.atan2(dy, dx) * 180 / Math.PI;
  const dPos = Math.hypot(p.pos[0] - mx, p.pos[1] - my);
  const dRot = Math.abs(p.rotation[2] - rot);
  const dLen = Math.abs(p.scale[0] * 0.2 - Math.max(len, vars.lineW / env.view.scale));
  const ok = dPos < 1e-6 && dRot < 0.05 && dLen < 1e-6;   // 阈值放到 float32 精度：1e-9 只是在比读回来的浮点尾数
  if (!ok) bad++;
  console.log(`  槽 ${String(slot).padStart(4)}：中点差 ${dPos.toExponential(1)}  角度差 ${dRot.toFixed(3)}°  `
    + `段长差 ${dLen.toExponential(1)}  采样下标 ${iEnd}  ${ok ? '✅' : '❌'}`);
}
console.log(`  线宽：scale[1]×0.2×viewScale = ${(particles[(wn - 1 + n) % n].scale[1] * 0.2 * env.view.scale).toFixed(5)} 世界单位（面板 lineW=${vars.lineW}）`);
console.log(`  追帧：最后读到的采样时刻 ${objState.globals.get('nt').toFixed(4)}ms，播放头 ${clock.toFixed(4)}ms，差 ${(objState.globals.get('nt') - clock).toFixed(4)}ms`);
console.log(bad === 0 ? '  → 段-槽对应关系正确（没有错位一格）' : `  → ${bad} 处错位`);

function wavSampleAt(frame) {
  const { wavSample } = wavSampleMod;
  return [wavSample(wav, S.bytes, frame, 0), wavSample(wav, S.bytes, frame, 1)];
}
