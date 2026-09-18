/* 编辑器 hash 必须与脚本运行时（=播放端）结果完全相同：播放端语言没有位运算符，只能依赖
 * hash(seed,salt)，一旦漂移所有脚本生成的粒子与预览就不一致且不报错。
 * 测法：拿真实脚本 VM 跑只调 hash 的脚本与 JS 实现逐个比较。 */
import { describe, it, expect } from 'vitest';

import { hash01, hashSalt, randAt, randAtS, randIntAt, HASH_LANES } from '../../src/script/rand.js';
import { parseProgram, createObjectState, runSetup, runTopLevel, runProcessFrame } from '../../src/script/script-lang.js';
import { compileEmitter } from '../../src/script/emit-compile.js';
import { defaultEmitter } from '../../src/script/emitters.js';

// 在真实脚本 VM 里求 hash(seed, salt) 的序列
function vmHash(pairs) {
  const lines = ['let gv = 0', 'let gi = 0', 'func process() {'];
  // 每次都把结果写进 gv，逐个取；用数组记录不方便（脚本数组与 JS 数组不同），
  // 所以一次只算一个：由 gi 选第几个样本。
  lines.push('  let n = 0');
  pairs.forEach(([seed, salt], idx) => {
    lines.push(`  ${idx === 0 ? 'if' : 'if'} (gi == ${idx}) { gv = hash(${seed}, ${salt}) }`);
  });
  lines.push('}');
  const program = parseProgram(lines.join('\n'));
  const objState = createObjectState(0);
  const env = { t: 0, duration: 1000, delta: 16, vars: {}, particles: [], spawn: () => null, get: () => null, print() {} };
  runTopLevel(program, objState, env);
  const out = [];
  for (let i = 0; i < pairs.length; i++) {
    objState.globals.set('gi', i);
    runProcessFrame(program, objState, env);
    out.push(objState.globals.get('gv'));
  }
  return out;
}

describe('hash 的 JS 实现与脚本运行时结果完全相同', () => {
  const cases = [];
  // 覆盖：0、正负、边界、以及「小种子 + 大 lane」这类真实用法
  for (const seed of [0, 1, 7, 38, -1, -2147483648, 2147483647, 123456]) {
    for (const salt of [0, 1, 2, 7, 8, 9, 15, 16, 100, -5, 2147483647, -2147483648]) {
      cases.push([seed, salt]);
    }
  }

  it(`${cases.length} 组 (seed, salt) 全部结果完全相同`, () => {
    const got = vmHash(cases);
    for (let i = 0; i < cases.length; i++) {
      const [seed, salt] = cases[i];
      const want = hash01(seed, salt);
      expect(got[i], `hash(${seed}, ${salt})`).toBeCloseTo(want, 12);
      expect(got[i], `hash(${seed}, ${salt}) 应完全相等`).toBe(want);
    }
  });

  it('返回值落在 [0,1)', () => {
    for (const [seed, salt] of cases) {
      const v = hash01(seed, salt);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('逐个点取值与运行时一致（randAt 走的是同一套 salt）', () => {
    const seed = 40;
    // 模拟「第 i 个点，第 1 条 lane」的实际写法
    const pairs = [];
    for (let i = 0; i < 16; i++) pairs.push([seed, hashSalt(i, 1)]);
    const got = vmHash(pairs);
    for (let i = 0; i < 16; i++) {
      expect(got[i], `第 ${i} 个点`).toBe(randAt(seed, i, 1));
    }
  });

  it('不同 lane 之间不相关（salt 步长必须 ≥ lane 数）', () => {
    // 步长 < lane 数时相邻点不同 lane 会撞同一值（曾经写 3 出过 bug）
    const seed = 5;
    const a = [];
    for (let i = 0; i < 64; i++) {
      for (let lane = 1; lane <= 4; lane++) a.push(hashSalt(i, lane));
    }
    expect(new Set(a).size, 'salt 有重复，lane 之间会撞').toBe(a.length);
    expect(HASH_LANES).toBeGreaterThanOrEqual(5);
  });

  it('randAtS 落在 [-1,1)，randIntAt 落在 [0,n)', () => {
    for (let i = 0; i < 200; i++) {
      const s = randAtS(9, i, 2);
      expect(s).toBeGreaterThanOrEqual(-1);
      expect(s).toBeLessThan(1);
      const k = randIntAt(9, i, 2, 12);
      expect(k).toBeGreaterThanOrEqual(0);
      expect(k).toBeLessThan(12);
      expect(Number.isInteger(k)).toBe(true);
    }
  });

  it('randIntAt 的 n 边界安全（n=1 时恒为 0，不越界）', () => {
    for (let i = 0; i < 50; i++) expect(randIntAt(3, i, 1, 1)).toBe(0);
    for (let i = 0; i < 50; i++) expect(randIntAt(3, i, 1, 0)).toBe(0);
  });

  it('同种子同序号 = 同结果', () => {
    for (let i = 0; i < 50; i++) {
      expect(randAt(7, i, 3)).toBe(randAt(7, i, 3));
    }
  });

  it('换种子结果不同（不是常量）', () => {
    let diff = 0;
    for (let i = 0; i < 50; i++) if (randAt(1, i, 3) !== randAt(2, i, 3)) diff++;
    expect(diff).toBeGreaterThan(45);
  });
});

/* 上面证明函数一致，这里证明用在真实特性（发射器初速）上也一致：
 * 生成程序里的随机与编辑器结果完全相同，否则预览与游戏内不一致。 */
describe('生成程序里的随机与编辑器结果完全相同（真实特性逐个比较）', () => {
  it('发射器初速：程序算出的速度 = 编辑器按 rand.js 算出的速度', () => {
    const seed = 7;
    const speed = 5;
    const em = {
      ...defaultEmitter('sphere'), place: 'hash', count: 6, radius: 3, seed,
      speed, speedJitter: 0, jitter: 0, scale: 1, glow: false, light: 0, life: -1, mode: 'all',
    };
    const src = compileEmitter(em, []).source;

    const program = parseProgram(src);
    const objState = createObjectState(seed);
    const particles = [];
    let serial = 0;
    const env = {
      t: 0, duration: 6000, delta: 16, vars: {}, particles,
      spawn(cfg) {
        const w = {
          index: serial++, pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0],
          scale: 1, glow: false, light: 0, life: -1,
          rotation: [0, 0, 0], billboard: true, spinSpace: 'local', alive: true, cf: {},
        };
        if (cfg && cfg.fields) {
          const g = (k) => cfg.fields.get(k);
          const vec = (v) => (v && v.t === 'vec3' ? [v.x, v.y, v.z] : v);
          if (g('velocity')) w.vel = vec(g('velocity'));
          if (g('position')) w.pos = vec(g('position'));
        }
        particles.push(w); return w;
      },
      get() { return null; }, print() {},
    };
    runTopLevel(program, objState, env);
    runSetup(program, objState, env);
    expect(particles.length).toBe(6);

    // 编辑器侧按同一套 lane 重算方向：theta=2、phi=3、r=1（见 emit-compile 的 LANE 表）
    const dirOf = (i) => {
      const a = randAt(seed, i, 2) * Math.PI * 2;
      const zz = randAt(seed, i, 3) * 2 - 1;
      const rr = Math.sqrt(Math.max(0, 1 - zz * zz));
      return [rr * Math.cos(a), zz, rr * Math.sin(a)];
    };
    for (let i = 0; i < 6; i++) {
      const d = dirOf(i);
      for (let k = 0; k < 3; k++) {
        expect(particles[i].vel[k], `粒子 ${i} 的第 ${k} 个速度分量`).toBeCloseTo(d[k] * speed, 6);
      }
    }
  });
});
