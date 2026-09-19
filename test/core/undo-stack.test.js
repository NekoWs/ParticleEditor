/* 撤销栈操作：推栈 / 栈上限 / undo-redo 方向 / 空栈安全 / 快照克隆深度。 */
import { describe, it, expect, vi } from 'vitest';

// restore 会碰 UI 刷新函数：换成假模块（照搬 undo-snapshot 测试的 mock 方式）
vi.mock('../../src/objects/animation.js', () => ({ rebuildPoints: vi.fn() }));
vi.mock('../../src/ui/fx-panel.js', () => ({ refreshFunctionPanel: vi.fn(), updateLoopIndicator: vi.fn() }));
vi.mock('../../src/main.js', () => ({ refreshCameraTabs: vi.fn() }));

import { state } from '../../src/state/constants.js';
import {
  undoStack, redoStack, pushUndo, popUndo, undo, redo, cloneVars, cloneFunctions,
} from '../../src/state/undo.js';

// 快照会读全量字段：每个用例先清成最小空状态，并清空两个栈。
const blank = () => {
  state.name = '空工程';
  state.loop = false;
  state.particles = []; state.tracks = []; state.groups = {}; state.functions = [];
  state.textures = {}; state.groupUV = {}; state.groupSpinSpace = {}; state.groupRotSpace = {};
  state.cameras = []; state.texts = []; state.audios = []; state.tlEnabled = {};
  state.effects = []; state.timeline = { blocks: [] }; state.selectedEffectId = null;
  state.selected = new Set(); state.selectedGroup = null; state.selectedFunction = null;
  state.selectedCamera = null; state.selectedText = null; state.selectedAudio = null;
  state.activeCamera = null; state.expandedParticles = new Set(); state.expandedProps = new Set();
  state.assetLib = { v: 1, name: '资产库', author: '', items: [] };
  state.key = null;
  undoStack.length = 0;
  redoStack.length = 0;
};

function mkParticle() {
  return { id: 'p0', color: [1, 1, 1, 1], scale: [1, 1, 1], pos: [0, 0, 0], vel: [0, 0, 0], glow: false, lightLevel: 0, life: 10, st: 0, ent: 100 };
}

describe('pushUndo 栈操作', () => {
  it('推入一份深拷贝快照并清空 redo 栈', () => {
    blank();
    state.name = '工程甲';
    pushUndo();
    redoStack.push({ fake: true });
    pushUndo();

    expect(undoStack.length).toBe(2);
    expect(redoStack.length).toBe(0);
    expect(undoStack[1].name).toBe('工程甲');
    expect(undoStack[1].particles).not.toBe(state.particles);
  });

  it('栈上限 100：推 105 次后只剩最近 100 份，最早的被丢弃', () => {
    blank();
    for (let i = 0; i < 105; i++) {
      state.name = 'n' + i;
      pushUndo();
    }
    expect(undoStack.length).toBe(100);
    expect(undoStack[0].name).toBe('n5');
    expect(undoStack[99].name).toBe('n104');
  });

  it('popUndo 丢弃栈顶，空栈 pop 不抛错', () => {
    blank();
    state.name = '甲';
    pushUndo();
    state.name = '乙';
    pushUndo();
    popUndo();
    expect(undoStack.length).toBe(1);
    expect(undoStack[0].name).toBe('甲');
    popUndo();
    popUndo();
    expect(undoStack.length).toBe(0);
  });
});

describe('undo / redo', () => {
  it('undo 把当前状态压进 redo 再还原快照', () => {
    blank();
    state.name = '初始';
    state.particles = [mkParticle()];
    pushUndo();

    state.name = '改过';
    state.particles[0].pos[0] = 99;
    undo();

    expect(redoStack.length).toBe(1);
    expect(redoStack[0].name).toBe('改过');
    expect(redoStack[0].particles[0].pos[0]).toBe(99);
    expect(state.name).toBe('初始');
    expect(state.particles[0].pos[0]).toBe(0);
    expect(undoStack.length).toBe(0);
  });

  it('redo 反向：恢复 undo 之前的修改', () => {
    blank();
    state.name = '初始';
    state.particles = [mkParticle()];
    pushUndo();
    state.particles[0].pos[0] = 99;
    undo();
    redo();

    expect(state.particles[0].pos[0]).toBe(99);
    expect(redoStack.length).toBe(0);
    expect(undoStack.length).toBe(1);
  });

  it('空栈 undo / redo 无副作用', () => {
    blank();
    undo();
    redo();
    expect(undoStack.length).toBe(0);
    expect(redoStack.length).toBe(0);
    expect(state.name).toBe('空工程');
  });

  it('改 particles / tracks 后 undo 恢复推栈前字段', () => {
    blank();
    state.particles = [{ id: 'p0', color: [0.5, 0.5, 0.5, 1], scale: [1, 1, 1], pos: [1, 2, 3], vel: [0.1, 0.2, 0.3], glow: false, lightLevel: 0, life: 20, st: 0, ent: 200 }];
    state.tracks = [{ pr: 'pos.x', m: 'set', ids: ['p0'], kf: [[0, 1, 3], [100, 2, 0]] }];
    state.selected = new Set(['p0']);
    pushUndo();

    state.particles[0].pos[0] = 9;
    state.tracks[0].kf[0][1] = 50;
    state.tracks.push({ pr: 'scl', m: 'op', ids: ['p0'], kf: [] });
    state.selected.add('p1');
    undo();

    expect(state.particles).toEqual([
      { id: 'p0', color: [0.5, 0.5, 0.5, 1], scale: [1, 1, 1], pos: [1, 2, 3], vel: [0.1, 0.2, 0.3], glow: false, lightLevel: 0, life: 20, st: 0, ent: 200 },
    ]);
    expect(state.tracks).toEqual([{ pr: 'pos.x', m: 'set', ids: ['p0'], kf: [[0, 1, 3], [100, 2, 0]] }]);
    expect(state.selected).toEqual(new Set(['p0']));
  });
});

describe('cloneVars', () => {
  it('base 与 kf 深拷贝，非法 base 归 0，缺 kf 补空数组', () => {
    const src = {
      a: { base: 1.5, kf: [[0, 1, 3], [2, 4, 5]] },
      b: { base: NaN, kf: [] },
      c: { base: Infinity },
    };
    const out = cloneVars(src);

    expect(out.a.base).toBe(1.5);
    expect(out.a.kf).toEqual([[0, 1, 3], [2, 4, 5]]);
    expect(out.a.kf).not.toBe(src.a.kf);
    expect(out.a.kf[0]).not.toBe(src.a.kf[0]);
    expect(out.b.base).toBe(0);
    expect(out.c.base).toBe(0);
    expect(out.c.kf).toEqual([]);

    // 改原对象不影响克隆
    src.a.base = 7;
    src.a.kf[0][1] = 99;
    expect(out.a.base).toBe(1.5);
    expect(out.a.kf[0][1]).toBe(1);
  });

  it('keyName 决定字段名，空输入返回空对象', () => {
    const out = cloneVars({ v: { base: 2, kf: [[0, 1, 0]] } }, 'b');
    expect(out.v.b).toBe(2);
    expect(out.v.base).toBeUndefined();
    expect(cloneVars(null)).toEqual({});
    expect(cloneVars(undefined)).toEqual({});
  });
});

describe('cloneFunctions', () => {
  it('center / vars / params / ui 深拷贝，改克隆不影响原对象', () => {
    const src = [{
      id: 'fx0', name: '正弦', center: [1, 2, 3],
      vars: { amp: { base: 2, kf: [[0, 2, 3]] } },
      params: { freq: 2 }, ui: { name: '面板', items: [{ id: 1 }] },
    }];
    const out = cloneFunctions(src);

    expect(out).toHaveLength(1);
    expect(out[0].center).toEqual([1, 2, 3]);
    expect(out[0].center).not.toBe(src[0].center);
    expect(out[0].vars.amp.kf[0]).not.toBe(src[0].vars.amp.kf[0]);
    expect(out[0].params).not.toBe(src[0].params);
    expect(out[0].ui).not.toBe(src[0].ui);
    expect(out[0].ui.items[0]).not.toBe(src[0].ui.items[0]);

    out[0].center[0] = 9;
    out[0].vars.amp.kf[0][1] = 8;
    out[0].params.freq = 9;
    out[0].ui.items[0].id = 9;
    expect(src[0].center[0]).toBe(1);
    expect(src[0].vars.amp.kf[0][1]).toBe(2);
    expect(src[0].params.freq).toBe(2);
    expect(src[0].ui.items[0].id).toBe(1);
  });

  it('params / ui 为 null 或输入为空时安全', () => {
    const out = cloneFunctions([{ center: [0, 0, 0], vars: {}, params: null, ui: null }]);
    expect(out[0].params).toBeNull();
    expect(out[0].ui).toBeNull();
    expect(cloneFunctions()).toEqual([]);
  });
});