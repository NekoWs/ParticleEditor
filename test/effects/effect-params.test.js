// 参数模式单测：把「易用性」当成可断言的东西——常用区上限、参数不许藏着、曲线可用性与编译链事实一致。
import { describe, it, expect } from 'vitest';
import {
  MAX_COMMON_PARAMS, LABEL_PREFIX, OPTION_LABEL_PREFIX,
  placementParams, emitParams, behaviorParams, layerParamGroups, paramIndex, missingLabels,
} from '../../src/effects/effect-params.js';
import { PLACEMENTS, PLACEMENT_PARAMS, EMITTER_PARAMS, BEHAVIORS } from '../../src/script/emitters.js';
import { defaultEmitterLayer, defaultScriptLayer } from '../../src/effects/effect-model.js';
import { LANGS } from '../../src/i18n/langs.js';

const ALL_PLACEMENTS = [...PLACEMENTS, 'mesh'];

describe('参数模式：约束', () => {
  it('常用区上限是 12（超了就是没瘦身）', () => {
    expect(MAX_COMMON_PARAMS).toBe(12);
  });

  it('每种排布的常用区都不超过上限', () => {
    for (const type of ALL_PLACEMENTS) {
      const layer = defaultEmitterLayer();
      layer.placement = { type, params: {} };
      const { common } = layerParamGroups(layer);
      expect(common.length, type + ' 常用区 ' + common.length).toBeLessThanOrEqual(MAX_COMMON_PARAMS);
    }
  });

  it('魔法阵默认层（ring）的常用区不超过上限（真·易用性指标）', () => {
    const { common } = layerParamGroups(defaultEmitterLayer());
    expect(common.length).toBeGreaterThan(0);
    expect(common.length).toBeLessThanOrEqual(MAX_COMMON_PARAMS);
  });

  it('常用 ∪ 高级 = 该排布的全部参数（不许有参数被悄悄藏起来）', () => {
    for (const type of ALL_PLACEMENTS) {
      const layer = defaultEmitterLayer();
      layer.placement = { type, params: {} };
      const { common, advanced } = layerParamGroups(layer);
      const actual = [...new Set([...common, ...advanced].map(p => p.key))].sort();
      // mesh 排布的参数由 effect-model 登记（meshId/mode/count），其余排布用 emitters.js 的表
      const placementKeys = type === 'mesh' ? ['meshId', 'mode', 'count'] : Object.keys(PLACEMENT_PARAMS[type]);
      // mode 只有一种不显示；网格/格点的 count 由结构决定不显示；opacity 是观感参数
      const emitKeys = Object.keys(EMITTER_PARAMS).filter(k => k !== 'mode' && !(k === 'count' && (type === 'grid' || type === 'lattice')));
      const expected = [...new Set([...placementKeys, ...emitKeys, 'size', 'color', 'opacity'])].sort();
      expect(actual, type).toEqual(expected);
    }
  });

  it('同名参数只出现一次（排布优先，不会并排两个「数量」滑块）', () => {
    for (const type of ALL_PLACEMENTS) {
      const layer = defaultEmitterLayer();
      layer.placement = { type, params: {} };
      const { common, advanced } = layerParamGroups(layer);
      const keys = [...common, ...advanced].map(p => p.key);
      expect(new Set(keys).size, type + ' 有重复参数').toBe(keys.length);
    }
  });

  it('排布不认识别的排布的参数（ring 上不该出现 cols）', () => {
    const layer = defaultEmitterLayer();
    layer.placement = { type: 'ring', params: {} };
    const idx = paramIndex(layer);
    expect(idx.radius).toBeTruthy();
    expect(idx.cols).toBeUndefined();
    expect(idx.spanX).toBeUndefined();
  });

  it('脚本层没有参数（它是代码，不是滑块）', () => {
    const g = layerParamGroups(defaultScriptLayer());
    expect(g).toEqual({ common: [], advanced: [] });
    expect(paramIndex(defaultScriptLayer())).toEqual({});
  });
});

describe('参数模式：曲线可用性与编译链事实一致', () => {
  it('只有行为参数标记为可用曲线', () => {
    for (const type of ALL_PLACEMENTS) {
      const layer = defaultEmitterLayer();
      layer.placement = { type, params: {} };
      const { common, advanced } = layerParamGroups(layer);
      for (const p of [...common, ...advanced]) expect(p.curve, p.key + ' 不该标成可用曲线').toBe(false);
    }
  });

  it('行为参数全部标记为可用曲线，且来自 emitters.js 的参数表', () => {
    for (const type of Object.keys(BEHAVIORS)) {
      const ps = behaviorParams(type);
      expect(ps.length, type).toBe(Object.keys(BEHAVIORS[type].params).length);
      for (const p of ps) {
        expect(p.curve, type + '.' + p.key).toBe(true);
        expect(p.group).toBe('behavior');
      }
    }
    expect(behaviorParams('不存在')).toEqual([]);
  });
});

describe('参数模式：定义完整性', () => {
  it('每个参数都有标签键、默认值与分组', () => {
    const all = [
      ...ALL_PLACEMENTS.flatMap(t => placementParams(t)),
      ...emitParams(),
      ...Object.keys(BEHAVIORS).flatMap(t => behaviorParams(t)),
    ];
    expect(all.length).toBeGreaterThan(30);
    for (const p of all) {
      // 同键跨行为的例外（gravity.g 用专属标签键，见 emitters.js 注释）
      expect(p.labelKey, p.key).toBe(p.label || LABEL_PREFIX + p.key);
      expect(p.group, p.key).toMatch(/^(placement|emit|behavior)$/);
      expect(p.def, p.key).not.toBeUndefined();
      if (p.type === 'number') {
        expect(typeof p.def, p.key).toBe('number');
        expect(p.min, p.key).toBeLessThan(p.max);
      }
    }
  });

  it('枚举参数带选项标签键（面板不显示裸值），且带分组前缀避免撞键', () => {
    // 发射方式只留「一次铺满」，下拉无信息量不显示
    expect(EMITTER_PARAMS.mode.options).toEqual(['all']);
    const mode = emitParams().find(p => p.key === 'mode');
    expect(mode.type).toBe('enum');
    expect(mode.options.map(o => o.value)).toEqual(['all']);
    // 发射方式的 mode 与 mesh 排布的 mode 同名 → 选项键必须带分组
    for (const o of mode.options) expect(o.labelKey).toBe('eff.opt.emit.mode.' + o.value);

    const meshMode = placementParams('mesh').find(p => p.key === 'mode');
    expect(meshMode.options.map(o => o.value)).toEqual(['surface', 'edge', 'vertex']);
    for (const o of meshMode.options) expect(o.labelKey).toBe('eff.opt.placement.mode.' + o.value);

    const place = placementParams('sphere').find(p => p.key === 'place');
    expect(place.type).toBe('enum');
    expect(place.options.length).toBeGreaterThan(1);
    expect(place.options[0].labelKey).toBe('eff.opt.placement.place.' + place.options[0].value);
  });

  it('emit 组包含模型额外登记的观感字段（size/color），它们是滑块/取色器而不是数字曲线', () => {
    const size = emitParams().find(p => p.key === 'size');
    const color = emitParams().find(p => p.key === 'color');
    expect(size.type).toBe('number');
    expect(size.curve).toBe(false);
    expect(color.type).toBe('color');
    expect(color.def).toBe('#ffffff');
  });

  it('面板要用的标签全部有中英文案（含行为参数——行为面板已接上，缺一个就会显示裸键名）', () => {
    expect(missingLabels(LANGS)).toEqual([]);
    expect(missingLabels(LANGS, 'all')).toEqual([]);
  });
});
