// 探针二：同样是「每帧把每段的亮度重写一遍」，换几种循环写法看有没有便宜的路子。
// 用法：node .case-tmp/scope-demo/probe2.mjs
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;
globalThis.window = { AudioContext, webkitAudioContext: AudioContext };
globalThis.OfflineAudioContext = (await import('node-web-audio-api')).OfflineAudioContext;

const { parseProgram, createObjectState, runTopLevel, runSetup, runProcessFrame } =
  await import(src('script/script-lang.js'));
const { applySpawnConfig } = await import(src('script/preview-runtime.js'));

function makeFx(source, vars) {
  const program = parseProgram(source);
  const objState = createObjectState(1);
  const particles = [];
  let serial = 0;
  const spawn = (config) => {
    const w = {
      pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0], scale: 1, glow: false, light: 0, life: -1,
      rotation: [0, 0, 0], billboard: true, spinSpace: 'local', index: serial++,
      cf: Object.create(null), alive: true, _spawnMs: 0, kill() { this.alive = false; },
    };
    if (config != null) applySpawnConfig(w, config, { allowCustom: true });
    particles.push(w);
    return w;
  };
  const env = {
    t: 0, st: 0, duration: 0, maxMs: 0, delta: 6.25, vars, particles, spawn,
    get: () => { throw new Error('探针脚本不用音频'); },
    fastMath: false, print: () => {}, view: { scale: 1, offset: [0, 0, 0] },
  };
  runTopLevel(program, objState, env);
  runSetup(program, objState, env);
  return { program, objState, env, particles };
}

const bench = (label, source, vars, frames = 120) => {
  const r = makeFx(source, vars);
  for (let w = 0; w < 30; w++) { r.env.t = -100 + w; runProcessFrame(r.program, r.objState, r.env); }
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < frames; i++) {
    r.env.t = i * 6.25;
    runProcessFrame(r.program, r.objState, r.env);
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / frames;
  console.log(`  ${label.padEnd(44)} ${ms.toFixed(3)} ms/帧  ${(ms / vars.N * 1000).toFixed(0)} ns/段`);
  return ms;
};

const SRC = (setupExtra, procBody) => [
  'let decay = 0.999',
  'let ps = []',
  'let wt = []',
  'func setup() {',
  '  let i = 0',
  '  while (i < N) {',
  '    let p = this.spawn()',
  '    p.billboard = false',
  '    ps.push(p)',
  '    wt.push(1.0)',
  setupExtra,
  '    i = i + 1',
  '  }',
  '}',
  'func process() {',
  procBody,
  '}',
].join('\n');

const CASES = {
  '① this.particles[k].color = color(...)':
    SRC('', '  let k = 0\n  while (k < N) {\n    let w = wt[k] * decay\n    wt[k] = w\n    let p = this.particles[k]\n    p.color = color(0.30, 1.0, 0.50, w)\n    k = k + 1\n  }'),
  '② ps[k].color = color(...)（setup 缓存句柄）':
    SRC('', '  let k = 0\n  while (k < N) {\n    let w = wt[k] * decay\n    wt[k] = w\n    ps[k].color = color(0.30, 1.0, 0.50, w)\n    k = k + 1\n  }'),
  '③ for (const p of this.particles)':
    SRC('', '  let k = 0\n  for (const p of this.particles) {\n    let w = wt[k] * decay\n    wt[k] = w\n    p.color = color(0.30, 1.0, 0.50, w)\n    k = k + 1\n  }'),
  '④ for (const p of ps)（脚本数组）':
    SRC('', '  let k = 0\n  for (const p of ps) {\n    let w = wt[k] * decay\n    wt[k] = w\n    p.color = color(0.30, 1.0, 0.50, w)\n    k = k + 1\n  }'),
  '⑤ ps[k].color = [0.3,1.0,0.5,w]（数组字面量）':
    SRC('', '  let k = 0\n  while (k < N) {\n    let w = wt[k] * decay\n    wt[k] = w\n    ps[k].color = [0.30, 1.0, 0.50, w]\n    k = k + 1\n  }'),
  '⑥ ps[k].scale = w（只写标量，做对照）':
    SRC('', '  let k = 0\n  while (k < N) {\n    let w = wt[k] * decay\n    wt[k] = w\n    ps[k].scale = w\n    k = k + 1\n  }'),
  '⑦ 空转：只动 wt 数组（不碰粒子）':
    SRC('', '  let k = 0\n  let s = 0\n  while (k < N) {\n    let w = wt[k] * decay\n    wt[k] = w\n    s = s + w\n    k = k + 1\n  }\n  if (s > 1e30) { print(s) }'),
};

for (const N of [5000, 12000]) {
  console.log(`N = ${N}：`);
  for (const [label, source] of Object.entries(CASES)) bench(label, source, { N });
}
process.exit(0);
