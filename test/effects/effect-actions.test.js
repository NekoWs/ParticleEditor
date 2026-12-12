// 效果列表动作单测：插入模板/空白、id 不重复、删除、选中回退——都是数据层的事，不碰 DOM。
import { describe, it, expect } from 'vitest';
import {
  nextEffectId, insertEffectFromTemplate, insertBlankEffect, removeEffect,
  selectEffect, activeEffect, templateParamDefaults,
} from '../../src/effects/effect-actions.js';
import { validateProject, blockingIssues } from '../../src/effects/effect-model.js';

const project = (effects = []) => ({ effects, timeline: { blocks: [] }, textures: [], meshes: [] });

describe('效果列表：id', () => {
  it('挑没被占用的 id', () => {
    expect(nextEffectId([])).toBe('fx1');
    expect(nextEffectId([{ id: 'fx1' }])).toBe('fx2');
    expect(nextEffectId([{ id: 'fx1' }, { id: 'fx3' }])).toBe('fx2');
    expect(nextEffectId([{ id: 'a' }, { id: 'b' }])).toBe('fx1');
  });

  it('空列表/非法列表都给出可用 id（不返回 undefined）', () => {
    expect(typeof nextEffectId(null)).toBe('string');
    expect(nextEffectId(null).length).toBeGreaterThan(0);
  });
});

describe('效果列表：插入模板', () => {
  it('插入魔法阵：列表加一条、id 唯一、校验无 error、默认参数已填好', () => {
    const p = project();
    const r = insertEffectFromTemplate(p.effects, 'magic-circle');
    expect(r.ok).toBe(true);
    expect(p.effects.length).toBe(1);
    expect(r.effect.id).toBe('fx1');
    expect(r.effect.name).toBe('魔法阵');
    expect(r.effect.layers[0].placement.type).toBe('ring');
    expect(r.effect.layers[0].placement.params.radius).toBe(2);
    expect(blockingIssues(validateProject(p))).toEqual([]);
  });

  it('连插两次：id 不重复，两条都在', () => {
    const p = project();
    insertEffectFromTemplate(p.effects, 'magic-circle');
    insertEffectFromTemplate(p.effects, 'shield');
    expect(p.effects.map(e => e.id)).toEqual(['fx1', 'fx2']);
    expect(p.effects.map(e => e.name)).toEqual(['魔法阵', '护盾']);
    expect(blockingIssues(validateProject(p))).toEqual([]);
  });

  it('可以覆盖参数与名字（面板上的滑块走这条路）', () => {
    const p = project();
    const r = insertEffectFromTemplate(p.effects, 'magic-circle', { params: { radius: 6, count: 128 }, name: '我的法阵' });
    expect(r.effect.name).toBe('我的法阵');
    expect(r.effect.layers[0].placement.params.radius).toBe(6);
    expect(r.effect.layers[0].placement.params.count + r.effect.layers[1].placement.params.count).toBe(128);   // 双层拆分
  });

  it('模板 id 不认识 / 列表不可用：返回 ok:false 而不是抛异常', () => {
    expect(insertEffectFromTemplate([], '不存在').ok).toBe(false);
    expect(insertEffectFromTemplate(null, 'magic-circle').ok).toBe(false);
  });

  it('插入空白效果：一个默认发射器层', () => {
    const p = project();
    const r = insertBlankEffect(p.effects, { name: '空白' });
    expect(r.ok).toBe(true);
    expect(r.effect.name).toBe('空白');
    expect(r.effect.layers.length).toBe(1);
    expect(r.effect.layers[0].kind).toBe('emitter');
  });
});

describe('效果列表：删除与选中', () => {
  it('按 id 删除并返回被删的那条；不存在则返回 null', () => {
    const p = project();
    insertEffectFromTemplate(p.effects, 'magic-circle');
    insertEffectFromTemplate(p.effects, 'shield');
    const gone = removeEffect(p.effects, 'fx1');
    expect(gone.name).toBe('魔法阵');
    expect(p.effects.map(e => e.id)).toEqual(['fx2']);
    expect(removeEffect(p.effects, '不存在')).toBeNull();
  });

  it('选中的效果优先，选中的不在了就回退到第一条', () => {
    const state = {
      effects: [], selectedEffectId: null,
      selected: new Set(), selectedGroup: null,
      selectedCamera: null, selectedText: null, selectedAudio: null,
    };
    insertEffectFromTemplate(state.effects, 'magic-circle');
    insertEffectFromTemplate(state.effects, 'shield');
    expect(activeEffect(state).id).toBe('fx1');          // 没选中 → 第一条
    state.selectedLayerIndex = 1;
    selectEffect(state, 'fx2');
    expect(state.selectedLayerIndex).toBe(-1);
    expect(activeEffect(state).id).toBe('fx2');
    state.selectedEffectId = 'fx被删了';
    expect(activeEffect(state).id).toBe('fx1');          // 退回第一条
    state.effects = [];
    expect(activeEffect(state)).toBeNull();              // 空列表 → null（调用方据此清预览）
    selectEffect(state, null);
    expect(state.selectedEffectId).toBeNull();
  });

  it('模板参数默认表可用（面板首次渲染）', () => {
    const d = templateParamDefaults('magic-circle');
    expect(d.radius).toBe(2);
    expect(Object.keys(d).length).toBeGreaterThanOrEqual(5);
    expect(templateParamDefaults('不存在')).toEqual({});
  });
});
