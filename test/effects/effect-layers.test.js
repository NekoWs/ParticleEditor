// 效果层 CRUD 单测：边界（至少一层、越界拒绝、上限）与顺序的含义（层序 = 导出序）。
import { describe, it, expect } from 'vitest';
import {
  addEmitterLayer, addScriptLayer, removeLayer, duplicateLayer, moveLayer, toggleLayer, soloLayer,
} from '../../src/effects/effect-layers.js';
import { defaultEffect, normalizeEffect, MAX_LAYERS, validateProject, blockingIssues } from '../../src/effects/effect-model.js';

const fx = () => normalizeEffect(defaultEffect('测试', 'fx1'));   // 一层：发射器

describe('多层：复制层', () => {
  it('紧接原层插入，曲线和嵌套参数独立', () => {
    const effect = fx();
    addScriptLayer(effect);
    const original = effect.layers[0];
    original.tracks = { 'emit.opacity': { kf: [[0, 1, 2]] } };
    original.name = '层'.repeat(64);
    expect(duplicateLayer(effect, 0, '副本')).toBe(1);
    const copy = effect.layers[1];
    expect(copy.name).toHaveLength(64);
    expect(copy.name.endsWith(' 副本')).toBe(true);
    expect(effect.layers[2].kind).toBe('script');
    copy.tracks['emit.opacity'].kf[0][1] = 0.4;
    copy.emit.count = 813;
    expect(original.tracks['emit.opacity'].kf).toEqual([[0, 1, 2]]);
    expect(original.emit.count).not.toBe(813);
  });

  it('拒绝越界和已满的效果，不改变顺序', () => {
    const effect = fx();
    expect(duplicateLayer(effect, -1, '副本')).toBeNull();
    expect(duplicateLayer(effect, 1, '副本')).toBeNull();
    expect(effect.layers).toHaveLength(1);
    effect.layers = Array(MAX_LAYERS).fill(effect.layers[0]);
    expect(duplicateLayer(effect, 0, '副本')).toBeNull();
    expect(effect.layers).toHaveLength(MAX_LAYERS);
  });
});

describe('多层：加层', () => {
  it('默认追加到末尾，名字自动编号，补齐默认值后仍合法', () => {
    const e = fx();
    const r = addEmitterLayer(e);
    expect(r.ok).toBe(true);
    expect(r.index).toBe(1);
    expect(e.layers.length).toBe(2);
    expect(e.layers[1].kind).toBe('emitter');
    expect(e.layers[1].name).toBe('层 2');
    expect(blockingIssues(validateProject({ effects: [e], timeline: { blocks: [] }, textures: [], meshes: [] }))).toEqual([]);
  });

  it('可以指定名字与插入位置', () => {
    const e = fx();
    addEmitterLayer(e, { name: '外圈', index: 0 });
    addEmitterLayer(e, { name: '内圈', index: 1 });
    expect(e.layers.map(l => l.name)).toEqual(['外圈', '内圈', '发射器']);
  });

  it('非法效果 / 超上限拒绝', () => {
    expect(addEmitterLayer(null).ok).toBe(false);
    expect(addEmitterLayer({ layers: null }).ok).toBe(false);
    const e = fx();
    e.layers = Array.from({ length: MAX_LAYERS }, () => defaultEffect().layers[0]);
    expect(addEmitterLayer(e).ok).toBe(false);
    expect(e.layers.length).toBe(MAX_LAYERS);
  });
});

describe('多层：加脚本层（阶段 4）', () => {
  it('默认是合法空 setup 脚本层，追加到末尾', () => {
    const e = fx();
    const r = addScriptLayer(e);
    expect(r.ok).toBe(true);
    expect(e.layers.length).toBe(2);
    expect(e.layers[1].kind).toBe('script');
    expect(e.layers[1].source.trim()).toBe('func setup() {\n}');
    expect(e.layers[1].vars).toEqual([]);
    expect(blockingIssues(validateProject({ effects: [e], timeline: { blocks: [] }, textures: [], meshes: [] }))).toEqual([]);
  });

  it('超上限 / 非法效果拒绝', () => {
    const e = fx();
    e.layers = Array.from({ length: MAX_LAYERS }, () => defaultEffect().layers[0]);
    expect(addScriptLayer(e).ok).toBe(false);
    expect(addScriptLayer(null).ok).toBe(false);
  });
});

describe('多层：删层', () => {
  it('删掉指定层，剩余层序不变', () => {
    const e = fx();
    addEmitterLayer(e, { name: 'B' });
    addEmitterLayer(e, { name: 'C' });
    const r = removeLayer(e, 1);
    expect(r.ok).toBe(true);
    expect(e.layers.map(l => l.name)).toEqual(['发射器', 'C']);
    expect(r.removed.name).toBe('B');
  });

  it('只剩一层时拒绝（效果必须有层，不该由 UI 造出非法状态）', () => {
    const e = fx();
    expect(removeLayer(e, 0).ok).toBe(false);
    expect(e.layers.length).toBe(1);
  });

  it('越界拒绝且不改动', () => {
    const e = fx();
    addEmitterLayer(e);
    expect(removeLayer(e, -1).ok).toBe(false);
    expect(removeLayer(e, 5).ok).toBe(false);
    expect(removeLayer(e, 1.5).ok).toBe(false);
    expect(e.layers.length).toBe(2);
  });
});

describe('多层：移动', () => {
  it('移动改层序（层序 = 导出/合成的顺序）', () => {
    const e = fx();
    addEmitterLayer(e, { name: 'B' });
    addEmitterLayer(e, { name: 'C' });
    expect(moveLayer(e, 0, 2).ok).toBe(true);
    expect(e.layers.map(l => l.name)).toEqual(['B', 'C', '发射器']);
    expect(moveLayer(e, 2, 0).ok).toBe(true);
    expect(e.layers.map(l => l.name)).toEqual(['发射器', 'B', 'C']);
  });

  it('同位置移动是 no-op；越界拒绝', () => {
    const e = fx();
    addEmitterLayer(e);
    expect(moveLayer(e, 1, 1).ok).toBe(true);
    expect(moveLayer(e, 0, 2).ok).toBe(false);
    expect(moveLayer(e, -1, 0).ok).toBe(false);
    expect(e.layers.map(l => l.name)).toEqual(['发射器', '层 2']);
  });
});

describe('多层：开关与独奏', () => {
  it('toggle 与 solo 都只动 enabled，不动顺序', () => {
    const e = fx();
    addEmitterLayer(e, { name: 'B' });
    expect(toggleLayer(e, 1, false).enabled).toBe(false);
    expect(e.layers[1].enabled).toBe(false);
    expect(toggleLayer(e, 1, true).enabled).toBe(true);
    soloLayer(e, 1);
    expect(e.layers.map(l => l.enabled)).toEqual([false, true]);
    expect(e.layers.map(l => l.name)).toEqual(['发射器', 'B']);
    expect(soloLayer(e, 0).ok).toBe(true);
    expect(e.layers.map(l => l.enabled)).toEqual([true, false]);
  });

  it('越界拒绝', () => {
    const e = fx();
    expect(toggleLayer(e, 5, true).ok).toBe(false);
    expect(soloLayer(e, -1).ok).toBe(false);
  });
});