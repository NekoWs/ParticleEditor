// 行为列表式单测：开关的含义（重新打开保留参数）、可叠加添加/删除、未知类型拒绝、上限。
import { describe, it, expect } from 'vitest';
import {
  behaviorTypes, behaviorLabelKey, getBehavior, setBehavior, isBehaviorOn,
  addBehavior, removeBehaviorAt, setBehaviorAt,
} from '../../src/effects/effect-behaviors.js';
import { defaultEmitterLayer } from '../../src/effects/effect-model.js';
import { BEHAVIORS } from '../../src/script/emitters.js';

describe('行为：注册表', () => {
  it('behaviorTypes 与 BEHAVIORS 一致，每个都有标签键', () => {
    expect(behaviorTypes()).toEqual(Object.keys(BEHAVIORS));
    // 时间性行为已全部移除，由属性关键帧轨道与场景上色点接管
    expect(behaviorTypes()).toEqual(['wave', 'spin', 'gravity', 'drag', 'spray', 'spectrum']);
    for (const t of behaviorTypes()) expect(behaviorLabelKey(t)).toBe('bhv.' + t);
    expect(behaviorLabelKey('不存在')).toBeNull();
  });

  it('行为集最终只留下：时间性行为没了，谱色有完整底色控制', () => {
    for (const gone of ['drift', 'pulse', 'jitter', 'clampR', 'fade', 'axisColor']) {
      expect(BEHAVIORS[gone], gone + ' 应该已删除').toBeUndefined();
    }
    // 谱色：baseR/G/B 加回（用户反馈「可控属性太少」）
    expect(BEHAVIORS.spectrum.params.baseR).toBeTruthy();
    expect(BEHAVIORS.spectrum.params.baseG).toBeTruthy();
    expect(BEHAVIORS.spectrum.params.baseB).toBeTruthy();
  });
});

describe('行为：列表式（可叠加）', () => {
  it('addBehavior：往尾部按默认参数加一条，同类型可重复添加', () => {
    const layer = defaultEmitterLayer();
    expect(addBehavior(layer, 'spin').ok).toBe(true);
    expect(addBehavior(layer, 'spin').ok).toBe(true);   // 叠加第二个 spin
    expect(addBehavior(layer, 'drag').ok).toBe(true);
    expect(layer.behaviors).toHaveLength(3);
    expect(layer.behaviors[0].on).toBe(true);
    expect(layer.behaviors[1].params).toEqual({ axis: 'y', speed: 90 });
  });

  it('removeBehaviorAt / setBehaviorAt：删与开关都按下标，不碰别的条目', () => {
    const layer = defaultEmitterLayer();
    addBehavior(layer, 'spin');
    addBehavior(layer, 'drag');
    const r = removeBehaviorAt(layer, 0);
    expect(r.ok).toBe(true);
    expect(r.removed.type).toBe('spin');
    expect(layer.behaviors[0].type).toBe('drag');
    expect(setBehaviorAt(layer, 0, false).ok).toBe(true);
    expect(layer.behaviors[0].on).toBe(false);
    expect(layer.behaviors[0].params).toEqual({ factor: 0.6 });   // 参数不动
    expect(removeBehaviorAt(layer, 5).ok).toBe(false);
  });

  it('上限照旧：满 16 条时拒绝追加（不悄悄顶掉旧的）', () => {
    const layer = defaultEmitterLayer();
    layer.behaviors = Array.from({ length: 16 }, () => ({ type: 'spin', on: true, params: {} }));
    expect(addBehavior(layer, 'wave').ok).toBe(false);
    expect(layer.behaviors.length).toBe(16);
  });
});

describe('行为：开关的含义（勾选式兼容入口）', () => {
  it('勾上：按默认参数新增一条', () => {
    const layer = defaultEmitterLayer();
    const r = setBehavior(layer, 'spin', true);
    expect(r.ok).toBe(true);
    expect(layer.behaviors).toHaveLength(1);
    expect(r.behavior).toEqual({ type: 'spin', on: true, params: { axis: 'y', speed: 90 } });
    expect(isBehaviorOn(layer, 'spin')).toBe(true);
  });

  it('取消：on:false 但参数保留；重新勾上参数还是自己调过的', () => {
    const layer = defaultEmitterLayer();
    setBehavior(layer, 'spin', true);
    layer.behaviors[0].params.speed = 240;
    setBehavior(layer, 'spin', false);
    expect(isBehaviorOn(layer, 'spin')).toBe(false);
    expect(layer.behaviors[0].params.speed).toBe(240);   // 参数不丢
    const r = setBehavior(layer, 'spin', true);
    expect(r.ok).toBe(true);
    expect(isBehaviorOn(layer, 'spin')).toBe(true);
    expect(layer.behaviors).toHaveLength(1);             // 只影响第一条同类型，不重复加
    expect(layer.behaviors[0].params.speed).toBe(240);   // 转速还是 240
  });

  it('未知类型 / 非发射器层拒绝', () => {
    expect(setBehavior(defaultEmitterLayer(), '不存在', true).ok).toBe(false);
    expect(setBehavior({ kind: 'script', behaviors: [] }, 'spin', true).ok).toBe(false);
    expect(addBehavior({ kind: 'script', behaviors: [] }, 'spin').ok).toBe(false);
  });

  it('getBehavior 对空/无 behaviors 数组安全', () => {
    expect(getBehavior({ kind: 'emitter' }, 'spin')).toBeNull();
    expect(getBehavior({ kind: 'emitter', behaviors: [] }, 'spin')).toBeNull();
    expect(getBehavior(null, 'spin')).toBeNull();
  });
});