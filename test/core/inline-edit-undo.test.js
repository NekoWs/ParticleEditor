/* 时间轴行内输入「输入即时生效」的撤销合并：每次按键触发一次 editComponentValue，
 * 撤销靠 beginContinuous/endContinuous 合并成一步（TODO#2 补的回归测试）。 */
import { describe, it, expect, vi } from 'vitest';

// 与 test-uv 同思路：animation.js 的真实实现（animation-eval）可安全加载，rebuildPoints/maxMs 用桩。
vi.mock('../../src/objects/animation.js', async () => {
  const real = await import('../../src/objects/animation-eval.js');
  return { ...real, rebuildPoints: vi.fn(), maxMs: vi.fn(() => 0) };
});
// animation-eval 从 interaction.js 拿 rotateVector：给真实数学（Rodrigues），其余用桩。
vi.mock('../../src/viewport/interaction.js', () => ({
  rotateVector(v, axis, angle) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const dot = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2];
    return [
      v[0] * c + (axis[1] * v[2] - axis[2] * v[1]) * s + axis[0] * dot * (1 - c),
      v[1] * c + (axis[2] * v[0] - axis[0] * v[2]) * s + axis[1] * dot * (1 - c),
      v[2] * c + (axis[0] * v[1] - axis[1] * v[0]) * s + axis[2] * dot * (1 - c),
    ];
  },
  selectedGroupName: () => null,
}));
vi.mock('../../src/ui/object-tree.js', () => ({ groupCentroidValue: () => [0, 0, 0], ownerCentroidValue: () => [0, 0, 0], ownerCurrentCentroid: () => [0, 0, 0] }));
vi.mock('../../src/ui/fx-panel.js', () => ({ refreshFunctionPanel: vi.fn(), updateLoopIndicator: vi.fn() }));
vi.mock('../../src/main.js', () => ({ refreshCameraTabs: vi.fn() }));

import { state } from '../../src/state/constants.js';
import { beginContinuous, endContinuous, pushUndo, undo, redo, undoStack, redoStack } from '../../src/state/undo.js';
import { editComponentValue } from '../../src/objects/edit.js';

const oneParticle = () => {
  state.particles = [{ id: 'p0', pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0], scale: [1, 1, 1], glow: false, lightLevel: 0, life: -1, st: 0 }];
  state.tracks = [];
  state.groups = {};
  state.functions = [];
  state.time = 0;
};

describe('行内输入连续编辑的撤销合并', () => {
  it('会话内逐键 editComponentValue 不再逐条推栈：整段输入一步撤销回编辑前', () => {
    oneParticle();
    undoStack.length = 0;
    redoStack.length = 0;
    const tok = beginContinuous();          // 第一次按键：开会话（留底 = 编辑前状态）
    editComponentValue('p0', 'pos', 'x', 0, 1);
    editComponentValue('p0', 'pos', 'x', 0, 2);
    editComponentValue('p0', 'pos', 'x', 0, 3);
    endContinuous(tok);
    expect(undoStack.length).toBe(1);       // 整段输入只有一条留底
    expect(state.particles[0].pos[0]).toBe(3);
    undo();
    expect(state.particles[0].pos[0]).toBe(0);   // 一步回到编辑前
  });

  it('会话外的单次编辑仍各自推栈（一次编辑一步撤销）', () => {
    oneParticle();
    undoStack.length = 0;
    redoStack.length = 0;
    pushUndo();                              // 编辑前留底
    editComponentValue('p0', 'pos', 'x', 0, 5);
    expect(undoStack.length).toBe(2);
    undo();
    expect(state.particles[0].pos[0]).toBe(0);
  });

  it('同一控件连续两次输入会话：令牌在结束即作废，第二段有独立的留底', () => {
    oneParticle();
    undoStack.length = 0;
    redoStack.length = 0;
    let tok = beginContinuous();
    editComponentValue('p0', 'pos', 'x', 0, 1);
    endContinuous(tok);
    tok = beginContinuous(tok);              // 旧令牌已作废 → 重新开会话并留底
    editComponentValue('p0', 'pos', 'x', 0, 2);
    endContinuous(tok);
    expect(undoStack.length).toBe(2);
    undo();
    expect(state.particles[0].pos[0]).toBe(1);   // 先撤第二段
    undo();
    expect(state.particles[0].pos[0]).toBe(0);   // 再撤第一段
    redo();
    redo();
    expect(state.particles[0].pos[0]).toBe(2);
  });
});