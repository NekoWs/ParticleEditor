/* gizmo 布局常量表：数值、按工具的取值与公式一致性（scene 建几何 / interaction 点选共用这份唯一来源）。 */
import { describe, it, expect } from 'vitest';
import * as gizmo from '../../src/viewport/gizmo-layout.js';

// 全部数值导出：都应是有限正数
const NUM_CONSTS = [
  'GIZMO_SCREEN_SCALE', 'ARROW_SHAFT_LEN', 'ARROW_SHAFT_R', 'ARROW_HEAD_H', 'ARROW_HEAD_R',
  'ARROW_HEAD_AT_MOVE', 'ARROW_HEAD_AT_TRANSFORM', 'SCALE_CUBE_SIZE', 'SCALE_CUBE_AT',
  'SCALE_PLANE_SIZE', 'SCALE_PLANE_AT', 'FACE_SIZE', 'FACE_AT',
  'AXIS_HIT_PX', 'RING_HIT_PX', 'RING_RADIUS', 'RING_TUBE', 'VIEW_RING_RADIUS', 'VIEW_RING_TUBE',
];

describe('gizmo 常量表', () => {
  it('全部数值导出存在且为有限正数', () => {
    for (const name of NUM_CONSTS) {
      const v = gizmo[name];
      expect(typeof v, name).toBe('number');
      expect(Number.isFinite(v), name).toBe(true);
      expect(v > 0, name).toBe(true);
    }
  });
});

describe('arrowHeadAt 按工具取锥头位置', () => {
  it('transform 取专属位置 1.22，其余工具取移动位置', () => {
    expect(gizmo.arrowHeadAt('transform')).toBe(gizmo.ARROW_HEAD_AT_TRANSFORM);
    expect(gizmo.arrowHeadAt('transform')).toBe(1.22);
    expect(gizmo.arrowHeadAt('move')).toBe(gizmo.ARROW_HEAD_AT_MOVE);
    expect(gizmo.arrowHeadAt('move')).toBeCloseTo(0.98, 12);
    for (const tool of ['select', 'rotate', 'scale']) {
      expect(gizmo.arrowHeadAt(tool)).toBe(gizmo.ARROW_HEAD_AT_MOVE);
    }
  });
});

describe('ARROW_HIT_LEN 线段点击范围', () => {
  it('四个工具键值齐全且与注释标称一致', () => {
    expect(Object.keys(gizmo.ARROW_HIT_LEN)).toEqual(['move', 'rotate', 'scale', 'transform']);
    expect(gizmo.ARROW_HIT_LEN.move).toBeCloseTo(1.06, 12);
    expect(gizmo.ARROW_HIT_LEN.rotate).toBeCloseTo(1.06, 12);
    expect(gizmo.ARROW_HIT_LEN.scale).toBeCloseTo(0.955, 12);
    expect(gizmo.ARROW_HIT_LEN.transform).toBeCloseTo(1.3, 12);
  });
});

describe('SCALE_PLANE_AXES 面手柄轴向', () => {
  it('三个键各对应面内两轴', () => {
    expect(gizmo.SCALE_PLANE_AXES).toEqual({ XY: ['X', 'Y'], XZ: ['X', 'Z'], YZ: ['Y', 'Z'] });
  });
});

describe('内部公式一致性', () => {
  it('派生常量与源常量的关系成立', () => {
    expect(gizmo.ARROW_HEAD_AT_MOVE).toBe(gizmo.ARROW_SHAFT_LEN + gizmo.ARROW_HEAD_H / 2);
    expect(gizmo.SCALE_CUBE_AT).toBe(gizmo.ARROW_SHAFT_LEN);
    expect(gizmo.ARROW_HIT_LEN.move).toBe(gizmo.ARROW_HEAD_AT_MOVE + gizmo.ARROW_HEAD_H / 2);
    expect(gizmo.ARROW_HIT_LEN.scale).toBe(gizmo.SCALE_CUBE_AT + gizmo.SCALE_CUBE_SIZE / 2);
    expect(gizmo.ARROW_HIT_LEN.transform).toBe(gizmo.ARROW_HEAD_AT_TRANSFORM + gizmo.ARROW_HEAD_H / 2);
    // 白圈半径应小于外层视圈半径（两个圈同轴显示）
    expect(gizmo.RING_RADIUS).toBeLessThan(gizmo.VIEW_RING_RADIUS);
  });
});