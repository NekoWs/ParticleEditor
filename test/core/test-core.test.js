/* 核心逻辑快速检查：求值器 + 代码生成 + 变量时间轴 + 预设 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/ui/ui.js', () => ({ modalAlert: vi.fn() }));
vi.mock('../../src/state/undo.js', () => ({ pushUndo: vi.fn() }));
vi.mock('../../src/objects/animation.js', () => ({ rebuildPoints: vi.fn(), maxMs: vi.fn(() => 0) }));
vi.mock('../../src/ui/object-tree.js', () => ({ refreshParticleTree: vi.fn() }));
vi.mock('../../src/ui/fx-panel.js', () => ({ refreshFunctionPanel: vi.fn() }));

import { easeVal, varKfValue } from '../../src/script/easing.js';
import { evalExpression, evalExpressionValue } from '../../src/script/script-lang.js';
import { state, FUNCTION_PRESETS, EASING_NONE } from '../../src/state/constants.js';
import { buildEnv, applyPreset, rebuildFunctionObject, evaluateFxFrame, fxTerminalPush, fxTerminalClear, buildScriptSource } from '../../src/objects/generators.js';

beforeEach(() => {
  state.tracks = [];
  state.particles = [];
  state.functions = [];
  state.selected = new Set();
  state.selectedGroup = null;
  state.selectedFunction = null;
  state.time = 0;
});

describe('表达式求值器', () => {
  it('sin', () => expect(Math.abs(evalExpression('sin(PI/2)', { vars: {} }) - 1)).toBeLessThan(1e-9));
  it('vec comp', () => expect(evalExpression('vec(1,2,3).x', { vars: {} })).toBe(1));
  it('vec value shape', () => {
    const v = evalExpressionValue('vec(1,2,3)', { vars: {} });
    expect(v.t).toBe('vec3');
    expect(v.x).toBe(1);
  });
  it('rotateZ 方法', () => {
    const v = evalExpressionValue('vec(1,0,0).rotateZ(PI/2)', { vars: {} });
    expect(v.t).toBe('vec3');
    expect(Math.abs(v.y - 1)).toBeLessThan(1e-9);
  });
  it('matrix circle', () => {
    let ok = true;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const p = evalExpressionValue('vec(3,0,0).rotateZ(' + a + ')', { vars: {} });
      if (Math.abs(Math.hypot(p.x, p.y) - 3) > 1e-9) ok = false;
    }
    expect(ok).toBe(true);
  });
});

describe('缓动与变量关键帧', () => {
  it('easeVal LINEAR linear', () => {
    let lin = true;
    for (let i = 0; i <= 8; i++) if (Math.abs(easeVal(i / 8, 0) - i / 8) > 1e-9) lin = false;
    expect(lin).toBe(true);
  });
  it('var kf interp / clamp / b easing', () => {
    expect(Math.abs(varKfValue([[0, 0, 3], [10, 10, 3]], 5) - 5)).toBeLessThan(1e-9);
    expect(varKfValue([[0, 0, 3], [10, 10, 3]], 20)).toBe(10);
    expect(Math.abs(varKfValue([[0, 0, 3], [10, 10, 0]], 2.5) - 2.5)).toBeLessThan(1e-9);
  });
  it('easeVal NONE 阶跃', () => {
    expect(easeVal(0, EASING_NONE)).toBe(0);
    expect(easeVal(0.999, EASING_NONE)).toBe(0);
    expect(easeVal(1, EASING_NONE)).toBe(1);
    expect(easeVal(2, EASING_NONE)).toBe(1);
  });
  it('var kf NONE 保持到下一关键帧', () => {
    const kf = [[0, 1, EASING_NONE], [10, 2, EASING_NONE]];
    expect(varKfValue(kf, 0)).toBe(1);
    expect(varKfValue(kf, 9.999)).toBe(1);
    expect(varKfValue(kf, 10)).toBe(2);
    expect(varKfValue(kf, 20)).toBe(2);
  });
  it('buildEnv base+kf', () => {
    const env2 = buildEnv({ rr: { base: 5, kf: [[0, 1, 3], [10, 2, 3]] }, ss: { base: 6, kf: [] } }, { i: 0, n: 10, t: 5 });
    expect(Math.abs(env2.rr - 1.5)).toBeLessThan(1e-9);
    expect(env2.ss).toBe(6);
  });
  it('旧属性名不再保留，可作变量名', () => {
    const env2 = buildEnv({ x: { base: 1, kf: [] } }, { i: 0, n: 1, t: 0 });
    expect(env2.x).toBe(1);
  });
});

describe('函数对象预设', () => {
  it('sphere preset：setup spawn + process 计算球面位置', () => {
    const fx = { id: 'fx0', name: 't', center: [0, 4, 0], source: '', seed: 0, vars: {}, duration: 0, preset: null, params: null };
    applyPreset(fx, 'sphere');
    expect(fx.source.indexOf('this.spawn')).toBeGreaterThanOrEqual(0);
    expect(fx.source.indexOf('p.position')).toBeGreaterThanOrEqual(0);
    expect(fx.vars.rad && fx.vars.rad.base === 3 && Array.isArray(fx.vars.rad.kf)).toBe(true);
    expect(FUNCTION_PRESETS.sphere.params.length).toBe(1);
    rebuildFunctionObject(fx);
    evaluateFxFrame(fx, 0);
    expect(state.particles.length).toBe(200);
    const b = state.particles[0];
    expect(Math.abs(Math.hypot(b.pos[0], b.pos[1], b.pos[2]) - 3)).toBeLessThan(0.01);
  });
  it('cube preset：setup spawn 512 + process 计算角点', () => {
    const fx2 = { id: 'fx1', name: 'c', center: [0, 0, 0], source: '', seed: 0, vars: {}, duration: 0, preset: null, params: null };
    applyPreset(fx2, 'cube');
    rebuildFunctionObject(fx2);
    evaluateFxFrame(fx2, 0);
    expect(state.particles.length).toBe(512);
    expect(Math.abs(state.particles[0].pos[0] + 2)).toBeLessThan(0.01);
    expect(Math.abs(state.particles[0].pos[1] + 2)).toBeLessThan(0.01);
  });
});

describe('变量时间轴驱动', () => {
  it('var anim drives pos', () => {
    const fx3 = { id: 'fx2', name: 'anim', center: [0, 0, 0], source: 'func setup() { this.spawn(); }\nfunc process() { for (const p of this.particles) { p.position = [rad, 0, 0]; } }', seed: 0, vars: { rad: { base: 1, kf: [[0, 1, 3], [10, 2, 3]] } }, duration: 10, preset: null, params: null };
    expect(Math.abs(varKfValue(fx3.vars.rad.kf, 0) - 1)).toBeLessThan(1e-9);
    expect(Math.abs(varKfValue(fx3.vars.rad.kf, 10) - 2)).toBeLessThan(1e-9);
  });
  it('preset 不再产生 count / step 字段', () => {
    const fx4 = { id: 'fx3', name: 'te', center: [0, 0, 0], source: '', seed: 0, vars: {}, duration: 10, preset: null, params: null };
    applyPreset(fx4, 'torus');
    expect(fx4.count).toBeUndefined();
    expect(fx4.step).toBeUndefined();
    expect(fx4.source).toContain('this.spawn');
  });
});

describe('函数对象终端输出', () => {
  it('连续相同行合并为一条并递增 count，不同行/不同级别不合并', () => {
    const fx = {};
    fxTerminalPush(fx, 'hello', 'info');
    fxTerminalPush(fx, 'hello', 'info');
    fxTerminalPush(fx, 'world', 'info');
    fxTerminalPush(fx, 'boom', 'error');
    fxTerminalPush(fx, 'hello', 'info');
    expect(fx._terminal).toEqual([
      { kind: 'info', text: 'hello', count: 2 },
      { kind: 'info', text: 'world', count: 1 },
      { kind: 'error', text: 'boom', count: 1 },
      { kind: 'info', text: 'hello', count: 1 },
    ]);
  });

  it('print 文本按换行拆成多行并支持清空', () => {
    const fx = {};
    fxTerminalPush(fx, 'a\nb', 'info');
    expect(fx._terminal.map(e => e.text)).toEqual(['a', 'b']);
    fxTerminalClear(fx);
    expect(fx._terminal).toEqual([]);
  });

  it('每次写入与清空都推进 _terminalRev，供渲染端判断是否需要重建', () => {
    const fx = {};
    fxTerminalPush(fx, 'x', 'info');
    const r1 = fx._terminalRev;
    fxTerminalPush(fx, 'x', 'info'); // 合并仍算一次变化（count 递增）
    expect(fx._terminalRev).toBe(r1 + 1);
    fxTerminalClear(fx);
    expect(fx._terminalRev).toBe(r1 + 2);
  });

  it('播放期动态值持续输出时封顶，丢弃最旧的行', () => {
    const fx = {};
    for (let i = 0; i < 250; i++) fxTerminalPush(fx, String(i), 'info');
    expect(fx._terminal.length).toBe(200);
    expect(fx._terminal[0].text).toBe('50');
    expect(fx._terminal[199].text).toBe('249');
  });
});

describe('process 中 kill 派生粒子', () => {
  it('kill 后 state.particles 同步收缩，无 undefined 空洞（渲染遍历安全）', () => {
    const src = [
      'func setup() {',
      '  for (let i = 0; i < 200; i++) {',
      '    let p = this.spawn()',
      '    p.th = acos(1 - 2 * (p.index + 0.5) / 200)',
      '    p.ph = p.index * PI * (3 - sqrt(5))',
      '  }',
      '}',
      'func process() {',
      '  for (const p of this.particles) {',
      '    p.position = [rad * sin(p.th) * cos(p.ph), rad * cos(p.th), rad * sin(p.th) * sin(p.ph)]',
      '    if (p.position.y < 0) {',
      '      p.kill()',
      '    }',
      '  }',
      '}',
    ].join('\n');
    const fx = { id: 'fxK', name: 'kill', center: [0, 0, 0], source: src, seed: 0, vars: { rad: { base: 3, kf: [] } }, duration: 0, preset: null, params: null };
    rebuildFunctionObject(fx);
    expect(state.particles.length).toBe(200);
    evaluateFxFrame(fx, 0);
    const n = state.particles.length;
    expect(n).toBeLessThan(200);
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) {
      expect(state.particles[i]).toBeTruthy();
      expect(state.particles[i].pos[1]).toBeGreaterThanOrEqual(-1e-9);
    }
  });
});

describe('buildScriptSource 组装', () => {
  it('setup/process 函数体整体缩进一层，嵌套块再加一层', () => {
    const src = buildScriptSource(
      'p = this.spawn()\nfor (i = 0; i < 2; i++) {\n  p.position = [0, 0, 0]\n}',
      'p.position = [1, 0, 0]',
      '',
      '',
    );
    expect(src).toBe(
      'func setup() {\n  p = this.spawn()\n  for (i = 0; i < 2; i++) {\n    p.position = [0, 0, 0]\n  }\n}\n' +
      'func process() {\n  p.position = [1, 0, 0]\n}',
    );
  });
});