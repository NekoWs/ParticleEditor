// 效果模型（v19）单测：默认值 / 补成合法结构 / 校验。
// 这一层的价值在于「读进来的东西永远是合法结构」——面板与导出都不用再担心数据不合法。
import { describe, it, expect } from 'vitest';
import {
  PROJECT_VERSION, LAYER_KINDS, PLACEMENT_TYPES, UV_MODES, BLEND_MODES, MAX_LAYERS,
  defaultEffect, defaultEmitterLayer, defaultScriptLayer, defaultProject, defaultTimeline,
  normalizeEffect, normalizeLayer, normalizeProject, validateProject, blockingIssues,
} from '../../src/effects/effect-model.js';

describe('效果模型：常量', () => {
  it('工程版本是 19（v18 及以下一律拒绝）', () => {
    expect(PROJECT_VERSION).toBe(19);
  });

  it('排布 = 10 种现有排布（第三轮加了实心球体 ball）+ mesh（第 11 种）', () => {
    expect(PLACEMENT_TYPES).toEqual(['grid', 'line', 'ring', 'disc', 'sphere', 'ball', 'cube', 'volume', 'point', 'lattice', 'mesh']);
    expect(PLACEMENT_TYPES.length).toBe(11);
  });

  it('层只有 emitter / script 两种；uv 三模式；blend 两模式', () => {
    expect(LAYER_KINDS).toEqual(['emitter', 'script']);
    expect(UV_MODES).toEqual(['static', 'fill', 'animated']);
    expect(BLEND_MODES).toEqual(['normal', 'additive']);
  });
});

describe('效果模型：默认值', () => {
  it('发射器层带排布/发射/uv/行为/曲线/轨道/上色点/位移，默认 normal 混合、enabled', () => {
    const ly = defaultEmitterLayer();
    expect(ly.kind).toBe('emitter');
    expect(ly.enabled).toBe(true);
    expect(ly.blend).toBe('normal');
    expect(ly.placement.type).toBe('ring');
    // 环排布的参数来自 emitters.js 的参数表（count/radius/y）
    expect(Object.keys(ly.placement.params).sort()).toEqual(['count', 'radius', 'y']);
    expect(ly.emit.count).toBeGreaterThan(0);
    expect(ly.emit.size).toBe(1);           // 观感字段：发射器层能独立描述大小/颜色/透明度
    expect(ly.emit.color).toBe('#ffffff');
    expect(ly.emit.opacity).toBe(1);
    expect(ly.uv).toEqual({ texture: '', mode: 'static', cols: 1, rows: 1, fps: 12 });
    expect(ly.behaviors).toEqual([]);
    expect(ly.curves).toEqual([]);
    expect(ly.tracks).toEqual({});          // 属性关键帧轨道
    expect(ly.colorPoints).toEqual([]);     // 场景上色点
    expect(ly.pos).toEqual([0, 0, 0]);      // 层位移
    expect(ly.rot).toEqual([0, 0, 0]);      // 层整体旋转
  });

  it('脚本层有 source/vars 与混合模式（blend 与发射器层同款，导出走同一容器位）', () => {
    const ly = defaultScriptLayer();
    expect(ly.kind).toBe('script');
    expect(ly.source).toBe('');
    expect(ly.vars).toEqual([]);
    expect(ly.blend).toBe('normal');
  });

  it('默认效果：一个发射器层、时长 2000ms', () => {
    const fx = defaultEffect();
    expect(fx.id).toBe('fx1');
    expect(fx.duration).toBe(2000);
    expect(fx.start).toBe(0);
    expect(fx.layers.length).toBe(1);
    expect(fx.layers[0].kind).toBe('emitter');
  });

  it('空工程 = 无效果 + 空时间轴', () => {
    const p = defaultProject();
    expect(p.effects).toEqual([]);
    expect(p.timeline).toEqual(defaultTimeline());
    expect(p.textures).toEqual([]);
    expect(p.meshes).toEqual([]);
  });
});

describe('效果模型：补成合法结构', () => {
  it('垃圾输入不会抛异常，收成合法结构', () => {
    expect(normalizeEffect(null).layers.length).toBe(1);
    expect(normalizeEffect('nope').layers.length).toBe(1);
    expect(normalizeLayer(42).kind).toBe('emitter');
    expect(normalizeLayer([]).kind).toBe('emitter');
    expect(normalizeProject(undefined).effects).toEqual([]);
    expect(normalizeProject(null).timeline).toEqual({ blocks: [] });
  });

  it('保留合法字段、丢弃未知字段（未知字段会让存储不确定）', () => {
    const fx = normalizeEffect({ name: '魔法阵', start: -5, duration: 0, junk: 1 });
    expect(fx.name).toBe('魔法阵');
    expect(fx.start).toBe(0);         // 负数夹回 0
    expect(fx.duration).toBe(2000);   // 非法时长回到默认值（<=0 不允许）
    expect(fx.junk).toBeUndefined();
  });

  it('层数超上限被截断（防止超大工程把面板拖死）', () => {
    const many = Array.from({ length: MAX_LAYERS + 20 }, () => ({ kind: 'emitter' }));
    expect(normalizeEffect({ layers: many }).layers.length).toBe(MAX_LAYERS);
  });

  it('空 layers 补成一个默认发射器层（一直要成立的规定：至少一层）', () => {
    const fx = normalizeEffect({ id: 'a', layers: [] });
    expect(fx.layers.length).toBe(1);
    expect(fx.layers[0].kind).toBe('emitter');
    expect(blockingIssues(validateProject(normalizeProject({ effects: [fx] })))).toEqual([]);
  });

  it('轨道关键帧按时间排序（求值与编译两条路径都假设有序）', () => {
    const fx = normalizeEffect({
      id: 'a',
      layers: [{
        kind: 'emitter',
        tracks: { 'offset.x': { kf: [[100, 10], [0, 0], [50, 5]] } },
      }],
    });
    expect(fx.layers[0].tracks['offset.x'].kf.map(k => k[0])).toEqual([0, 50, 100]);
    expect(fx.layers[0].tracks['offset.x'].kf.map(k => k[1])).toEqual([0, 5, 10]);
  });

  it('placement 参数只保留该排布认识的键，mesh 排布补 meshId/mode/count', () => {
    const ring = normalizeLayer({ placement: { type: 'ring', params: { radius: 5, cols: 9 } } });
    expect(ring.placement.params.radius).toBe(5);
    expect(ring.placement.params.cols).toBeUndefined();  // grid 的参数不该串进 ring
    const mesh = normalizeLayer({ placement: { type: 'mesh', params: { meshId: 'm1' } } });
    expect(mesh.placement.type).toBe('mesh');
    expect(mesh.placement.params).toEqual({ meshId: 'm1', mode: 'surface', count: 256 });
    const bad = normalizeLayer({ placement: { type: '不存在' } });
    expect(bad.placement.type).toBe('ring');             // 未知排布回到默认，而不是留一个打不开的层
  });

  it('uv / blend 非法值回退，uv 的 cols/rows 至少为 1', () => {
    const ly = normalizeLayer({ blend: '加法', uv: { mode: '乱写', cols: 0, rows: -3, fps: -1, texture: 'a' } });
    expect(ly.blend).toBe('normal');
    expect(ly.uv.mode).toBe('static');
    expect(ly.uv.cols).toBe(1);
    expect(ly.uv.rows).toBe(1);
    expect(ly.uv.fps).toBe(0);
    expect(ly.uv.texture).toBe('a');
  });

  it('脚本层保留 source/blend/tracks，vars 只留 {name, base}（旧 expose 字段丢弃）', () => {
    const ly = normalizeLayer({ kind: 'script', blend: 'additive', source: 'setup(){}', vars: [{ name: 'a', expose: true, base: '2.5' }, { nope: 1 }], tracks: { 'vars.a': { kf: [[0, 1]] } } });
    expect(ly.kind).toBe('script');
    expect(ly.blend).toBe('additive');
    expect(ly.source).toBe('setup(){}');
    expect(ly.vars).toEqual([{ name: 'a', base: 2.5 }, { name: '', base: 0 }]);
    expect(ly.tracks['vars.a'].kf).toEqual([[0, 1, undefined]]);
    expect(normalizeLayer({ kind: 'script', blend: '加法' }).blend).toBe('normal');
  });
});

describe('效果模型：校验', () => {
  it('合法工程没有任何 error', () => {
    const p = normalizeProject({ effects: [defaultEffect()] });
    expect(blockingIssues(validateProject(p))).toEqual([]);
  });

  it('重复 id / 无层 / 未知层类型 / 未知排布都是 error', () => {
    const p = normalizeProject({
      effects: [
        { id: 'a', layers: [{ kind: 'emitter' }] },
        { id: 'a', layers: [] },
        { id: 'b', layers: [{ kind: '乱写' }] },
      ],
    });
    // normalizeProject 会把空 layers 补成 1 个层，所以「无层」要在补全前判定：
    const raw = { effects: [{ id: 'x', layers: [] }, { id: 'x', layers: [{ kind: 'nope' }] }], timeline: { blocks: [] } };
    const codes = validateProject(raw).map(i => i.code);
    expect(codes).toContain('effect-id-duplicate');
    expect(codes).toContain('effect-has-no-layer');
    expect(codes).toContain('layer-kind-unknown');
    expect(blockingIssues(validateProject(p)).length).toBeGreaterThan(0);
  });

  it('mesh 排布没绑定网格是 error（不许悄悄变成空效果）', () => {
    const raw = { effects: [{ id: 'a', duration: 1000, layers: [{ kind: 'emitter', blend: 'normal', placement: { type: 'mesh', params: {} } }] }] };
    const codes = validateProject(raw).map(i => i.code);
    expect(codes).toContain('placement-mesh-unimplemented');
    expect(blockingIssues(validateProject(raw)).map(i => i.code)).toEqual(['placement-mesh-unimplemented']);
  });

  it('加法混合完整支持：不再提示（播放端已实现 additive 管线）', () => {
    const p = normalizeProject({ effects: [{ id: 'a', duration: 1000, layers: [{ kind: 'emitter', blend: 'additive' }] }] });
    const issues = validateProject(p);
    expect(blockingIssues(issues)).toEqual([]);
    expect(issues.map(i => i.code)).not.toContain('blend-additive-needs-player');
  });

  it('空 source 的脚本层是 error', () => {
    const raw = { effects: [{ id: 'a', duration: 1000, layers: [{ kind: 'script', source: '' }] }] };
    expect(blockingIssues(validateProject(raw)).map(i => i.code)).toContain('script-source-empty');
  });

  it('effects 不是数组时给出明确 error', () => {
    expect(validateProject({ effects: null }).map(i => i.code)).toEqual(['effects-not-array']);
  });
});
