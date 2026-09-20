// 计时探针 2：逐个函数对象跑 30 帧，定位卡住的对象。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;
globalThis.window = { AudioContext, webkitAudioContext: AudioContext };

const doc = JSON.parse(fs.readFileSync(path.join(root, 'cases', '音频调用解析案例.pdraw'), 'utf8'));
const raw = Buffer.from(doc.audioData[doc.audios[0].name], 'base64');
const ac = new AudioContext();
const buf = await ac.decodeAudioData(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
const channels = [];
for (let c = 0; c < buf.numberOfChannels; c++) channels.push(buf.getChannelData(c));
const { setAssetPcm } = await import(src('objects/audio-pcm.js'));
setAssetPcm(doc.audios[0].id, channels, buf.sampleRate, buf);
const { parseProgram, createObjectState, runTopLevel, runSetup, runProcessFrame, audioValue } =
  await import(src('script/script-lang.js'));
const { applySpawnConfig } = await import(src('script/preview-runtime.js'));
const { FX } = await import(pathToFileURL(path.join(root, '.case-tmp/fx.mjs')).href);

const asset = { ...doc.audios[0], st: 0 };
for (const def of FX) {
  const t0 = Date.now();
  const program = parseProgram(def.source);
  const objState = createObjectState(def.seed | 0);
  const particles = [];
  const vars = {};
  for (const [k, v] of Object.entries(def.vars || {})) vars[k] = v;
  let serial = 0;
  const spawn = (config) => {
    const w = { pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0], scale: 1, glow: false, light: 0, life: -1, rotation: [0, 0, 0], billboard: true, spinSpace: 'local', index: serial++, cf: Object.create(null), alive: true, _spawnMs: 0, kill() {} };
    if (config != null) applySpawnConfig(w, config, { allowCustom: true });
    particles.push(w);
    return w;
  };
  const env = { t: 0, st: 0, duration: 0, maxMs: 0, delta: 0, vars, particles, spawn, get: () => audioValue(asset, env.t, true), fastMath: false, print: () => {} };
  runTopLevel(program, objState, env);
  runSetup(program, objState, env);
  console.log(def.id, 'setup 完成，粒子', particles.length, '用时', Date.now() - t0, 'ms');
  const t1 = Date.now();
  for (let f = 0; f < 30; f++) {
    env.t = 58000 - 500 + f * 16.7;
    env.delta = 16.7;
    runProcessFrame(program, objState, env);
  }
  console.log(def.id, '30 帧用时', Date.now() - t1, 'ms');
}
if (ac.close) ac.close();