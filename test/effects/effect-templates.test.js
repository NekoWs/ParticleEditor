// 内置模板单测：参数数量约束、每个参数真的落到效果上、产出的就是普通效果、
// 以及「模板必须可编译」——模板里用了编译链不支持的写法就会在这里报错。
import { describe, it, expect } from 'vitest';
import { EFFECT_TEMPLATES, findTemplate, templateDefaults, buildFromTemplate } from '../../src/effects/effect-templates.js';
import { normalizeEffect, validateProject, blockingIssues } from '../../src/effects/effect-model.js';
import { compileEffectLayers } from '../../src/effects/effect-export.js';
import { LANGS } from '../../src/i18n/langs.js';

const TPL_IDS = ['magic-circle', 'shield'];

describe('模板：注册表', () => {
  it('魔法阵与护盾都在，且 id 唯一', () => {
    expect(EFFECT_TEMPLATES.map(t => t.id)).toEqual(TPL_IDS);
    expect(new Set(EFFECT_TEMPLATES.map(t => t.id)).size).toBe(EFFECT_TEMPLATES.length);
  });

  it('每个模板都有名字/说明的 i18n 键与 5–8 个参数（模板不是第二个参数面板）', () => {
    for (const t of EFFECT_TEMPLATES) {
      expect(t.nameKey).toMatch(/^tpl\./);
      expect(t.descKey).toMatch(/^tpl\./);
      expect(t.params.length, t.id + ' 参数个数').toBeGreaterThanOrEqual(5);
      expect(t.params.length, t.id + ' 参数个数').toBeLessThanOrEqual(8);
    }
  });

  it('参数定义完整（key/labelKey/def 都有，min/max 合法）', () => {
    for (const t of EFFECT_TEMPLATES) {
      for (const p of t.params) {
        expect(p.key, t.id).toBeTruthy();
        expect(p.labelKey, t.id + '.' + p.key).toMatch(/^tpl\./);
        expect(p.def, t.id + '.' + p.key).not.toBeUndefined();
        if (p.min != null && p.max != null) expect(p.min).toBeLessThan(p.max);
      }
    }
  });

  it('模板的名字/说明/参数标签都有中英文案（少一个界面就会露出裸键名）', () => {
    const missing = [];
    for (const t of EFFECT_TEMPLATES) {
      for (const k of [t.nameKey, t.descKey, ...t.params.map(p => p.labelKey)]) {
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
  it('每个模板造出来的效果都能被补成合法结构且校验无 error', () => {
    for (const id of TPL_IDS) {
      const fx = normalizeEffect(buildFromTemplate(id));
      const project = { effects: [fx], timeline: { blocks: [] }, textures: [], meshes: [] };
      expect(blockingIssues(validateProject(project)), id).toEqual([]);
      expect(fx.layers.length).toBeGreaterThan(0);
      expect(fx.duration).toBeGreaterThan(0);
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
