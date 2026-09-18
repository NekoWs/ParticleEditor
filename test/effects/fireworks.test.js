/* 发射方式与逐粒子随机：只留「一次铺满」，要保证三条硬规则：
 * 1. 生成程序只用播放端已有内建，不许出现 random()，随机一律走 hash(seed, salt)；
 * 2. 同种子两次编译、两次运行完全一致，换种子结果必须变；3. 数量轨道控制显隐真的生效（p.ix < count(t)）。 */
import { describe, it, expect } from 'vitest';

import { compileEmitter, trackToCurve } from '../../src/script/emit-compile.js';
import { defaultEmitter, coerceEmitter, EMIT_MODES } from '../../src/script/emitters.js';
import { parseProgram, createObjectState, runSetup, runTopLevel, runProcessFrame, runTick } from '../../src/script/script-lang.js';

// 与脚本 VM 一致的 spawn 假实现：配置里的 position 是 vec3 对象，其余是标量
function makeEnv(particles) {
  let serial = 0;
  return {
    t: 0, duration: 6000, delta: 16, vars: {}, particles,
    spawn(config) {
      const w = {
        index: serial++,
        pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0],
        scale: 1, glow: false, light: 0, life: -1,
        rotation: [0, 0, 0], billboard: true, spinSpace: 'local', alive: true, cf: {},
      };
      if (config && config.fields) {
        const g = (k) => config.fields.get(k);
        const vec = (v) => (v && v.t === 'vec3' ? [v.x, v.y, v.z] : v);
        if (g('position')) w.pos = vec(g('position'));
        if (g('velocity')) w.vel = vec(g('velocity'));
        if (g('scale') != null) w.scale = g('scale');
        if (g('glow') != null) w.glow = !!g('glow');
        if (g('light') != null) w.light = g('light');
        if (g('life') != null) w.life = g('life');
        // 未知字段走自定义字段表（行为里用 p.ix / p.dx 读回来）
        for (const [k, v] of config.fields) {
          if (!['position', 'velocity', 'scale', 'glow', 'light', 'life', 'color'].includes(k)) {
            w.cf[k] = (v && v.t === 'vec3') ? [v.x, v.y, v.z] : v;
          }
        }
      }
      particles.push(w);
      return w;
    },
    get() { return null; },
    print() {},
  };
}

function run(source, { ticks = [], frames = [], delta = 16 } = {}) {
  const program = parseProgram(source);
  const objState = createObjectState(7);
  const particles = [];
  const env = makeEnv(particles);
  env.delta = delta;
  runTopLevel(program, objState, env);
  if (program.setup) runSetup(program, objState, env);
  for (const t of ticks) {
    env.t = t;
    if (program.tick) runTick(program, objState, env);
  }
  for (const t of frames) {
    env.t = t;
    if (program.process) runProcessFrame(program, objState, env);
  }
  return { particles, env };
}

const FIREWORK = {
  ...defaultEmitter('sphere'),
  count: 64, radius: 3, seed: 7, speed: 9, speedJitter: 0.5, jitter: 0.2,
  scale: 1, scaleJitter: 0.4, life: 2200, lifeJitter: 0.3, glow: true,
};
const FIREWORK_BHV = [
  { type: 'spray', params: { speed: 8, spread: 0.3 } },
  { type: 'gravity', params: { g: -6 } },
  { type: 'drag', params: { factor: 0.4 } },
];

describe('发射方式', () => {
  it('只留一种发射方式：一次铺满（分批爆发/持续补粒已删）', () => {
    expect(EMIT_MODES).toEqual(['all']);
    const em = { ...defaultEmitter('grid'), mode: 'all' };
    expect(coerceEmitter(em).mode).toBe('all');
    expect(() => compileEmitter(em, [])).not.toThrow();
  });

  it('未知发射方式回退到 all（旧工程兼容）', () => {
    expect(coerceEmitter({ placement: 'grid', mode: 'bursts' }).mode).toBe('all');
    expect(coerceEmitter({ placement: 'grid', mode: '乱写' }).mode).toBe('all');
  });

  it('粒子总数 = 排布数量（预算检查读的就是这个数）', () => {
    const r = compileEmitter({ ...FIREWORK, count: 64 }, []);
    expect(r.stats.particles).toBe(64);
    expect(r.source).toContain('while (i < 64)');
  });

  it('数量轨道：n 取轨道最大值，显隐按均匀揭示序（sr·n < count(t)）控制', () => {
    const r = compileEmitter({ ...FIREWORK, count: 16 }, [], {
      tracks: { 'emit.count': { kf: [[0, 4], [1000, 16]] } },
    });
    expect(r.stats.particles).toBe(16);   // 轨道最大值 16
    expect(r.source).toContain('p.ix <');
    expect(r.source).toContain('p.sr');
    const { particles } = run(r.source, { frames: [0] });
    expect(particles.length).toBe(16);
    const visibleAt0 = particles.filter(p => p.scale > 0).length;
    const visibleAt800 = run(r.source, { frames: [0, 800] }).particles.filter(p => p.scale > 0).length;
    // 均匀揭示序按黄金分割小数选择，显隐数有 ±1 取整误差；
    // 800ms 时 count(t) = 4 + (16-4)*0.8 = 13.6 → 约 14 个可见（比 0ms 时多）
    expect(Math.abs(visibleAt0 - 4)).toBeLessThanOrEqual(1);
    expect(visibleAt800).toBeGreaterThan(visibleAt0);
    expect(Math.abs(visibleAt800 - 14)).toBeLessThanOrEqual(1);
  });

  it('环排布的数量轨道：任意 count(t) 下可见粒子恰好等距满铺（排布角 = i/count）', () => {
    const em = { ...defaultEmitter('ring'), count: 16, radius: 2, seed: 3 };
    const r = compileEmitter(em, [], {
      tracks: { 'emit.count': { kf: [[0, 4], [1000, 16]] } },
    });
    expect(r.stats.particles).toBe(16);
    expect(r.source).toContain('__evenRing');
    expect(r.source).toContain('__ringPrevC');
    const visibleAngles = (frames) => {
      const { particles } = run(r.source, { frames });
      const out = [];
      for (const p of particles) {
        if (p.scale > 0) out.push(Math.atan2(p.pos[0], p.pos[2]));
      }
      return out.sort((a, b) => a - b);
    };
    const expectEven = (angles) => {
      expect(angles.length).toBeGreaterThan(1);
      const k = angles.length;
      for (let i = 0; i < k; i++) {
        const a = angles[i];
        const b = angles[(i + 1) % k] + (i === k - 1 ? Math.PI * 2 : 0);
        // 与静态环同一观感：相邻间距都等于 2π/k
        expect(Math.abs(b - a - Math.PI * 2 / k)).toBeLessThan(1e-6);
      }
    };
    const at0 = visibleAngles([0]);
    const at800 = visibleAngles([0, 800]);
    const at1000 = visibleAngles([0, 1000]);
    expect(at0.length).toBe(4);
    expect(at800.length).toBe(13);      // count(800) = 13.6 → 取整 13
    expect(at1000.length).toBe(16);
    expectEven(at0);
    expectEven(at800);
    expectEven(at1000);
  });
});

describe('逐粒子随机：只用 hash，不用 random', () => {
  it('生成程序里不出现 random( 或 Math.', () => {
    const r = compileEmitter(FIREWORK, FIREWORK_BHV);
    expect(r.source).not.toMatch(/\brandom\s*\(/);
    expect(r.source).not.toMatch(/Math\./);
    expect(r.source).toContain('hash(');
  });

  it('同种子编译两次、运行两次，结果完全一致', () => {
    const a = compileEmitter(FIREWORK, FIREWORK_BHV).source;
    const b = compileEmitter(FIREWORK, FIREWORK_BHV).source;
    expect(a).toBe(b);
    const ra = run(a, { frames: [100, 900] });
    const rb = run(b, { frames: [100, 900] });
    expect(ra.particles.length).toBe(rb.particles.length);
    for (let i = 0; i < ra.particles.length; i++) {
      expect(ra.particles[i].pos).toEqual(rb.particles[i].pos);
      expect(ra.particles[i].vel).toEqual(rb.particles[i].vel);
      expect(ra.particles[i].scale).toBe(rb.particles[i].scale);
      expect(ra.particles[i].life).toBe(rb.particles[i].life);
    }
  });

  it('换种子后分布必须不一样（否则「随机」是假的）', () => {
    const r1 = run(compileEmitter({ ...FIREWORK, seed: 1 }, FIREWORK_BHV).source, { frames: [100] });
    const r2 = run(compileEmitter({ ...FIREWORK, seed: 2 }, FIREWORK_BHV).source, { frames: [100] });
    let diff = 0;
    for (let i = 0; i < r1.particles.length; i++) {
      if (Math.abs(r1.particles[i].pos[0] - r2.particles[i].pos[0]) > 1e-9) diff++;
    }
    expect(diff).toBeGreaterThan(r1.particles.length * 0.8);
  });

  it('逐粒子随机确实让粒子之间不同（不是整团一模一样的复制）', () => {
    const { particles } = run(compileEmitter(FIREWORK, []).source, { frames: [100] });
    const xs = new Set(particles.map(p => p.pos[0].toFixed(4)));
    expect(xs.size).toBeGreaterThan(particles.length * 0.5);
    const scales = new Set(particles.map(p => p.scale.toFixed(4)));
    expect(scales.size).toBeGreaterThan(particles.length * 0.5);
  });
});

describe('40-fireworks 形态：能跑、能动、有径向迸发（单次铺满 + 数量轨道替代分批爆发）', () => {
  const src = compileEmitter(FIREWORK, FIREWORK_BHV).source;

  it('可解析，且 setup/process 都在（tick 随分批爆发一起删了）', () => {
    expect(() => parseProgram(src)).not.toThrow();
    expect(src).toContain('func setup()');
    expect(src).toContain('func process()');
    expect(src).not.toContain('func tick()');
  });

  it('跑若干帧不抛错，且粒子被推离原点（径向迸发）', () => {
    const { particles } = run(src, { frames: [0, 100, 300] });
    expect(particles.length).toBe(64);
    let moved = 0;
    for (const p of particles) {
      if (Math.hypot(...p.pos) > 0.05) moved++;
    }
    expect(moved).toBeGreaterThan(32);
  });

  it('gravity 让 Y 速度随时间变小（往下拽）', () => {
    const g = compileEmitter({ ...defaultEmitter('point'), count: 4, seed: 5 },
      [{ type: 'gravity', params: { g: -10 } }]).source;
    const { particles } = run(g, { frames: [0, 200] });
    expect(particles[0].vel[1]).toBeLessThan(0);
  });

  it('drag 独立于 gravity：阻力衰减速度、重力只加加速度', () => {
    const s = compileEmitter({ ...defaultEmitter('point'), count: 2, seed: 5 },
      [{ type: 'drag', params: { factor: 0.5 } }]).source;
    expect(s).toContain('p.velocity.x * dk');
    expect(s).not.toContain('p.velocity.y +');
  });

  it('没有 NaN：所有粒子的位置、速度、缩放都是有限数', () => {
    const { particles } = run(src, { frames: [0, 200, 1000, 2000] });
    for (const p of particles) {
      for (const v of [...p.pos, ...p.vel, p.scale, p.life]) {
        expect(Number.isFinite(v)).toBe(true);
      }
    }
  });
});

describe('this.delta：按帧积分，与播放端保持一致', () => {
  it('process 里能读到调用方给的 delta，默认是 0', () => {
    const program = parseProgram(['let gv = 0', 'func process() {', '  gv = this.delta', '}'].join('\n'));
    const objState = createObjectState(0);
    const env = makeEnv([]);
    runTopLevel(program, objState, env);
    env.delta = 0;
    runProcessFrame(program, objState, env);
    expect(objState.globals.get('gv')).toBe(0);
    env.delta = 16.7;
    runProcessFrame(program, objState, env);
    expect(objState.globals.get('gv')).toBeCloseTo(16.7, 6);
  });

  it('tick 里同样能读到', () => {
    const program = parseProgram(['let gv = 0', 'func tick() {', '  gv = this.delta', '}'].join('\n'));
    const objState = createObjectState(0);
    const env = makeEnv([]);
    runTopLevel(program, objState, env);
    env.delta = 50;
    runTick(program, objState, env);
    expect(objState.globals.get('gv')).toBe(50);
  });

  it('首帧 dt 记 50ms（效果从 0 时刻就应用行为），之后按时间差线性推进', () => {
    const g = compileEmitter({ ...defaultEmitter('point'), count: 1, seed: 5 },
      [{ type: 'gravity', params: { g: -10 } }]).source;
    // 首帧 dt=50：vel = -10·50/1000 = -0.5
    const first = run(g, { frames: [0] }).particles[0].vel[1];
    expect(first).toBeCloseTo(-0.5, 9);
    // 之后两帧按 16ms 线性：dt=16 → 每帧 -0.16
    const a = run(g, { frames: [0, 16] }).particles[0].vel[1];
    const b = run(g, { frames: [0, 16, 32] }).particles[0].vel[1];
    const c = run(g, { frames: [0, 16, 48], delta: 32 }).particles[0].vel[1];
    expect(b - a).toBeCloseTo(-0.16, 9);
    expect((c - a) / (b - a)).toBeCloseTo(2, 9);   // 帧步长翻倍，增量翻倍
  });
});

describe('数量轨道曲线换算（trackToCurve）', () => {
  it('单帧 = 常量、多帧 = keys 曲线、空轨 = null', () => {
    expect(trackToCurve([[500, 7]])).toBe(7);
    expect(trackToCurve([[0, 1], [1000, 3]])).toEqual({ type: 'keys', keys: [[0, 1, undefined], [1000, 3, undefined]] });
    // 缓动位透传（右端点 key 的缓动控制本段形状）
    expect(trackToCurve([[0, 1], [1000, 3, 2]])).toEqual({ type: 'keys', keys: [[0, 1, undefined], [1000, 3, 2]] });
    expect(trackToCurve([])).toBeNull();
    expect(trackToCurve(null)).toBeNull();
    // 乱序帧自动排序、非法帧丢弃
    expect(trackToCurve([[1000, 3], [0, 1], ['x', 9]])).toEqual({ type: 'keys', keys: [[0, 1, undefined], [1000, 3, undefined]] });
  });
});