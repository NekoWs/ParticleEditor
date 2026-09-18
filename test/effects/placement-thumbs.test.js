// 排布缩略图与排布切换单测：10 种点阵都合法且互不相同；切换排布保留同名参数。
import { describe, it, expect } from 'vitest';
import { THUMB_TYPES, placementThumbPoints } from '../../src/effects/placement-thumbs.js';
import { changePlacement } from '../../src/effects/effect-layers.js';
import { defaultEmitterLayer, PLACEMENT_TYPES } from '../../src/effects/effect-model.js';

describe('排布缩略图：点阵数据', () => {
  it('10 种排布都有点，坐标有限且在 [0,1] 内（含边距）', () => {
    for (const type of THUMB_TYPES) {
      const pts = placementThumbPoints(type);
      expect(pts.length, type).toBeGreaterThan(0);
      for (const [x, y] of pts) {
        expect(Number.isFinite(x), type + ' x').toBe(true);
        expect(Number.isFinite(y), type + ' y').toBe(true);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(1);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(1);
      }
    }
  });

  it('点序确定：同一类型两次结果一致（缩略图可复现）', () => {
    for (const type of THUMB_TYPES) {
      expect(placementThumbPoints(type)).toEqual(placementThumbPoints(type));
    }
  });

  it('缩略图类型与排布类型一致（画的就是能选的那些）', () => {
    expect(THUMB_TYPES).toEqual(PLACEMENT_TYPES);
  });

  it('十种排布的缩略图互不相同（认排布用，不能画成一样的形状）', () => {
    const seen = new Set();
    for (const type of THUMB_TYPES) {
      seen.add(JSON.stringify(placementThumbPoints(type, 16)));
    }
    expect(seen.size).toBe(THUMB_TYPES.length);
  });

  it('点数参数与非法值都安全', () => {
    expect(placementThumbPoints('grid', 9).length).toBe(9);
    expect(placementThumbPoints('ring', 0).length).toBeGreaterThan(0);
    expect(placementThumbPoints('ring', NaN).length).toBeGreaterThan(0);
    expect(placementThumbPoints('不存在').length).toBeGreaterThan(0);   // 未知类型保底给一个点
  });
});

describe('排布切换：保留同名参数', () => {
  it('环 → 圆盘：count/radius 保留，y 丢掉（圆盘没有 y）', () => {
    const layer = defaultEmitterLayer();          // ring，count 64 radius 2 y 0
    layer.placement.params.radius = 5;
    layer.placement.params.count = 100;
    const r = changePlacement(layer, 'disc');
    expect(r.ok).toBe(true);
    expect(layer.placement.type).toBe('disc');
    expect(layer.placement.params.radius).toBe(5);
    expect(layer.placement.params.count).toBe(100);
    expect(layer.placement.params.y).toBeUndefined();
  });

  it('圆盘 → 网格：count 丢掉（网格用 cols/rows），半径也不该出现', () => {
    const layer = defaultEmitterLayer();
    layer.placement = { type: 'disc', params: { count: 128, radius: 3 } };
    expect(changePlacement(layer, 'grid').ok).toBe(true);
    expect(layer.placement.type).toBe('grid');
    expect(layer.placement.params.cols).toBeGreaterThan(0);
    expect(layer.placement.params.count).toBeUndefined();
    expect(layer.placement.params.radius).toBeUndefined();
  });

  it('mesh 排布的参数也能切换（meshId 会留空待选）', () => {
    const layer = defaultEmitterLayer();
    const r = changePlacement(layer, 'mesh');
    expect(r.ok).toBe(true);
    expect(layer.placement).toEqual({ type: 'mesh', params: { meshId: '', mode: 'surface', count: 64 } });
  });

  it('未知类型 / 非发射器层拒绝且不改动', () => {
    const layer = defaultEmitterLayer();
    const before = JSON.stringify(layer.placement);
    expect(changePlacement(layer, '不存在').ok).toBe(false);
    expect(JSON.stringify(layer.placement)).toBe(before);
    expect(changePlacement({ kind: 'script' }, 'ring').ok).toBe(false);
  });
});