import { afterEach, describe, expect, it } from 'vitest';
import { getSoloLayer, setSoloLayer } from '../../src/state/solo-layer.js';

afterEach(() => setSoloLayer(null));

describe('效果层独显状态', () => {
  it('按对象跟随层排序，清除时保留工程数据', () => {
    const layer = { name: '同名层', enabled: true };
    const sibling = { ...layer };
    const state = { effects: [{ layers: [layer, sibling] }] };
    setSoloLayer(layer);
    expect(getSoloLayer(state)).toBe(layer);

    state.effects[0].layers.reverse();
    expect(getSoloLayer(state)).toBe(layer);
    setSoloLayer(null);
    expect(getSoloLayer(state)).toBeNull();
    expect(state.effects[0].layers[0]).toBe(sibling);
    expect(state.effects[0].layers[1]).toBe(layer);
    expect(state.effects[0].layers.every(l => l.enabled)).toBe(true);
  });

  it('禁用层不能独显，重新启用后不会恢复独显', () => {
    const layer = { enabled: false };
    const state = { effects: [{ layers: [layer] }] };
    setSoloLayer(layer);
    layer.enabled = true;
    expect(getSoloLayer(state)).toBeNull();

    setSoloLayer(layer);
    layer.enabled = false;
    expect(getSoloLayer(state)).toBeNull();
    layer.enabled = true;
    expect(getSoloLayer(state)).toBeNull();
  });

  it('删除层或用同样的工程数据重建时清除独显', () => {
    const layer = { name: '层', enabled: true };
    const state = { effects: [{ id: 'same', layers: [layer] }] };
    const saved = structuredClone(state.effects);
    setSoloLayer(layer);
    state.effects[0].layers.splice(0, 1);
    expect(getSoloLayer(state)).toBeNull();

    state.effects[0].layers.push(layer);
    setSoloLayer(layer);
    state.effects = saved;
    expect(getSoloLayer(state)).toBeNull();
  });
});
