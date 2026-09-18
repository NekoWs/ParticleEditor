/* 时序曲线：数据模型、编译成表达式、以及「面板求值 == 生成程序求值」。 */
import { describe, it, expect } from 'vitest';

import { isCurve, curveValue, coerceCurve, defaultCurve, compileCurve, curveValueAt, CURVE_TYPES } from '../../src/script/curves.js';
import { compileEmitter } from '../../src/script/emit-compile.js';
import { parseProgram, createObjectState, runSetup, runTopLevel, runProcessFrame } from '../../src/script/script-lang.js';

// 跑一段以「把表达式写进全局变量 gv」收尾的脚本，返回各时刻的值。
// 注意：脚本里给未声明的名字赋值会抛 "undeclared variable"，所以必须先在顶层声明 gv。
function evalAtScript(script, times) {
  const program = parseProgram(script);
  const objState = createObjectState(0);
  const env = { t: 0, duration: 100000, vars: {}, particles: [], spawn: () => null, get: () => null, print() {} };
  runTopLevel(program, objState, env);
  const out = [];
  for (const t of times) {
    env.t = t;
    runProcessFrame(program, objState, env);
    out.push(objState.globals.get('gv'));
  }
  return out;
}

describe('曲线数据模型', () => {
  it('常量与数字互认', () => {
    expect(isCurve(3)).toBe(false);
    expect(isCurve({ type: 'keys', keys: [] })).toBe(true);
    expect(curveValue(3).v).toBe(3);
    expect(curveValue({ type: 'sine', periodMs: 100 }).type).toBe('sine');
  });

  it('四种类型都有默认值', () => {
    for (const t of CURVE_TYPES) {
      const c = defaultCurve(t);
      expect(c.type).toBe(t);
      expect(() => compileCurve(c)).not.toThrow();
    }
  });

  it('关键帧钳制：时间非负、排序、去重、少于两个时变成常量', () => {
    const c = coerceCurve({ type: 'keys', keys: [[500, 5], [-3, 9], [500, 7], [100, 1]] });
    expect(c.type).toBe('keys');
    expect(c.keys).toEqual([[0, 9, undefined], [100, 1, undefined], [500, 7, undefined]]);
    const one = coerceCurve({ type: 'keys', keys: [[10, 4]] });
    expect(one).toEqual({ type: 'const', v: 4 });
    expect(coerceCurve({ type: 'keys', keys: [] })).toEqual({ type: 'const', v: 0 });
  });

  it('正弦参数被钳制到合法范围', () => {
    const c = coerceCurve({ type: 'sine', base: 1, amp: 2, periodMs: 0, phase: 0.25 });
    expect(c.periodMs).toBe(1);   // 周期不可为 0
    expect(c.base).toBe(1);
  });
});

describe('曲线求值（编辑器侧）', () => {
  it('关键帧线性插值：段内线性、端点外取端点值', () => {
    const c = { type: 'keys', keys: [[0, 0], [1000, 2], [2000, 2]] };
    expect(curveValueAt(c, -500)).toBe(0);
    expect(curveValueAt(c, 0)).toBe(0);
    expect(curveValueAt(c, 500)).toBeCloseTo(1, 10);
    expect(curveValueAt(c, 1000)).toBe(2);
    expect(curveValueAt(c, 1500)).toBe(2);
    expect(curveValueAt(c, 99999)).toBe(2);
  });

  it('平滑曲线在段中点等于线性值、在四分之一点更慢', () => {
    const lin = { type: 'keys', keys: [[0, 0], [1000, 1]] };
    const sm = { type: 'smooth', keys: [[0, 0], [1000, 1]] };
    expect(curveValueAt(sm, 500)).toBeCloseTo(0.5, 10);
    expect(curveValueAt(sm, 250)).toBeLessThan(curveValueAt(lin, 250));
    expect(curveValueAt(sm, 750)).toBeGreaterThan(curveValueAt(lin, 750));
  });

  it('正弦按周期重复', () => {
    const c = { type: 'sine', base: 5, amp: 2, periodMs: 1000, phase: 0 };
    expect(curveValueAt(c, 0)).toBeCloseTo(5, 10);
    expect(curveValueAt(c, 250)).toBeCloseTo(7, 10);
    expect(curveValueAt(c, 500)).toBeCloseTo(5, 10);
    expect(curveValueAt(c, 1000)).toBeCloseTo(5, 10);
  });

  it('常量曲线就是常量', () => {
    expect(curveValueAt(3.5, 12345)).toBe(3.5);
    expect(curveValueAt({ type: 'const', v: -2 }, 999)).toBe(-2);
  });
});

describe('编译成表达式：与编辑器求值每个点都一致', () => {
  const cases = [
    ['常量', { type: 'const', v: 2.5 }],
    ['两段线性', { type: 'keys', keys: [[0, 0], [1000, 4], [3000, -2]] }],
    ['平滑', { type: 'smooth', keys: [[0, 1], [800, 3], [2500, 3]] }],
    ['正弦', { type: 'sine', base: 1, amp: 0.5, periodMs: 1200, phase: 0.1 }],
    ['单点退化', { type: 'keys', keys: [[100, 7]] }],
  ];
  const times = [0, 1, 250, 499, 500, 800, 1000, 1234, 2000, 2500, 5000];

  for (const [name, curve] of cases) {
    it(`${name}：表达式与 curveValueAt 一致（误差 < 1e-6）`, () => {
      const { pre, expr } = compileCurve(curve, 'this.time', null);
      const script = ['let gv = 0', 'func process() {', ...pre.map(s => '  ' + s), `  gv = ${expr}`, '}'].join('\n');
      const vals = evalAtScript(script, times);
      for (let i = 0; i < times.length; i++) {
        const want = curveValueAt(curve, times[i]);
        const got = vals[i];
        // 生成程序里的 π 只写 7 位小数，正弦类必然有微小差；1e-6 相对误差证明含义一致。
        const err = Math.abs(got - want) / Math.max(1, Math.abs(want));
        expect(err, `t=${times[i]} got=${got} want=${want}`).toBeLessThan(1e-6);
      }
    });
  }
});

describe('曲线用在行为参数上（端到端）', () => {
  it('振幅用曲线时，生成程序里循环外只求值一次', () => {
    const src = compileEmitter(
      { placement: 'grid', cols: 4, rows: 4, spanX: 4, spanZ: 4, life: -1 },
      [{ type: 'wave', params: { axis: 'y', amp: { type: 'keys', keys: [[0, 0.5], [2000, 2]] }, freq: 4, speed: 1 } }],
    ).source;
    expect(() => parseProgram(src)).not.toThrow();
    // 曲线求值提到循环外：process 里循环前应有 cv 赋值
    const proc = src.slice(src.indexOf('func process()'));
    const loopAt = proc.indexOf('for (const p of this.particles)');
    const cvAt = proc.indexOf('let cv');
    expect(cvAt).toBeGreaterThan(-1);
    expect(cvAt).toBeLessThan(loopAt);
  });

  it('速度曲线的取值与 curveValueAt 一致（逐个粒子比较）', () => {
    // spray 无状态：每帧 |velocity| 就是 speed 参数的值，可直接与 curveValueAt 逐个比较，不用反推。
    const ampCurve = { type: 'keys', keys: [[0, 1], [1000, 3], [2000, 1]] };
    const src = compileEmitter(
      { placement: 'point', count: 1, life: -1 },
      [{ type: 'spray', params: { speed: ampCurve, spread: 0 } }],
    ).source;
    expect(() => parseProgram(src)).not.toThrow();

    const program = parseProgram(src);
    const objState = createObjectState(0);
    const particles = [];
    const env = {
      t: 0, duration: 100000, delta: 16, vars: {}, particles,
      spawn(cfg) {
        const w = { pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0], scale: 1, glow: false, light: 0, life: -1, rotation: [0, 0, 0], billboard: true, spinSpace: 'local', alive: true, cf: {} };
        if (cfg && cfg.fields) {
          for (const [k, v] of cfg.fields) {
            if (k === 'scale') w.scale = v;
            else if (k === 'position') { const p = v; if (p && p.t === 'vec3') w.pos = [p.x, p.y, p.z]; }
            else if (k === 'velocity') { const p = v; if (p && p.t === 'vec3') w.vel = [p.x, p.y, p.z]; }
            else w.cf[k] = (v && v.t === 'vec3') ? [v.x, v.y, v.z] : v;
          }
        }
        particles.push(w); return w;
      },
      get: () => null, print() {},
    };
    runTopLevel(program, objState, env);
    runSetup(program, objState, env);
    for (const t of [250, 375, 500, 750, 1000, 1500]) {
      env.t = t;
      runProcessFrame(program, objState, env);
      const speed = Math.hypot(...particles[0].vel);
      const amp = curveValueAt(ampCurve, t);
      expect(speed, `t=${t} 速度大小`).toBeCloseTo(amp, 6);
    }
    expect(curveValueAt(ampCurve, 500)).toBeCloseTo(2, 10);
  });
});
