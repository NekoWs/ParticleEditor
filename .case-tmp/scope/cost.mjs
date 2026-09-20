// 量一下光束脚本每帧的开销（点数 × 2 次 sampleAt + 逐粒子写值），决定点数预算能开到多大。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;
globalThis.window = { AudioContext, webkitAudioContext: AudioContext };
globalThis.OfflineAudioContext = (await import('node-web-audio-api')).OfflineAudioContext;
const { setAssetPcm } = await import(src('objects/audio-pcm.js'));
const { parseProgram, createObjectState, runTopLevel, runSetup, runProcessFrame, audioValue } = await import(src('script/script-lang.js'));
const { applySpawnConfig } = await import(src('script/preview-runtime.js'));
const { FX, AUDIO_NAME } = await import(pathToFileURL(path.join(root, '.case-tmp', 'scope', 'fx.mjs')).href);

const doc = JSON.parse(fs.readFileSync(path.join(root, 'cases', '示波器（示波器音乐冠军）.pdraw'), 'utf8'));
const a0 = doc.audios[0];
const raw = Buffer.from(doc.audioData[a0.name], 'base64');
const buf = await new AudioContext({ sampleRate: 96000 }).decodeAudioData(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
const chans = [];
for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c));
setAssetPcm(a0.id, chans, buf.sampleRate, buf);
const asset = { ...a0, channels: chans.length };

for (const pts of [4000, 8000, 16000, 24000]) {
  const def = FX.find((f) => f.id === 'fx1');
  const vars = { ...def.vars, points: pts };
  const program = parseProgram(def.source);
  const objState = createObjectState(def.seed | 0);
  const particles = [];
  const spawn = (cfg) => {
    const w = { pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0], scale: 1, glow: false, light: 0, life: -1, rotation: [0, 0, 0], billboard: true, spinSpace: 'local', index: particles.length, cf: Object.create(null), alive: true, _spawnMs: 0, kill() {} };
    if (cfg != null) applySpawnConfig(w, cfg, { allowCustom: true });
    particles.push(w);
    return w;
  };
  const env = { t: 0, st: 0, duration: 0, maxMs: 0, delta: 16.7, vars, particles, spawn, get: () => audioValue(asset, env.t, true, 1), fastMath: false, print: () => {} };
  runTopLevel(program, objState, env);
  runSetup(program, objState, env);
  // 预热 + 计时（在片尾署名那段，长窗最费）
  const times = [20000, 276000, 276500];
  let total = 0, n = 0;
  for (const target of times) {
    let t = target - 300;
    env.t = t; runProcessFrame(program, objState, env);
    while (t < target) { t = Math.min(target, t + 16.7); env.t = t; 
      const t0 = process.hrtime.bigint();
      runProcessFrame(program, objState, env);
      total += Number(process.hrtime.bigint() - t0) / 1e6; n++;
    }
  }
  console.log(`points=${pts}  粒子 ${particles.length}  每帧脚本 ${(total / n).toFixed(2)} ms（${n} 帧，含署名段）`);
}
process.exit(0);
