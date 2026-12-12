/* 效果属性关键帧轨道：目标清单、轨道增删查、打帧/取值、基础值回退、循环帧生成 */
import { describe, it, expect } from 'vitest';

import {
  layerTrackTargets, effectTrackTargets,
  effTrackOf, effTrackExists, effTrackEnsure, effTrackRemove,
  effTrackSetKf, effTrackDelKf, effTrackValueAt, effBaseValue,
  effTrackWrite, effLoopKeys, effTrackLabel,
  hasEffectKey, toggleEffectKey,
} from '../../src/effects/effect-kf.js';
import { defaultEmitterLayer } from '../../src/effects/effect-model.js';

// 排布里带 radius 参数的才有 placement.radius 轨道（ring/sphere/disc）
const PLACEMENT_WITH_RADIUS = ['ring', 'sphere', 'disc'];
const PLACEMENT_WITHOUT_RADIUS = ['grid', 'line', 'cube'];

describe('layerTrackTargets', () => {
  it('默认发射器层列出能编译的发射、半径和变换轨道', () => {
    const targets = layerTrackTargets(defaultEmitterLayer());
    expect(targets.map(x => x.target)).toEqual([
      'emit.count', 'emit.scale', 'emit.opacity', 'emit.color', 'emit.lightIntensity', 'emit.life',
      'placement.radius',
      'pos.x', 'pos.y', 'pos.z',
      'rot.x', 'rot.y', 'rot.z',
    ]);
    expect(targets[0]).toEqual({ target: 'emit.count', labelKey: 'eff.param.count', kind: 'count' });
    expect(targets[1]).toEqual({ target: 'emit.scale', labelKey: 'eff.param.scale', kind: 'scale' });
    expect(targets[2]).toEqual({ target: 'emit.opacity', labelKey: 'eff.param.opacity', kind: 'opacity' });
    expect(targets[3]).toEqual({ target: 'emit.color', labelKey: 'eff.param.color', kind: 'color' });
    expect(targets[4]).toEqual({ target: 'emit.lightIntensity', labelKey: 'eff.param.lightIntensity', kind: 'lightIntensity' });
    expect(targets[5]).toEqual({ target: 'emit.life', labelKey: 'eff.param.life', kind: 'life' });
    expect(targets[6]).toEqual({ target: 'placement.radius', labelKey: 'eff.param.radius', kind: 'radius' });
  });

  it('带 radius 的排布（ring/sphere/disc）多出 placement.radius', () => {
    for (const type of PLACEMENT_WITH_RADIUS) {
      const layer = defaultEmitterLayer();
      layer.placement.type = type;
      expect(layerTrackTargets(layer).map(x => x.target)).toContain('placement.radius');
    }
  });

  it('不带 radius 的排布（grid/line/cube）没有 placement.radius', () => {
    for (const type of PLACEMENT_WITHOUT_RADIUS) {
      const layer = defaultEmitterLayer();
      layer.placement.type = type;
      expect(layerTrackTargets(layer).map(x => x.target)).not.toContain('placement.radius');
    }
  });

  it('没有 placement（或没有 type）时不产生 radius 行，其余轨道照旧', () => {
    const noPlacement = defaultEmitterLayer();
    delete noPlacement.placement;
    const targets1 = layerTrackTargets(noPlacement).map(x => x.target);
    expect(targets1).not.toContain('placement.radius');
    expect(targets1).not.toContain('offset.x');
    expect(targets1).toContain('rot.z');

    const emptyPlacement = defaultEmitterLayer();
    emptyPlacement.placement = {};
    expect(layerTrackTargets(emptyPlacement).map(x => x.target)).not.toContain('placement.radius');
  });

  it('rot.x/y/z 恒有（任意排布）', () => {
    for (const type of ['ring', 'grid', 'line', 'cube', 'sphere', 'disc']) {
      const layer = defaultEmitterLayer();
      layer.placement.type = type;
      const ts = layerTrackTargets(layer).map(x => x.target);
      for (const t of ['rot.x', 'rot.y', 'rot.z']) {
        expect(ts).toContain(t);
      }
    }
  });

  it('开启的行为产生 bhv.<type>.<param> 轨道；on:false 与未知类型跳过', () => {
    const layer = defaultEmitterLayer();
    layer.behaviors = [
      { type: 'spin' },
      { type: 'spray', on: false },
      { type: 'gravity', on: true },
      { type: 'mystery', on: true },
    ];
    const bhv = layerTrackTargets(layer).filter(x => x.kind === 'behavior');
    expect(bhv.map(x => x.target)).toEqual(['bhv.spin.axis', 'bhv.spin.speed', 'bhv.gravity.g']);
    expect(bhv[0].labelKey).toBe('bhv.spin');
    expect(bhv[0].paramKey).toBe('axis');
    expect(bhv[2].paramKey).toBe('g');
  });

  it('无 behaviors 字段时不产生行为轨道', () => {
    const layer = defaultEmitterLayer();
    delete layer.behaviors;
    expect(layerTrackTargets(layer).some(x => x.kind === 'behavior')).toBe(false);
  });
});

describe('effectTrackTargets', () => {
  it('只有 center.x/y/z 三条', () => {
    expect(effectTrackTargets()).toEqual([
      { target: 'center.x', labelKey: 'eff.param.x', kind: 'center' },
      { target: 'center.y', labelKey: 'eff.param.y', kind: 'center' },
      { target: 'center.z', labelKey: 'eff.param.z', kind: 'center' },
    ]);
  });
});

describe('播放头关键帧', () => {
  it('无轨道时用基础值在 50ms 边界添加首帧，删除末帧后清除空轨道', () => {
    const owner = { center: [4, 0, 0] };
    const target = 'center.x';
    expect(hasEffectKey(owner, target, 74)).toBe(false);
    expect(toggleEffectKey(owner, target, 74)).toBe(true);
    expect(effTrackOf(owner, target)).toEqual([[50, 4]]);
    expect(hasEffectKey(owner, target, 74)).toBe(true);
    expect(toggleEffectKey(owner, target, 74)).toBe(false);
    expect(effTrackOf(owner, target)).toBeNull();
  });

  it('按打帧时刻采样插值，并保留其它帧及其缓动', () => {
    const owner = { tracks: { 'center.x': { kf: [[0, 2, 0], [100, 10, 3]] } } };
    const target = 'center.x';
    expect(hasEffectKey(owner, target, 75)).toBe(false);
    expect(toggleEffectKey(owner, target, 75, 20)).toBe(true);
    expect(effTrackOf(owner, target)).toEqual([[0, 2, 0], [50, 6], [100, 10, 3]]);
    expect(toggleEffectKey(owner, target, 75)).toBe(false);
    expect(effTrackOf(owner, target)).toEqual([[0, 2, 0], [100, 10, 3]]);
  });

  it('优先编辑和删除未对齐的精确帧，编辑保留原缓动', () => {
    const owner = { tracks: { 'rot.x': { kf: [[50, 1, 2], [74, 3, 4]] } } };
    const target = 'rot.x';
    expect(hasEffectKey(owner, target, 74)).toBe(true);
    expect(effTrackWrite(owner, target, 5, 74)).toBe(true);
    expect(effTrackOf(owner, target)).toEqual([[50, 1, 2], [74, 5, 4]]);
    expect(toggleEffectKey(owner, target, 74)).toBe(false);
    expect(effTrackOf(owner, target)).toEqual([[50, 1, 2]]);
  });
});

describe('effTrackOf / effTrackExists / effTrackEnsure / effTrackRemove', () => {
  it('无 tracks 字段：查不到、不存在、ensure 会补上', () => {
    const owner = {};
    expect(effTrackOf(owner, 'emit.count')).toBeNull();
    expect(effTrackExists(owner, 'emit.count')).toBe(false);
    const tr = effTrackEnsure(owner, 'emit.count');
    expect(tr).toEqual({ kf: [] });
    expect(owner.tracks['emit.count']).toBe(tr);
    // 空轨道仍不算「有轨」
    expect(effTrackExists(owner, 'emit.count')).toBe(false);
  });

  it('null 属主安全', () => {
    expect(effTrackOf(null, 'x')).toBeNull();
    expect(effTrackExists(null, 'x')).toBe(false);
    effTrackRemove(null, 'x'); // 不抛即可
  });

  it('ensure 幂等：已有轨道原样返回，不新建', () => {
    const layer = defaultEmitterLayer();
    const a = effTrackEnsure(layer, 'rot.x');
    a.kf.push([0, 1, 3]);
    const b = effTrackEnsure(layer, 'rot.x');
    expect(b).toBe(a);
    expect(Object.keys(layer.tracks).length).toBe(1);
  });

  it('remove 删除指定目标轨道，其他目标不受影响', () => {
    const layer = defaultEmitterLayer();
    effTrackEnsure(layer, 'rot.x').kf.push([0, 1]);
    effTrackEnsure(layer, 'rot.y');
    effTrackRemove(layer, 'rot.x');
    expect(layer.tracks['rot.x']).toBeUndefined();
    expect(layer.tracks['rot.y']).toBeDefined();
  });
});

describe('effTrackSetKf', () => {
  it('新帧按时刻排序插入', () => {
    const layer = defaultEmitterLayer();
    effTrackSetKf(layer, 'emit.scale', 300, 3);
    effTrackSetKf(layer, 'emit.scale', 100, 1);
    effTrackSetKf(layer, 'emit.scale', 200, 2);
    expect(layer.tracks['emit.scale'].kf.map(k => k[0])).toEqual([100, 200, 300]);
  });

  it('同一时刻覆盖值，不新增帧', () => {
    const layer = defaultEmitterLayer();
    effTrackSetKf(layer, 'emit.scale', 100, 1);
    const ret = effTrackSetKf(layer, 'emit.scale', 100, 9);
    expect(layer.tracks['emit.scale'].kf).toEqual([[100, 9]]);
    expect(ret).toBe(layer.tracks['emit.scale'].kf);
  });

  it('覆盖时保留原帧缓动第三位', () => {
    const layer = defaultEmitterLayer();
    effTrackSetKf(layer, 'emit.scale', 100, 1);
    layer.tracks['emit.scale'].kf[0][2] = 7;
    effTrackSetKf(layer, 'emit.scale', 100, 5);
    expect(layer.tracks['emit.scale'].kf[0]).toEqual([100, 5, 7]);
  });
});

describe('effTrackDelKf', () => {
  it('删中间帧保留其余', () => {
    const layer = defaultEmitterLayer();
    effTrackSetKf(layer, 'emit.scale', 100, 1);
    effTrackSetKf(layer, 'emit.scale', 200, 2);
    effTrackSetKf(layer, 'emit.scale', 300, 3);
    effTrackDelKf(layer, 'emit.scale', 200);
    expect(layer.tracks['emit.scale'].kf.map(k => k[0])).toEqual([100, 300]);
  });

  it('删光最后一帧后整条轨道被移除', () => {
    const layer = defaultEmitterLayer();
    effTrackSetKf(layer, 'emit.scale', 100, 1);
    effTrackSetKf(layer, 'emit.scale', 200, 2);
    effTrackDelKf(layer, 'emit.scale', 100);
    effTrackDelKf(layer, 'emit.scale', 200);
    expect(layer.tracks['emit.scale']).toBeUndefined();
  });

  it('目标无轨道时静默返回', () => {
    const layer = defaultEmitterLayer();
    effTrackDelKf(layer, 'emit.scale', 100); // 不抛
    expect(layer.tracks['emit.scale']).toBeUndefined();
  });
});

describe('effTrackValueAt', () => {
  it('有轨插值：带缓动的 kf 在中间时刻按缓动取值', () => {
    const owner = { tracks: { 'offset.x': { kf: [[0, 0, 3], [100, 10, 3]] } } };
    // EASE_IN_OUT 在 0.5 处恰为 0.5 → 5
    expect(effTrackValueAt(owner, 'offset.x', 50)).toBeCloseTo(5, 9);
  });

  it('线性缓动（easing 0）中点值精确取半', () => {
    const owner = { tracks: { 'offset.x': { kf: [[0, 0, 0], [100, 10, 0]] } } };
    expect(effTrackValueAt(owner, 'offset.x', 25)).toBeCloseTo(2.5, 9);
  });

  it('超出轨道范围钳到首/末帧值', () => {
    const owner = { tracks: { 'rot.x': { kf: [[100, 2, 3], [200, 8, 3]] } } };
    expect(effTrackValueAt(owner, 'rot.x', 0)).toBe(2);
    expect(effTrackValueAt(owner, 'rot.x', 300)).toBe(8);
  });

  it('无轨或空轨回退基础值', () => {
    const owner = { rot: [1, 2, 3], tracks: { 'rot.z': { kf: [] } } };
    expect(effTrackValueAt(owner, 'rot.x', 50)).toBe(1);
    expect(effTrackValueAt(owner, 'rot.y', 50)).toBe(2);
    expect(effTrackValueAt(owner, 'rot.z', 50)).toBe(3);
  });
});

describe('effBaseValue', () => {
  it('rot / center 按分量取', () => {
    const layer = defaultEmitterLayer();
    layer.rot = [10, 20, 30];
    expect(effBaseValue(layer, 'rot.x')).toBe(10);
    expect(effBaseValue(layer, 'rot.y')).toBe(20);
    expect(effBaseValue(layer, 'rot.z')).toBe(30);

    const fx = { center: [4, 5, 6] };
    expect(effBaseValue(fx, 'center.x')).toBe(4);
    expect(effBaseValue(fx, 'center.y')).toBe(5);
    expect(effBaseValue(fx, 'center.z')).toBe(6);
  });

  it('缺 offset/rot/center 时回退 0', () => {
    const layer = defaultEmitterLayer();
    delete layer.offset;
    delete layer.rot;
    expect(effBaseValue(layer, 'offset.x')).toBe(0);
    expect(effBaseValue(layer, 'rot.y')).toBe(0);
    expect(effBaseValue(layer, 'center.z')).toBe(0);
  });

  it('placement.radius 取排布参数；缺失时 0', () => {
    const layer = defaultEmitterLayer();
    layer.placement.params.radius = 3.5;
    expect(effBaseValue(layer, 'placement.radius')).toBe(3.5);

    const bare = defaultEmitterLayer();
    delete bare.placement;
    expect(effBaseValue(bare, 'placement.radius')).toBe(0);

    const noParams = { placement: {} };
    expect(effBaseValue(noParams, 'placement.radius')).toBe(0);
  });

  it('emit.count 排布优先于 emit', () => {
    const layer = defaultEmitterLayer(); // ring params.count = 64, emit.count = 2500
    expect(effBaseValue(layer, 'emit.count')).toBe(64);

    const plain = { emit: { count: 9 } };
    expect(effBaseValue(plain, 'emit.count')).toBe(9);

    expect(effBaseValue({}, 'emit.count')).toBe(0);
  });

  it('emit.* 通用取值', () => {
    const layer = defaultEmitterLayer();
    layer.emit.scale = 2.5;
    layer.emit.opacity = 0.8;
    expect(effBaseValue(layer, 'emit.scale')).toBe(2.5);
    expect(effBaseValue(layer, 'emit.opacity')).toBe(0.8);
    expect(effBaseValue(layer, 'emit.color')).toBe('#ffffff');
  });

  it('bhv.* 取对应行为参数；找不到时 0', () => {
    const layer = defaultEmitterLayer();
    layer.behaviors = [{ type: 'gravity', params: { g: -5 } }];
    expect(effBaseValue(layer, 'bhv.gravity.g')).toBe(-5);
    expect(effBaseValue(layer, 'bhv.spin.speed')).toBe(0);
    layer.behaviors[0].params = undefined;
    expect(effBaseValue(layer, 'bhv.gravity.g')).toBe(0);
  });

  it('未知目标与 null 属主返回 0', () => {
    expect(effBaseValue({}, 'foo.bar')).toBe(0);
    expect(effBaseValue(null, 'emit.count')).toBe(0);
  });
});

describe('effTrackWrite', () => {
  it('有轨时按 quantizePreviewTime 取整打帧并返回 true', () => {
    const owner = { rot: [1, 2, 3], tracks: { 'rot.x': { kf: [[0, 1, 3]] } } };
    expect(effTrackWrite(owner, 'rot.x', 9, 123)).toBe(true);
    // 123 → floor 到 50ms 边界 = 100
    expect(owner.tracks['rot.x'].kf).toEqual([[0, 1, 3], [100, 9]]);
    // 基础值不动
    expect(owner.rot[0]).toBe(1);
  });

  it('无轨写 rot 基础值并返回 false', () => {
    const layer = defaultEmitterLayer();
    expect(effTrackWrite(layer, 'rot.y', 5, 0)).toBe(false);
    expect(effTrackWrite(layer, 'rot.z', 45, 0)).toBe(false);
    expect(layer.rot).toEqual([0, 5, 45]);
  });

  it('无轨写 center 与 placement.radius 基础值', () => {
    const fx = { center: [1, 1, 1] };
    expect(effTrackWrite(fx, 'center.z', 7, 0)).toBe(false);
    expect(fx.center).toEqual([1, 1, 7]);

    const layer = defaultEmitterLayer();
    expect(effTrackWrite(layer, 'placement.radius', 4, 0)).toBe(false);
    expect(layer.placement.params.radius).toBe(4);
  });

  it('无轨写 emit.count：有排布 count 写排布那份，否则写 emit', () => {
    const ring = defaultEmitterLayer(); // ring 有 params.count
    expect(effTrackWrite(ring, 'emit.count', 100, 0)).toBe(false);
    expect(ring.placement.params.count).toBe(100);
    expect(ring.emit.count).toBe(2500); // emit 那份不动

    const bare = { emit: { count: 10 } };
    expect(effTrackWrite(bare, 'emit.count', 20, 0)).toBe(false);
    expect(bare.emit.count).toBe(20);
  });

  it('无轨写 emit.* 通用与 bhv.*（缺 params 时补建）', () => {
    const layer = defaultEmitterLayer();
    expect(effTrackWrite(layer, 'emit.glow', true, 0)).toBe(false);
    expect(layer.emit.glow).toBe(true);

    layer.behaviors = [{ type: 'spin' }];
    expect(effTrackWrite(layer, 'bhv.spin.speed', 123, 0)).toBe(false);
    expect(layer.behaviors[0].params.speed).toBe(123);
  });
});

describe('effLoopKeys', () => {
  it('周期下限 50：更小周期按 50 处理', () => {
    const kf = effLoopKeys(0, 0, 10, 100);
    expect(kf.length).toBe(3); // 2 周期 × 1 帧/周期 + 末帧
    expect(kf[kf.length - 1][0]).toBe(100);
    for (const [t, v] of kf) expect(v).toBeCloseTo(0, 6);
  });

  it('每周期最多 16 帧：帧数与取值公式 base + amp·sin', () => {
    const kf = effLoopKeys(0, 1, 1000, 2000);
    expect(kf.length).toBe(2 * 16 + 1);
    expect(kf[4][0]).toBe(250);
    expect(kf[4][1]).toBeCloseTo(1, 6);    // sin(2π·4/16) = sin(π/2)
    expect(kf[12][1]).toBeCloseTo(-1, 6);  // sin(3π/2)
    expect(kf[16][0]).toBe(1000);
    expect(kf[16][1]).toBeCloseTo(0, 6);   // sin(2π)
    expect(kf[20][1]).toBeCloseTo(1, 6);
  });

  it('末帧时刻恒等于时长', () => {
    const kf = effLoopKeys(1, 1, 300, 1500);
    expect(kf.length).toBe(5 * 6 + 1);
    expect(kf[kf.length - 1][0]).toBe(1500);
  });

  it('时长不足一周期：铺到时长即停，值仍按公式算', () => {
    const kf = effLoopKeys(10, 5, 1000, 200);
    expect(kf.length).toBe(5); // i=0..4，t 到 200 时 break
    expect(kf.map(k => k[0])).toEqual([0, 63, 125, 188, 200]);
    expect(kf[0][1]).toBeCloseTo(10, 6);
    expect(kf[1][1]).toBeCloseTo(11.9134, 4); // 10 + 5·sin(π/8)
    expect(kf[4][1]).toBeCloseTo(15, 6);      // 10 + 5·sin(π/2)
  });
});

describe('effTrackLabel', () => {
  it('有名字：层名 · 属性；无名字：层 · 属性', () => {
    expect(effTrackLabel({ name: '光环' }, 'emit.count')).toBe('光环 · emit.count');
    expect(effTrackLabel({}, 'emit.count')).toBe('层 · emit.count');
    expect(effTrackLabel({ name: '' }, 'offset.x')).toBe('层 · offset.x');
  });

  it('传入翻译函数时用它渲染属性名', () => {
    const t = (k) => (k === 'emit.count' ? '数量' : k);
    expect(effTrackLabel({ name: '光环' }, 'emit.count', t)).toBe('光环 · 数量');
  });
});
