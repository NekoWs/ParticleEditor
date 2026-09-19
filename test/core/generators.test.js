/* 函数对象运行时：源码组装、程序缓存、变量环境、evaluateFxFrame 帧调度与粒子生命周期 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/ui/ui.js', () => ({ modalAlert: vi.fn() }));
vi.mock('../../src/state/undo.js', () => ({ pushUndo: vi.fn() }));
vi.mock('../../src/objects/animation.js', () => ({ rebuildPoints: vi.fn(), maxMs: vi.fn(() => 0) }));
vi.mock('../../src/ui/object-tree.js', () => ({ refreshParticleTree: vi.fn() }));
vi.mock('../../src/ui/fx-panel.js', () => ({ refreshFunctionPanel: vi.fn() }));

import { state } from '../../src/state/constants.js';
import { buildScriptSource, getProgram, varValueAt, buildEnv, evaluateFxFrame } from '../../src/objects/generators.js';

// 最小函数对象
const mkFx = (source, extra = {}) => ({
  id: 'fx0', name: 't', center: [0, 0, 0], source, seed: 0,
  vars: {}, duration: 0, st: 0, preset: null, params: null, ...extra,
});

beforeEach(() => {
  state.tracks = [];
  state.particles = [];
  state.functions = [];
  state.groups = {};
  state.texts = [];
  state.audios = [];
  state.selected = new Set();
  state.selectedGroup = null;
  state.selectedFunction = null;
  state.time = 0;
  state.playing = false;
  state.scrubbing = false;
});

describe('buildScriptSource 组装', () => {
  it('全空段返回空串', () => {
    expect(buildScriptSource('', '', '', '', '')).toBe('');
  });

  it('只有 process 段：包一层 func process(){}，函数体整体缩进', () => {
    expect(buildScriptSource('', 'p.position = [1, 0, 0]', '', '', '')).toBe(
      'func process() {\n  p.position = [1, 0, 0]\n}',
    );
  });

  it('单段（setup）同样包装并缩进', () => {
    expect(buildScriptSource('a = 1\nb = 2', '', '', '', '')).toBe(
      'func setup() {\n  a = 1\n  b = 2\n}',
    );
  });

  it('全段按 globals → funcs → setup → tick → process 顺序拼接', () => {
    const src = buildScriptSource('a = 1', 'p.kill()', 'c = c + 1', 'func helper() { return 1 }', 'let g = 2');
    expect(src).toBe([
      'let g = 2',
      'func helper() { return 1 }',
      'func setup() {',
      '  a = 1',
      '}',
      'func tick() {',
      '  c = c + 1',
      '}',
      'func process() {',
      '  p.kill()',
      '}',
    ].join('\n'));
  });

  it('纯空白段视为空，不产生 func 壳', () => {
    expect(buildScriptSource('  ', '\n', '', ' ', '')).toBe('');
  });
});

describe('getProgram 缓存', () => {
  it('源码未变不重新解析，返回同一 program；源码变了才换新', () => {
    const fx = mkFx('func setup() {}');
    const a = getProgram(fx);
    const b = getProgram(fx);
    expect(b).toBe(a);
    expect(fx._programSrc).toBe('func setup() {}');

    fx.source = 'func setup() { this.spawn(); }';
    const c = getProgram(fx);
    expect(c).not.toBe(a);
    expect(fx._programSrc).toBe(fx.source);
  });
});

describe('varValueAt / buildEnv', () => {
  it('有 kf 按时刻插值，无 kf 取 base，缺省 0', () => {
    const v = { base: 5, kf: [[0, 1, 3], [10, 2, 3]] };
    expect(varValueAt(v, 5)).toBeCloseTo(1.5, 9);
    expect(varValueAt(v, 20)).toBe(2);
    expect(varValueAt({ base: 6, kf: [] }, 20)).toBe(6);
    expect(varValueAt(null, 0)).toBe(0);
    expect(varValueAt({}, 0)).toBe(0);
  });

  it('buildEnv 拼 i/n/t 与变量值', () => {
    const env = buildEnv({ rr: { base: 5, kf: [[0, 1, 3], [10, 2, 3]] } }, { i: 0, n: 3, t: 5 });
    expect(env.i).toBe(0);
    expect(env.n).toBe(3);
    expect(env.t).toBe(5);
    expect(env.rr).toBeCloseTo(1.5, 9);
  });
});

describe('evaluateFxFrame 帧调度', () => {
  it('T<st：只跑 setup，process 不跑', () => {
    const fx = mkFx([
      'func setup() {',
      '  let p = this.spawn()',
      '  p.position = [7, 0, 0]',
      '}',
      'func process() {',
      '  for (const p of this.particles) { p.position = [this.time, 0, 0] }',
      '}',
    ].join('\n'), { st: 1000 });
    evaluateFxFrame(fx, 0);
    expect(state.particles.length).toBe(1);
    expect(state.particles[0].pos).toEqual([7, 0, 0]);
  });

  it('T>=st+duration：不再跑 process（保留上一次结果）', () => {
    const fx = mkFx([
      'func setup() { this.spawn() }',
      'func process() {',
      '  for (const p of this.particles) { p.position = [this.time, 0, 0] }',
      '}',
    ].join('\n'), { duration: 100 });
    evaluateFxFrame(fx, 50);
    expect(state.particles[0].pos[0]).toBe(50);
    evaluateFxFrame(fx, 200);
    expect(state.particles[0].pos[0]).toBe(50);
  });

  it('向后 seek：重建运行时从 0 重放，与一次性推进逐点一致（含移动/kill/tick 计数）', () => {
    const src = [
      'let count = 0',
      'func setup() {',
      '  for (let i = 0; i < 3; i++) { this.spawn() }',
      '}',
      'func tick() {',
      '  count = count + 1',
      '}',
      'func process() {',
      '  for (const p of this.particles) {',
      '    p.position = [count, p.index, this.time]',
      '    if (p.index == 0 && this.time >= 50) { p.kill() }',
      '  }',
      '}',
    ].join('\n');
    const a = mkFx(src, { id: 'fxA', seed: 7 });
    const b = mkFx(src, { id: 'fxB', seed: 7 });
    evaluateFxFrame(a, 0);
    evaluateFxFrame(a, 200);
    evaluateFxFrame(a, 120); // 向后 seek
    evaluateFxFrame(b, 120); // 一次性推进

    const snap = (fxId) => state.particles
      .filter(p => p.fx === fxId)
      .sort((x, y) => x._fxIdx - y._fxIdx)
      .map(p => p.pos);
    const sa = snap('fxA');
    const sb = snap('fxB');
    expect(sa).toEqual(sb);
    expect(sa.length).toBe(2); // index 0 被 process kill
    expect(sa[0][0]).toBe(3);  // tick 边界 0/50/100 共 3 次
    expect(sa[0][2]).toBe(120);
  });

  it('有限 life 的粒子按经过毫秒递减，到点即被移除', () => {
    const fx = mkFx([
      'func setup() {',
      '  let p = this.spawn()',
      '  p.life = 100',
      '  p.position = [5, 0, 0]',
      '}',
    ].join('\n'));
    evaluateFxFrame(fx, 50);
    expect(state.particles.length).toBe(1);
    expect(state.particles[0].life).toBe(50);
    evaluateFxFrame(fx, 120);
    expect(state.particles.length).toBe(0);
  });

  it('粒子数达到 MAX_FX_PARTICLES 时 setup 抛错并被记录', () => {
    const fx = mkFx([
      'func setup() {',
      '  for (let i = 0; i < 100001; i++) { this.spawn() }',
      '}',
    ].join('\n'), { id: 'fxCap' });
    evaluateFxFrame(fx, 0);
    expect(fx._error).toMatch(/limit/);
    expect(state.particles.length).toBe(100000);
  });

  it('process 里 this.delta 封顶 100ms', () => {
    const fx = mkFx([
      'func setup() { this.spawn() }',
      'func process() {',
      '  for (const p of this.particles) { p.position = [this.delta, 0, 0] }',
      '}',
    ].join('\n'));
    evaluateFxFrame(fx, 50);
    expect(state.particles[0].pos[0]).toBe(0); // 首次跑 process，delta 记 0
    evaluateFxFrame(fx, 1000);
    expect(state.particles[0].pos[0]).toBe(100); // 距上次 950ms，封顶 100
  });

  it('错误脚本 markFxError 只上报一次', () => {
    const fx = mkFx([
      'func setup() { this.spawn() }',
      'func process() {',
      '  for (const p of this.particles) { p.position = [this.time, 0, 0]; boom() }',
      '}',
    ].join('\n'));
    evaluateFxFrame(fx, 0);
    expect(fx._error).toBeTruthy();
    expect(fx._terminal.filter(l => l.kind === 'error').length).toBe(1);
    evaluateFxFrame(fx, 50);
    evaluateFxFrame(fx, 100);
    expect(fx._terminal.filter(l => l.kind === 'error').length).toBe(1); // 同错不重复上报
  });

  it('fx.billboard=false 时派生粒子一律非广告牌', () => {
    const src = 'func setup() { this.spawn() }';
    const off = mkFx(src, { id: 'fxOff', billboard: false });
    const on = mkFx(src, { id: 'fxOn', billboard: true });
    evaluateFxFrame(off, 0);
    evaluateFxFrame(on, 0);
    expect(state.particles.find(p => p.fx === 'fxOff').billboard).toBe(false);
    expect(state.particles.find(p => p.fx === 'fxOn').billboard).toBe(true);
  });
});