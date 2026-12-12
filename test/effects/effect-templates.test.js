// 内置模板单测：参数数量约束、每个参数真的落到效果上、产出的就是普通效果、
// 以及「模板必须可编译」——模板里用了编译链不支持的写法就会在这里报错。
import { describe, it, expect } from 'vitest';
import { EFFECT_TEMPLATES, findTemplate, templateDefaults, buildFromTemplate } from '../../src/effects/effect-templates.js';
import { normalizeEffect, validateProject, blockingIssues } from '../../src/effects/effect-model.js';
import { compileEffectLayers } from '../../src/effects/effect-export.js';
import { previewEffect } from '../../src/effects/effect-preview.js';
import { parseProgram, vmUnsupported } from '../../src/script/script-lang.js';
import { LANGS } from '../../src/i18n/langs.js';

const TPL_IDS = ['spectral-orbit', 'magic-circle', 'shield', 'converge-cast'];
// 形状预设（旧函数对象预设合并进来）：单脚本层、参数少、名字走 fx.preset.* 文案键
const SHAPE_IDS = EFFECT_TEMPLATES.map(t => t.id).filter(id => !TPL_IDS.includes(id));

describe('模板：注册表', () => {
  it('完整模板与形状预设都在，且 id 唯一', () => {
    for (const id of TPL_IDS) expect(findTemplate(id), id).toBeTruthy();
    expect(SHAPE_IDS.length).toBeGreaterThan(0);
    expect(new Set(EFFECT_TEMPLATES.map(t => t.id)).size).toBe(EFFECT_TEMPLATES.length);
  });

  it('完整模板有名字/说明的 i18n 键与 5–8 个参数（模板不是第二个参数面板）；形状预设是单脚本层片段，规则放宽', () => {
    for (const t of EFFECT_TEMPLATES) {
      if (TPL_IDS.includes(t.id)) {
        expect(t.nameKey).toMatch(/^tpl\./);
        expect(t.descKey).toMatch(/^tpl\./);
        expect(t.params.length, t.id + ' 参数个数').toBeGreaterThanOrEqual(5);
        expect(t.params.length, t.id + ' 参数个数').toBeLessThanOrEqual(8);
      } else {
        expect(t.nameKey).toMatch(/^fx\.preset\./);
        expect(t.params.length, t.id + ' 参数个数').toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('参数定义完整（key/labelKey/def 都有，min/max 合法）', () => {
    for (const t of EFFECT_TEMPLATES) {
      for (const p of t.params) {
        expect(p.key, t.id).toBeTruthy();
        expect(p.labelKey, t.id + '.' + p.key).toBeTruthy();
        expect(p.def, t.id + '.' + p.key).not.toBeUndefined();
        if (p.min != null && p.max != null) expect(p.min).toBeLessThan(p.max);
      }
    }
  });

  it('完整模板的名字/说明/参数标签都有中英文案；形状预设只要求名字有文案（参数不出面板）', () => {
    const missing = [];
    for (const t of EFFECT_TEMPLATES) {
      const keys = TPL_IDS.includes(t.id)
        ? [t.nameKey, t.descKey, ...t.params.map(p => p.labelKey)]
        : [t.nameKey];
      for (const k of keys) {
        if (!(k in LANGS.zh) || !(k in LANGS.en)) missing.push(k);
      }
    }
    expect(missing, '模板文案缺失: ' + missing.join(', ')).toEqual([]);
  });

  it('findTemplate / templateDefaults 行为明确', () => {
    expect(findTemplate('magic-circle').id).toBe('magic-circle');
    expect(findTemplate('不存在')).toBeNull();
    expect(buildFromTemplate('不存在')).toBeNull();
    const d = templateDefaults(findTemplate('shield'));
    expect(Object.keys(d).sort()).toEqual(findTemplate('shield').params.map(p => p.key).sort());
  });
});

describe('模板：产物就是普通效果', () => {
  it('光谱星环预览和导出使用同一份动态公式与参数', () => {
    const fx = normalizeEffect(buildFromTemplate('spectral-orbit', { particleCount: 240, wave: 0.4 }));
    const first = previewEffect(fx, { timeMs: 0 });
    const next = previewEffect(fx, { timeMs: 1200 });
    expect(first.errors).toEqual([]);
    expect(next.errors).toEqual([]);
    expect(first.count).toBe(240);
    expect(next.positions).not.toEqual(first.positions);
    const { functions, issues } = compileEffectLayers(fx);
    expect(issues).toEqual([]);
    expect(functions[0].source).toBe(fx.layers[0].source);
    expect(functions[0].vars.wave.base).toBe(0.4);
    expect(vmUnsupported(parseProgram(functions[0].source))).toBe(false);
  });

  it('每个模板（含形状预设）造出来的效果都能被补成合法结构且校验无 error', () => {
    for (const t of EFFECT_TEMPLATES) {
      const fx = normalizeEffect(buildFromTemplate(t.id));
      const project = { effects: [fx], timeline: { blocks: [] }, textures: [], meshes: [] };
      expect(blockingIssues(validateProject(project)), t.id).toEqual([]);
      expect(fx.layers.length).toBeGreaterThan(0);
      expect(fx.duration).toBeGreaterThan(0);
    }
  });

  it('形状预设能编译（单脚本层，vars 映射进容器）', () => {
    for (const id of SHAPE_IDS) {
      const textures = {};
      const fx = normalizeEffect(buildFromTemplate(id, {}, textures));
      expect(fx.layers[0].kind, id).toBe('script');
      expect(fx.layers[0].source, id).toContain('this.spawn');
      const { functions, issues } = compileEffectLayers(fx, { textures });
      expect(issues, id).toEqual([]);
      expect(functions.length, id).toBe(1);
      const varNames = Object.keys(functions[0].vars);
      expect(varNames.length, id).toBeGreaterThan(0);
    }
  });

  it('默认参数造出的魔法阵：环形排布 + 自转 + 径向外扩（spray + 阻力 drag）', () => {
    const fx = buildFromTemplate('magic-circle');
    const ly = fx.layers[0];
    expect(ly.placement.type).toBe('ring');
    expect(ly.blend).toBe('additive');
    const types = ly.behaviors.map(b => b.type);
    expect(types).toContain('spin');
    expect(types).toContain('spray');
    expect(types).toContain('drag');
    // 呼吸/半径封顶/亮度衰减已不是行为（关键帧/上色点接管）
    expect(types).not.toContain('pulse');
    expect(types).not.toContain('clampR');
    expect(types).not.toContain('fade');
    const spray = ly.behaviors.find(b => b.type === 'spray');
    expect(spray.params.damp).toBeUndefined();
    expect(spray.params['maxR']).toBeUndefined();
    expect(ly.behaviors.find(b => b.type === 'drag').params.factor).toBe(0.96);
  });

  it('参数真的落到效果上（半径/点数/自转/大小/时长都不是装饰）', () => {
    const a = buildFromTemplate('magic-circle', { radius: 1, count: 32, spinSpeed: 10, size: 0.1, duration: 1000 });
    const b = buildFromTemplate('magic-circle', { radius: 8, count: 512, spinSpeed: 300, size: 1.5, duration: 9000 });
    // 双层配方：外环 2/3、内环 1/3（内环半径 0.62 倍、反向自转）
    const split = (n) => { const o = Math.max(8, Math.round(n * 2 / 3)); return [o, n - o]; };
    expect(a.layers[0].placement.params.radius).toBe(1);
    expect(a.layers[1].placement.params.radius).toBeCloseTo(0.62);
    expect(b.layers[0].placement.params.radius).toBe(8);
    expect(a.layers[0].emit.count).toBe(split(32)[0]);
    expect(a.layers[1].emit.count).toBe(split(32)[1]);
    expect(b.layers[0].emit.count + b.layers[1].emit.count).toBe(512);
    expect(a.layers[0].behaviors.find(x => x.type === 'spin').params.speed).toBe(10);
    expect(b.layers[0].behaviors.find(x => x.type === 'spin').params.speed).toBe(300);
    expect(a.layers[0].emit.scale).toBe(0.1);
    expect(b.layers[0].emit.scale).toBe(1.5);
    expect(a.duration).toBe(1000);
    expect(b.duration).toBe(9000);
  });

  it('展开是挂在行为参数上的曲线（发射器参数不支持曲线）', () => {
    const fx = buildFromTemplate('magic-circle', { expand: 10, duration: 2000 });
    const spray = fx.layers[0].behaviors.find(x => x.type === 'spray');
    expect(spray.params.speed).toHaveProperty('type', 'keys');
    expect(spray.params.speed.keys[spray.params.speed.keys.length - 1][1]).toBe(7);   // expand*0.7（高阻尼配方）
    expect(fx.layers[0].curves).toEqual([]);   // 不用 emit.* 曲线（会被 F() 悄悄编译成 0）
  });

  it('参数超范围会被夹回（面板拖动/手改 JSON 都不该造出非法效果）', () => {
    const fx = buildFromTemplate('magic-circle', { radius: -100, count: 1e9, duration: 1 });
    expect(fx.layers[0].placement.params.radius).toBeGreaterThanOrEqual(0.2);
    expect(fx.layers[0].emit.count).toBeLessThanOrEqual(100000);
    expect(fx.duration).toBeGreaterThanOrEqual(200);
    expect(Number.isFinite(fx.layers[0].placement.params.radius)).toBe(true);
  });

  it('非法参数（NaN/字符串）回落到默认值，不产生 NaN', () => {
    const fx = normalizeEffect(buildFromTemplate('magic-circle', { radius: 'abc', spinSpeed: NaN }));
    expect(Number.isFinite(fx.layers[0].placement.params.radius)).toBe(true);
    const spin = fx.layers[0].behaviors.find(x => x.type === 'spin');
    expect(Number.isFinite(spin.params.speed)).toBe(true);
  });
});

describe('模板：必须能编译（不能只是数据结构好看）', () => {
  it('魔法阵（双层：外环+内环）能编译出脚本（additive 完整支持，无任何提示）', () => {
    const fx = normalizeEffect(buildFromTemplate('magic-circle'));
    const { functions, issues } = compileEffectLayers(fx);
    expect(issues).toEqual([]);
    expect(functions).toHaveLength(2);            // 两层各一个函数对象
    expect(functions[0].blend).toBe('additive');
    expect(functions[1].blend).toBe('additive');
    expect(functions[0].st).toBe(0);
    expect(functions[0].duration).toBe(fx.duration);
    expect(fx.layers.map(l => l.name)).toEqual(['外环', '内环']);
  });

  it('把混合改成 normal 之后模板立刻能编译（说明模板本身没有别的不可表达写法）', () => {
    const fx = normalizeEffect(buildFromTemplate('magic-circle'));
    fx.layers[0].blend = 'normal';
    const { functions, issues } = compileEffectLayers(fx);
    expect(issues).toEqual([]);
    expect(functions).toHaveLength(2);
    expect(functions[0].source.length).toBeGreaterThan(100);
    expect(functions[0].st).toBe(0);
    expect(functions[0].duration).toBe(fx.duration);
  });

  it('护盾（球壳 + 呼吸）同样只要能过混合这一关就能编译', () => {
    const fx = normalizeEffect(buildFromTemplate('shield'));
    fx.layers[0].blend = 'normal';
    const { functions, issues } = compileEffectLayers(fx);
    expect(issues).toEqual([]);
    expect(functions).toHaveLength(1);
  });
});

describe('模板：汇聚施法（脚本层）', () => {
  const cc = (params) => normalizeEffect(buildFromTemplate('converge-cast', params));

  it('参数落到各图层上：阶段拆三层（汇聚/引力球/光柱），变量按层注入', () => {
    const a = cc({ duration: 8000, count: 600, radius: 6, gravity: 60, fireMs: 4000, beamSpeed: 50, beamLen: 30, size: 0.9 });
    const b = cc({});
    expect(a.duration).toBe(8000);
    expect(b.duration).toBe(5200);
    // 跨层汇总变量（各层只带自己用的变量）
    const baseOf = (fx) => Object.fromEntries(fx.layers.flatMap(l => l.vars).map(v => [v.name, v.base]));
    expect(baseOf(a)).toEqual({ mc: 600, rr: 6, gv: 60, fms: 4000, sz: 0.9, bs: 50, bl: 30 });
    // 缺省：开火 2860ms、时长 5200ms
    expect(baseOf(b).fms).toBe(2860);
    expect(baseOf(b).bs).toBe(42);
    expect(baseOf(b).sz).toBe(0.44);
    expect(b.layers).toHaveLength(3);
    expect(b.layers.map(l => l.name)).toEqual(['汇聚粒子', '引力球', '开火光柱']);
    for (const l of b.layers) {
      expect(l.blend).toBe('additive');
      expect(l.kind).toBe('script');
      expect(l.source.length).toBeGreaterThan(500);
    }
  });

  it('开火时刻夹在时长内（至少留 300ms 给光柱），非法参数回退不产生 NaN', () => {
    const early = cc({ duration: 1000, fireMs: 100 });
    expect(early.layers.flatMap(l => l.vars).find(v => v.name === 'fms').base).toBe(400);
    const late = cc({ duration: 1000, fireMs: 9999 });
    expect(late.layers.flatMap(l => l.vars).find(v => v.name === 'fms').base).toBe(700);
    const junk = cc({ radius: 'abc', gravity: NaN, size: NaN });
    for (const v of junk.layers.flatMap(l => l.vars)) expect(Number.isFinite(v.base)).toBe(true);
  });

  it('能编译出每层一个带 vars 的 additive 函数对象（导出链无提示）', () => {
    const fx = cc({});
    const { functions, issues } = compileEffectLayers(fx);
    expect(issues).toEqual([]);
    expect(functions).toHaveLength(3);
    for (const f of functions) expect(f.blend).toBe('additive');
    expect(functions[0].vars.mc).toEqual({ base: 900, kf: [] });
    expect(functions[2].vars.bs).toEqual({ base: 42, kf: [] });
    expect(functions[0].duration).toBe(fx.duration);
    // 校验层面：脚本层 blend 现在也是合法字段
    expect(blockingIssues(validateProject({ effects: [fx], timeline: { blocks: [] }, textures: [], meshes: [] }))).toEqual([]);
  });

  it('预览跑得起来且分阶段有画面（登场→绕转→光柱），全程无 NaN', async () => {
    const { previewEffectGroupedCached, clearEffectPreviewCache } = await import('../../src/effects/effect-preview.js');
    clearEffectPreviewCache();
    const fx = cc({});
    const shots = [300, 1500, 2860, 2900, 3300, fx.duration - 1];
    for (const t of shots) {
      const r = previewEffectGroupedCached(fx, t);   // 常驻槽增量推进：只在首帧从 0 重跑
      expect(r.errors, 't=' + t + ' ' + r.errors.join(';')).toEqual([]);
      expect(r.truncated).toBe(false);
      expect(r.count).toBeGreaterThan(0);
      const positions = new Float32Array(r.count * 3);
      positions.set(r.normal.positions.subarray(0, r.normal.count * 3));
      positions.set(r.additive.positions.subarray(0, r.additive.count * 3), r.normal.count * 3);
      for (let i = 0; i < positions.length; i++) expect(Number.isFinite(positions[i]), 'pos t=' + t).toBe(true);
    }
    expect(previewEffectGroupedCached(fx, fx.duration).count).toBe(0);
    const early = previewEffectGroupedCached(fx, 300);
    const orbit = previewEffectGroupedCached(fx, 2200);
    const fire = previewEffectGroupedCached(fx, 3200);
    const posOf = (g) => {
      const out = new Float32Array(g.count * 3);
      out.set(g.normal.positions.subarray(0, g.normal.count * 3));
      out.set(g.additive.positions.subarray(0, g.additive.count * 3), g.normal.count * 3);
      return Array.from(out);
    };
    expect(Array.from(posOf(early))).not.toEqual(posOf(orbit));
    expect(Array.from(posOf(orbit))).not.toEqual(posOf(fire));
    // 光柱沿 +Z：开火后存在 z 显著大于汇聚半径的粒子
    const farZ = Math.max(...posOf(fire).filter((_, i) => i % 3 === 2));
    expect(farZ).toBeGreaterThan(4);
    clearEffectPreviewCache();
  }, 30000);
});
