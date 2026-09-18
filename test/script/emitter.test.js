/* Phase 1 检查的可自动执行版本：用发射器 + 行为照着做 38-wave-grid，与示例逐个粒子比较。 */
import { describe, it, expect } from 'vitest';

import { compileEmitter } from '../../src/script/emit-compile.js';
import { defaultEmitter, coerceEmitter, emitterCount, defaultBehavior, coerceBehavior, PLACEMENTS } from '../../src/script/emitters.js';
import { parseProgram, createObjectState, runSetup, runTopLevel, runProcessFrame } from '../../src/script/script-lang.js';

// 示例 38-wave-grid 的等效参考脚本。原示例用旧派生粒子写法（p.x / p.index / 裸 amp），
// v12 的 this.spawn() 模型不认，这里改写为居中坐标 u = (i%n)/(n−1) − 0.5，数学一致。
// 用 this.particles[i] 而非自定义字段传值：序号循环里现成，避免把「字段是否持久」混进检查。
const REFERENCE = `func setup() {
  let n = 50
  for (let i = 0; i < 2500; i++) {
    let p = this.spawn()
    p.position = [8 * ((i % n) / 49 - 0.5), 0, 8 * (floor(i / n) / 49 - 0.5)]
  }
}
func process() {
  let n = 50
  let t = this.time / 400
  for (let i = 0; i < 2500; i++) {
    let p = this.particles[i]
    let u = (i % n) / 49 - 0.5
    let v = floor(i / n) / 49 - 0.5
    let x = u
    let z = v
    let yy = 1.2 * sin(u * 4 + t) * cos(v * 4 - t * 0.8)
    p.position = [x * 8, yy, z * 8]
    p.color = [0.5 + 0.5 * sin(u * 4 + t), 0.5 + 0.5 * cos(v * 4 - t), 0.7 + 0.3 * sin(yy), 1]
  }
}`;

// 跑一段脚本，返回各时刻的粒子状态拷贝（world 对象自带 pos/color/scale，脚本经代理改）。
function runFrames(source, times) {
  const program = parseProgram(source);
  const objState = createObjectState(38);
  const particles = [];
  let serial = 0;
  const env = {
    t: 0,
    duration: 6000,
    vars: { amp: 1.2 },
    particles,
    spawn(config) {
      const w = {
        // index 是只读字段：参考脚本用它做网格索引
        index: serial++,
        pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0],
        scale: 1, glow: false, light: 0, life: -1,
        rotation: [0, 0, 0], billboard: true, spinSpace: 'local', alive: true,
      };
      // 与真运行时一致：把 spawn 配置应用到新粒子上（config.fields 是 Map）
      if (config && config.fields) {
        const g = (k) => config.fields.get(k);
        const vec = (v) => (v && v.t === 'vec3' ? [v.x, v.y, v.z] : v);
        if (g('position')) w.pos = vec(g('position'));
        if (g('color')) { const c = vec(g('color')); w.color = [c[0], c[1], c[2], c[3] != null ? c[3] : 1]; }
        if (g('scale') != null) w.scale = g('scale');
        if (g('glow') != null) w.glow = !!g('glow');
        if (g('light') != null) w.light = g('light');
        if (g('life') != null) w.life = g('life');
      }
      particles.push(w);
      return w;
    },
    get() { return null; },
    print() {},
  };
  runTopLevel(program, objState, env);
  runSetup(program, objState, env);
  const frames = [];
  for (const t of times) {
    env.t = t;
    if (program.process) runProcessFrame(program, objState, env);
    frames.push(particles.map(w => ({
      pos: [w.pos[0], w.pos[1], w.pos[2]],
      color: [w.color[0], w.color[1], w.color[2], w.color[3]],
      scale: w.scale,
    })));
  }
  return { program, particles, frames };
}

// 与参考脚本等效的发射器配置
const WAVE_SHAPE = {
  placement: 'grid', cols: 50, rows: 50, spanX: 8, spanZ: 8,
  count: 2500, scale: 1, glow: false, light: 0, life: -1, seed: 38,
};
const WAVE_BEHAVIORS = [
  { type: 'wave', params: { axis: 'y', amp: 1.2, freq: 4, speed: 1 } },
  // spectrum 带完整底色控制，B 底色 0.7 与参考脚本一致
  { type: 'spectrum', params: { baseR: 0.5, baseG: 0.5, baseB: 0.7, r: 0.5, g: 0.5, b: 0.3, spatial: 4, speed: 1 } },
];

describe('发射器参数', () => {
  it('默认值是合法的，且能按排布给出默认参数', () => {
    for (const p of PLACEMENTS) {
      const em = defaultEmitter(p);
      expect(em.placement).toBe(p);
      const c = coerceEmitter(em);
      expect(emitterCount(c)).toBeGreaterThan(0);
    }
  });

  it('钳制并取整；未知排布退回 grid', () => {
    const c = coerceEmitter({ placement: 'nope', cols: 3.7, spanX: -5, count: 0 });
    expect(c.placement).toBe('grid');
    expect(c.cols).toBe(4);
    expect(c.spanX).toBe(0);
    expect(c.count).toBe(1);
  });

  it('网格的点数是行 × 列', () => {
    expect(emitterCount(coerceEmitter({ placement: 'grid', cols: 50, rows: 50 }))).toBe(2500);
    expect(emitterCount(coerceEmitter({ placement: 'ring', count: 64 }))).toBe(64);
  });

  it('行为默认值与钳制', () => {
    const b = defaultBehavior('wave');
    expect(b.type).toBe('wave');
    expect(coerceBehavior(b).params.axis).toBe('y');
    const bad = coerceBehavior({ type: 'wave', params: { axis: 'q', amp: 999, freq: -1 } });
    expect(bad.params.axis).toBe('y');     // 非法枚举用默认值
    expect(bad.params.amp).toBe(64);       // 钳到上限
    expect(bad.params.freq).toBe(0);
    expect(coerceBehavior({ type: '不存在' })).toBe(null);
  });
});

describe('编译产物', () => {
  it('可解析、含 setup 与 process、不含 random', () => {
    const r = compileEmitter(WAVE_SHAPE, WAVE_BEHAVIORS);
    expect(r.ok).toBe(true);
    expect(r.source).toContain('func setup()');
    expect(r.source).toContain('func process()');
    expect(r.source).not.toMatch(/\brandom\s*\(/);
    expect(r.source).not.toMatch(/Math\./);
    expect(() => parseProgram(r.source)).not.toThrow();
  });

  it('没有行为时只出 setup', () => {
    const r = compileEmitter(WAVE_SHAPE, []);
    expect(r.source).toContain('func setup()');
    expect(r.source).not.toContain('func process()');
  });

  it('统计给出粒子数与排布', () => {
    const r = compileEmitter(WAVE_SHAPE, WAVE_BEHAVIORS);
    expect(r.stats.particles).toBe(2500);
    expect(r.stats.placement).toBe('grid');
    expect(r.stats.behaviors).toBe(WAVE_BEHAVIORS.length);
  });

  it('每种排布都能生成可解析的脚本', () => {
    for (const p of PLACEMENTS) {
      const r = compileEmitter({ ...defaultEmitter(p), count: 16, cols: 4, rows: 4, seed: 7 },
        [{ type: 'wave', params: { axis: 'y', amp: 1, freq: 1, speed: 0 } }]);
      expect(r.ok, p).toBe(true);
      expect(() => parseProgram(r.source), p).not.toThrow();
    }
  });
});

describe('照着示例做 38-wave-grid：逐个粒子比较', () => {
  const times = [0, 500, 1500, 3000];

  it('粒子数一致', () => {
    const ref = runFrames(REFERENCE, [0]);
    const mine = runFrames(compileEmitter(WAVE_SHAPE, WAVE_BEHAVIORS).source, [0]);
    expect(mine.particles.length).toBe(ref.particles.length);
    expect(mine.particles.length).toBe(2500);
  });

  it('初始网格位置与示例一致（逐个粒子比较）', () => {
    const ref = runFrames(REFERENCE, [0]);
    const mine = runFrames(compileEmitter(WAVE_SHAPE, WAVE_BEHAVIORS).source, [0]);
    for (let i = 0; i < ref.particles.length; i++) {
      // 两者铺网格用同一套坐标，初始位置应当完全相同
      expect(mine.particles[i].pos[0], `粒子 ${i} 的 X`).toBeCloseTo(ref.particles[i].pos[0], 6);
      expect(mine.particles[i].pos[1], `粒子 ${i} 的 Y`).toBeCloseTo(ref.particles[i].pos[1], 6);
      expect(mine.particles[i].pos[2], `粒子 ${i} 的 Z`).toBeCloseTo(ref.particles[i].pos[2], 6);
    }
  });

  it('每帧的位置与颜色都与示例一致（误差 < 1e-6）', () => {
    const ref = runFrames(REFERENCE, times);
    const mine = runFrames(compileEmitter(WAVE_SHAPE, WAVE_BEHAVIORS).source, times);
    expect(mine.frames.length).toBe(ref.frames.length);
    for (let f = 0; f < times.length; f++) {
      const R = ref.frames[f], M = mine.frames[f];
      expect(M.length).toBe(R.length);
      let maxPos = 0, maxCol = 0;
      for (let i = 0; i < R.length; i++) {
        for (let c = 0; c < 3; c++) maxPos = Math.max(maxPos, Math.abs(M[i].pos[c] - R[i].pos[c]));
        for (let c = 0; c < 3; c++) maxCol = Math.max(maxCol, Math.abs(M[i].color[c] - R[i].color[c]));
      }
      expect(maxPos, `t=${times[f]} 位置最大偏差`).toBeLessThan(1e-6);
      expect(maxCol, `t=${times[f]} 颜色最大偏差`).toBeLessThan(1e-6);
    }
  });
});

describe('层整体旋转（__layerRot）：绝对角度', () => {
  // 单个粒子便于断言：ring 排布 1 个点；process 逐帧增量执行、p.position 保留上一帧结果，
  // 旋转若按「绝对角度每帧再转一遍」会一圈圈累积（0→45° 转出几百度的实测 bug）。
  const shape = { placement: 'ring', count: 1, radius: 2, seed: 3 };
  const times = [];
  for (let t = 0; t <= 1000; t += 50) times.push(t);
  const rotY = (p, deg) => {
    const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    return [p[0] * c + p[2] * s, p[1], -p[0] * s + p[2] * c];
  };

  it('轨道 0→45°：逐帧累计后恰好 45°，不随帧数转圈', () => {
    const r = compileEmitter(shape, [], { tracks: { 'rot.y': { kf: [[0, 0], [1000, 45]] } } });
    expect(r.ok).toBe(true);
    const { frames } = runFrames(r.source, times);
    const p0 = frames[0][0].pos;
    const last = frames[frames.length - 1][0].pos;
    const want = rotY(p0, 45);
    for (let i = 0; i < 3; i++) expect(Math.abs(last[i] - want[i])).toBeLessThan(1e-4);
  });

  it('静态 rot 45°：第一帧转到位、之后每帧保持', () => {
    const base = runFrames(compileEmitter(shape, []).source, [0]).particles[0].pos;
    const want = rotY(base, 45);
    const r = compileEmitter(shape, [], { rot: [0, 45, 0] });
    expect(r.ok).toBe(true);
    const { frames } = runFrames(r.source, times);
    const first = frames[0][0].pos;
    const last = frames[frames.length - 1][0].pos;
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(first[i] - want[i])).toBeLessThan(1e-4);
      expect(Math.abs(last[i] - want[i])).toBeLessThan(1e-4);
    }
  });
});

describe('层位移（__offset）：绝对值', () => {
  // 单个粒子便于断言：grid 排布 1 个点。轨道值显示的是**绝对位移**，
  // 位移这条内部行为逐帧只加增量，首帧必须一次到位——首帧记 0 会把常量轨道整个吞掉。
  const shape = { placement: 'grid', cols: 1, rows: 1, spanX: 0, spanZ: 0, count: 1, scale: 1, life: -1, seed: 7 };
  const times = [];
  for (let t = 0; t <= 1500; t += 50) times.push(t);

  it('静态 offset 基值不建轨道也生效（面板/移动工具写的就是它）', () => {
    const r = compileEmitter(shape, [], { offset: [5, -2, 0] });
    expect(r.ok).toBe(true);
    const { frames } = runFrames(r.source, [0, 600]);
    for (const f of frames) {
      expect(f[0].pos[0]).toBeCloseTo(5, 6);
      expect(f[0].pos[1]).toBeCloseTo(-2, 6);
      expect(f[0].pos[2]).toBeCloseTo(0, 6);
    }
  });

  it('常量轨道 kf=[[0,5]]：首帧一次到位，之后保持 5', () => {
    const r = compileEmitter(shape, [], { tracks: { 'offset.x': { kf: [[0, 5]] } } });
    expect(r.ok).toBe(true);
    const { frames } = runFrames(r.source, [0, 600, 1200]);
    for (const f of frames) expect(f[0].pos[0]).toBeCloseTo(5, 6);
  });

  it('斜坡 0→5：逐帧累计后恰好等于绝对位移（不按相对首帧的增量）', () => {
    const r = compileEmitter(shape, [], { tracks: { 'offset.x': { kf: [[0, 0], [1000, 5]] } } });
    expect(r.ok).toBe(true);
    const { frames } = runFrames(r.source, [0, 600, 1000, 1500]);
    expect(frames[0][0].pos[0]).toBeCloseTo(0, 6);
    expect(frames[1][0].pos[0]).toBeCloseTo(3, 6);
    expect(frames[2][0].pos[0]).toBeCloseTo(5, 6);
    expect(frames[3][0].pos[0]).toBeCloseTo(5, 6);
  });
});
