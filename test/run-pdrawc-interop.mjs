// 跨语言互操作验证（可重复运行）：编辑器端生成并签名 .pdrawc，Java 端独立验签+解析比对。
// 依赖本机 JDK（javac/java）；运行：npm run test:interop
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateKeyPair, signData } from '../src/export/crypto.js';
import { encodePdrawcUnsigned, assemblePdrawc, PDRAWC_VERSION } from '../src/export/pdrawc.js';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '.interop');
const javaSrc = join(outDir, 'PdrawcInterop.java');
if (!existsSync(javaSrc)) {
  console.error('缺少 Java 验证源 test/.interop/PdrawcInterop.java');
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });

// 固定样例覆盖当前容器的粒子、组、组 UV、函数对象、摄像机、文字、音频和轨道。
// Java 侧独立解析后逐项比较。函数对象是 spawn 模型（source 脚本 + seed），不再有 count/code。
const project = {
  loop: true,
  textures: { tex1: { width: 2, height: 2, data: new Uint8Array(16) } },
  particles: [
    {
      id: 'p0', color: [1, 0.5, 0, 1], scale: [2, 1, 1], glow: true, lightLevel: 10,
      pos: [1, 2, 3], vel: [0.1, 0.2, 0.3], st: 5, life: 20,
      ent: { p: 'fade', d: 5 },
      renderOptions: { alignVelocity: true, stretch: 1.25, softFade: 0.5, trailTicks: 12, trailSides: 6,
        trailStyle: { lingerTicks: 140, tailWidth: 0.25, headWidth: 1.5, tailColor: [1, 0.5, 0, 0], headColor: [0, 0.25, 1, 1] } },
      uv: { texture: 'tex1', mode: 'static', texSize: [16, 16], uvStart: [0, 0], uvSize: [8, 8], uvStep: [0, 0], fps: 1, maxFrame: 1, loop: true },
    },
    {
      id: 'p1', color: [1, 1, 1, 1], scale: [1, 1, 1], glow: false, lightLevel: 0,
      pos: [0, 0, 0], vel: [0, 0, 0], st: 0, life: -1, ent: null, uv: null,
    },
  ],
  groups: { g0: ['p0'] },
  groupUV: { g0: { texture: 'tex1', mode: 'fill', texSize: [16, 16], uvStart: [0, 0], uvSize: [16, 16], uvStep: [0, 0], fps: 1, maxFrame: 1, loop: true } },
  functions: [
    {
      id: 'fx0', center: [0, 0, 0], source: 'func setup() {\n}\nfunc process() {\n}', seed: 3, duration: 10, st: 0, ent: null, uv: null,
      blend: 'additive',
      renderOptions: { trailTicks: 18, trailStyle: { headWidth: 0, headColor: [0, 0, 0, 0],
        geometry: { twistDegrees: -360, maxLength: 8, hideHead: true, profile: { closed: false, points: [[-1, 0], [1, 0]] } } },
        sceneMaterial: { depthFade: 0.25, distortion: 12, dispersion: 0.5, refractionTint: 0.25, emission: 2 },
        model: 'particledrawing:builtin/cube' },
      vars: { amp: { base: 2, kf: [[0, 2, 3], [5, 4, [0.1, 0.2, 0.3, 0.4]]] } },
    },
  ],
  cameras: [{ id: 'cam1', name: 'Cam', pos: [0, 0, 5], target: [0, 0, 0], roll: 0, fov: 50 }],
  texts: [{
    id: 'txt1', name: 'T', text: 'A', font: 'Inter', fontSize: 16, weight: 'normal',
    color: [1, 1, 1, 1], italic: false, strokeColor: null, align: 'left',
    lineHeight: 1, letterSpacing: 0, st: 0, life: -1,
    chars: [{ index: 0, code: 65, pos: [0, 0, 0], size: [1, 1], particles: ['p0'] }],
  }],
  audios: [{
    id: 'aud1', name: 'a', fmt: 'wav', st: 0, durMs: 1000, hopCount: 0, bpm: 120, beatOffsetMs: 0, onsetMax: 1, beats: [], data: null,
    vol: 0.75, speed: 1.5, pan: -0.5, fadeIn: 120, fadeOut: 240,   // v18 播放属性
  }],
  tracks: [
    { pr: 'pos.x', m: 'set', ids: ['p0'], kf: [[0, 1, 3], [10, 2, 3]] },
    { pr: 'pos.x', m: 'op', ids: ['g:g0', 'f:fx0'], kf: [[0, 0, 3]] },
    { pr: 'vol', m: 'set', ids: ['a:aud1'], kf: [[0, 0.75, 3], [500, 1.5, 3]] },
  ],
};

const key = await generateKeyPair();
const state = { ...project, key };
const png = new Uint8Array([1, 2, 3, 4]);
const unsigned = await encodePdrawcUnsigned(state, name => (name === 'tex1' ? png : null));
const signature = await signData(key.private, unsigned);
const file = assemblePdrawc(unsigned, signature);
writeFileSync(join(outDir, 'pdrawc.bin'), file);

const expected = [
  `fileLength=${file.length}`,
  `version=${PDRAWC_VERSION}`,
  'loop=1',
  'texCount=1',
  'tex0Name=tex1',
  'tex0PngLen=4',
  'particleCount=2',
  'particle0render=31:1.25:0.5:12:6:31:140:0.25:1.5:[1.0, 0.5, 0.0, 0.0]:[0.0, 0.25, 1.0, 1.0]',
  'particle1render=0:0.0:0.0:0:0',
  'groupCount=1',
  'group0flags=3',
  'group0members=0',
  'groupUVCount=1',
  'fxCount=1',
  'fx0source=func setup() {\n}\nfunc process() {\n}',
  'fx0seed=3',
  'fx0blend=128',
  'fx0render=244:0.0:0.0:18:0:20:0:0.0:0.0:-:[0.0, 0.0, 0.0, 0.0]:[0.25, 12.0, 0.5, 0.25, 2.0]:particledrawing:builtin/cube:3:-360.0:8.0:[-1.0, 0.0, 1.0, 0.0]',
  'fx0varCount=1',
  'fx0var0name=amp',
  'fx0var0kfCount=2',
  'camCount=1',
  'cam0id=cam1',
  'textCount=1',
  'text0id=txt1',
  'text0charCount=1',
  'text0char0particles=0',
  'audioCount=1',
  'audio0id=aud1',
  'audio0fmt=1',
  'audio0vol=750',
  'audio0speed=1500',
  'audio0pan=-500',
  'audio0fadeIn=120',
  'audio0fadeOut=240',
  'trackCount=3',
  'track0pr=0',
  'track0mode=0',
  'track0idCount=1',
  'track0kfCount=2',
  'track1ref0kind=1',
  'track1ref1kind=2',
  'track2pr=26',
  'track2ref0kind=5',
  'track2idCount=1',
  'track2kfCount=2',
  'remaining=0',
];
writeFileSync(join(outDir, 'expected.txt'), expected.join('\n') + '\n');

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: process.cwd() });
  if (r.error) { console.error(`无法执行 ${cmd}:`, r.error.message); process.exit(1); }
  if (r.status !== 0) process.exit(r.status ?? 1);
};

run('javac', ['-d', outDir, javaSrc]);
run('java', ['-cp', outDir, 'PdrawcInterop', join(outDir, 'pdrawc.bin'), join(outDir, 'expected.txt')]);

// 清理生成物，保留 Java 验证源
for (const f of ['pdrawc.bin', 'expected.txt', 'PdrawcInterop.class', 'PdrawcInterop$ByteReader.class']) {
  rmSync(join(outDir, f), { force: true });
}
console.log('interop ok');
