/* 输入修饰键与拖拽 id 集合：跨模块共享状态，读写必须一致。 */
import { describe, it, expect } from 'vitest';
import {
  shiftHeld, setShiftHeld, ctrlHeld, setCtrlHeld, snapHeld, getDragIds, setDragIds,
} from '../../src/viewport/input-state.js';

describe('修饰键状态', () => {
  it('初始值都是 false', () => {
    setShiftHeld(false);
    setCtrlHeld(false);
    expect(shiftHeld).toBe(false);
    expect(ctrlHeld).toBe(false);
  });

  it('setShiftHeld 读写一致', () => {
    setShiftHeld(true);
    expect(shiftHeld).toBe(true);
    setShiftHeld(false);
    expect(shiftHeld).toBe(false);
  });

  it('snapHeld 跟随 ctrlHeld', () => {
    setCtrlHeld(true);
    expect(ctrlHeld).toBe(true);
    expect(snapHeld()).toBe(true);
    setCtrlHeld(false);
    expect(snapHeld()).toBe(false);
  });
});

describe('拖拽 id 集合', () => {
  it('setDragIds 传入的数组按同一引用返回', () => {
    const ids = ['p0', 'p1'];
    setDragIds(ids);
    expect(getDragIds()).toBe(ids);
    expect(getDragIds()).toEqual(['p0', 'p1']);
  });

  it('setDragIds(null) 清空为 null', () => {
    setDragIds(['p0']);
    setDragIds(null);
    expect(getDragIds()).toBeNull();
  });
});