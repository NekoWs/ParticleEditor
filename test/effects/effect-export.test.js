// 导出骨架单测：层 → 函数对象的映射、时间轴块 → st/duration、**表达不了的字段必须显式报错**、
// 以及产物真的能被容器解码/验签（不是「生成了一个文件」就算过）。
import { describe, it, expect } from 'vitest';
import {
  EffectExportError, flatEmitterOf, compileEffectLayers, exportEffectAsPdrawc, exportProjectAsPdrawc,
} from '../../src/effects/effect-export.js';
import { defaultEffect, defaultEmitterLayer, defaultScriptLayer, normalizeEffect } from '../../src/effects/effect-model.js';
import { decodePdrawc, verifyPdrawc, PDRAWC_VERSION } from '../../src/export/pdrawc.js';
import { generateKeyPair } from '../../src/export/crypto.js';

const KEY = await generateKeyPair();

// 一张 64×32 的贴图记录（层 uv 引用它时必须提供，否则 texture-missing）
const TEX = { rune: { width: 64, height: 32, data: new Uint8ClampedArray(64 * 32 * 4).fill(200) } };

function effectWith(layer, extra = {}) {
  const fx = defaultEffect('测试效果', 'fx1');
  return normalizeEffect({ ...fx, layers: [layer], ...extra });
}

describe('导出骨架：发射器层 → 函数对象', () => {
  it('一层编译出一个函数对象，时间轴块映射成 st/duration', () => {
    const fx = effectWith({ ...defaultEmitterLayer('外环'), placement: { type: 'ring', params: { count: 64, radius: 2, y: 0 } } }, { start: 1500, duration: 3000 });
    const { functions, issues } = compileEffectLayers(fx);
    expect(issues).toEqual([]);
    expect(functions).toHaveLength(1);
    expect(functions[0].id).toBe('fx1:0');
    expect(functions[0].name).toContain('外环');
    expect(functions[0].st).toBe(1500);        // 效果在时间轴上的起点
    expect(functions[0].duration).toBe(3000);  // 效果块的长度
    expect(functions[0].source).toContain('func setup()');
  });

  it('多层各自成一个函数对象，id 唯一', () => {
    const fx = normalizeEffect({
      id: 'fx1', name: '护盾', start: 0, duration: 2000,
      layers: [defaultEmitterLayer('A'), defaultEmitterLayer('B'), defaultScriptLayer('C')].map((l, i) => i === 2 ? { ...l, source: 'func setup() {\n}\n' } : l),
    });
    const { functions, issues } = compileEffectLayers(fx);
    expect(issues).toEqual([]);
    expect(functions.map(f => f.id)).toEqual(['fx1:0', 'fx1:1', 'fx1:2']);
    expect(new Set(functions.map(f => f.id)).size).toBe(3);
  });

  it('关掉的层不导出（明确意图，不是悄悄降级）', () => {
    const layer = { ...defaultEmitterLayer('关掉的'), enabled: false };
    const { functions, issues } = compileEffectLayers(effectWith(layer));
    expect(issues).toEqual([]);
    expect(functions).toEqual([]);
  });

  it('排布参数覆盖发射参数（与 defaultEmitter 同序），且带上效果时长', () => {
    const layer = defaultEmitterLayer();
    const flat = flatEmitterOf(layer, { duration: 4321 });
    expect(flat.placement).toBe('ring');
    expect(flat.duration).toBe(4321);
    expect(flat.count).toBe(layer.placement.params.count);   // ring 的 count 覆盖了 emit.count
    expect(flat.radius).toBe(layer.placement.params.radius);
  });

  it('行为按勾选过滤后进编译（关掉的行为不出现）', () => {
    const layer = defaultEmitterLayer();
    layer.behaviors = [
      { type: 'spin', on: true, params: {} },
      { type: 'jitter', on: false, params: {} },
    ];
    const { functions, issues } = compileEffectLayers(effectWith(layer));
    expect(issues).toEqual([]);
    expect(functions[0].source).toContain('spin');
    expect(functions[0].source).not.toContain('jitter');
  });

  it('曲线只认行为参数：emit.* 曲线显式报错（否则会被 F() 悄悄编译成 0）', () => {
    const plain = effectWith(defaultEmitterLayer());
    const l = defaultEmitterLayer();
    l.curves = [{ target: 'emit.scale', curve: { type: 'keys', keys: [[0, 0.2], [1000, 1.5]] } }];
    const b = compileEffectLayers(effectWith(l));
    expect(b.issues.map(i => i.code)).toContain('curve-target-unsupported');
    expect(b.functions).toHaveLength(0);            // 不许「照常导出、曲线悄悄变 0」
    expect(compileEffectLayers(plain).issues).toEqual([]);
  });

  it('行为参数上的曲线是真的生效的（编译链现在支持的唯一曲线位置）', () => {
    const mk = (amp) => {
      const l = defaultEmitterLayer();
      l.behaviors = [{ type: 'wave', on: true, params: { amp, freq: 1, speed: 1 } }];
      return effectWith(l);
    };
    const flatAmp = compileEffectLayers(mk(1));
    const curvedAmp = compileEffectLayers(mk({ type: 'keys', keys: [[0, 0], [1000, 2]] }));
    expect(flatAmp.issues).toEqual([]);
    expect(curvedAmp.issues).toEqual([]);
    expect(curvedAmp.functions[0].source).not.toBe(flatAmp.functions[0].source);
  });

  it('曲线 target 不认识时显式报错', () => {
    const l = defaultEmitterLayer();
    l.curves = [{ target: 'emit.不存在', curve: { type: 'const', v: 1 } }];
    const { issues } = compileEffectLayers(effectWith(l));
    expect(issues.map(i => i.code)).toContain('curve-target-unknown');
  });
});

describe('导出骨架：表达不了的字段必须报错（绝不悄悄降级）', () => {
  it('加法混合完整支持：不再有任何提示，层照常产出且 blend 进容器', () => {
    const l = defaultEmitterLayer();
    l.blend = 'additive';
    const { functions, issues } = compileEffectLayers(effectWith(l));
    expect(issues).toEqual([]);                  // 播放端已实现 additive 管线，不再 warn
    expect(functions).toHaveLength(1);
    expect(functions[0].blend).toBe('additive');
  });

  it('加法混合的产物在容器里真的带上了 additive（flags bit7 写进去能读回）', async () => {
    const l = defaultEmitterLayer();
    l.blend = 'additive';
    const bytes = await exportEffectAsPdrawc(effectWith(l), { key: KEY });
    const d = await decodePdrawc(bytes);
    expect(d.functions[0].blend).toBe('additive');
    // 对照组：普通混合写出来是 normal，且两边的字节不同（说明这一位真的写进文件了）
    const bytes2 = await exportEffectAsPdrawc(effectWith(defaultEmitterLayer()), { key: KEY });
    const d2 = await decodePdrawc(bytes2);
    expect(d2.functions[0].blend).toBe('normal');
    expect(Array.from(bytes)).not.toEqual(Array.from(bytes2));
  });

  it('层贴图能导出：uv 走容器的像素级字段，PNG 内嵌进文件', async () => {
    const l = defaultEmitterLayer();
    l.uv = { texture: 'rune', mode: 'animated', cols: 4, rows: 2, fps: 20 };
    const fx = effectWith(l);
    const { functions, issues } = compileEffectLayers(fx, { textures: TEX });
    expect(issues.filter(i => i.level === 'error')).toEqual([]);
    expect(functions).toHaveLength(1);
    // 按 constants.defaultUV 的约定：uvSize 0 = 铺满整张；动画模式用 uvStep 给每帧格子；maxFrame 1 = 自动帧数
    expect(functions[0].uv).toEqual({
      texture: 'rune', mode: 'animated', texSize: [64, 32], uvStart: [0, 0], uvSize: [0, 0],
      uvStep: [16, 16], fps: 20, maxFrame: 1, loop: true,
    });
    const bytes = await exportEffectAsPdrawc(fx, { key: KEY, textures: TEX });
    const d = await decodePdrawc(bytes);
    expect(d.textures.map(t => t.name)).toEqual(['rune']);
    expect(d.textures[0].png.length).toBeGreaterThan(0);      // PNG 真的内嵌了
    expect(d.functions[0].uv.textureIndex).toBe(0);
    expect(d.functions[0].uv.texSize).toEqual([64, 32]);
    expect(d.functions[0].uv.uvStep).toEqual([16, 16]);
    expect(d.functions[0].uv.mode).toBe('animated');
    expect(d.functions[0].uv.fps).toBe(20);
  });

  it('静态贴图：uvStep 为 0（不逐帧移动），fps 归 1', () => {
    const l = defaultEmitterLayer();
    l.uv = { texture: 'rune', mode: 'static', cols: 4, rows: 4, fps: 20 };
    const { functions } = compileEffectLayers(effectWith(l), { textures: TEX });
    expect(functions[0].uv.uvStep).toEqual([0, 0]);
    expect(functions[0].uv.fps).toBe(1);
  });

  it('引用了没提供的贴图 → texture-missing（不许悄悄变成「无贴图」）', () => {
    const l = defaultEmitterLayer();
    l.uv = { texture: '不存在的贴图', mode: 'static', cols: 1, rows: 1, fps: 12 };
    const { functions, issues } = compileEffectLayers(effectWith(l), { textures: TEX });
    expect(issues.map(i => i.code)).toContain('texture-missing');
    expect(issues[0].detail).toBe('不存在的贴图');
    expect(functions).toHaveLength(0);
  });

  it('贴图记录本身坏了（像素数与尺寸不符）→ texture-invalid', () => {
    const l = defaultEmitterLayer();
    l.uv = { texture: 'bad', mode: 'static', cols: 1, rows: 1, fps: 12 };
    const { functions, issues } = compileEffectLayers(effectWith(l), {
      textures: { bad: { width: 4, height: 4, data: new Uint8ClampedArray(10) } },
    });
    expect(issues.map(i => i.code)).toContain('texture-invalid');
    expect(functions).toHaveLength(0);
  });

  it('mesh 排布 → placement-mesh-unimplemented', () => {
    const l = defaultEmitterLayer();
    l.placement = { type: 'mesh', params: { meshId: 'm1', mode: 'surface', count: 128 } };
    const { issues } = compileEffectLayers(effectWith(l));
    expect(issues.map(i => i.code)).toContain('placement-mesh-unimplemented');
  });

  it('脚本层空 source 报错；有 source 则原样进容器', () => {
    const empty = compileEffectLayers(effectWith(defaultScriptLayer()));
    expect(empty.issues.map(i => i.code)).toContain('script-source-empty');
    const ok = compileEffectLayers(effectWith({ ...defaultScriptLayer(), source: 'func setup() {\n}\n' }));
    expect(ok.issues).toEqual([]);
    expect(ok.functions[0].source).toBe('func setup() {\n}\n');
  });

  it('脚本层 vars 映射进容器（名字合法即进容器，不再有暴露开关；kf 来自层轨道）；发射器层恒为空对象', () => {
    const script = {
      ...defaultScriptLayer(),
      source: 'func setup() {\n}\n',
      vars: [
        { name: 'speed' },
        { name: 'hidden' },
        { name: '1bad' },
        { name: 'bob', base: 2 },
      ],
      tracks: { 'vars.bob': { kf: [[0, 2], [500, 4]] } },
    };
    const { functions, issues } = compileEffectLayers(effectWith(script));
    expect(issues).toEqual([]);
    expect(functions[0].vars).toEqual({
      speed: { base: 0, kf: [] },
      hidden: { base: 0, kf: [] },
      bob: { base: 2, kf: [[0, 2], [500, 4]] },
    });
    const emitter = compileEffectLayers(effectWith(defaultEmitterLayer()));
    expect(emitter.functions[0].vars).toEqual({});
  });

  it('脚本层语法错 → warn（如实提示但不挡导出，编辑器不改脚本的意思）', () => {
    const { functions, issues } = compileEffectLayers(effectWith({ ...defaultScriptLayer(), source: 'func setup( {' }));
    expect(functions.length).toBe(1);
    const w = issues.find(i => i.code === 'script-parse-warning');
    expect(w).toBeTruthy();
    expect(w.level).toBe('warn');
    expect(w.detail.length).toBeGreaterThan(0);
  });

  it('导出入口在有问题时抛 EffectExportError 且不产出字节', async () => {
    const l = defaultEmitterLayer();
    l.uv = { texture: '没提供的贴图', mode: 'static', cols: 1, rows: 1, fps: 12 };
    await expect(exportEffectAsPdrawc(effectWith(l), { key: KEY })).rejects.toBeInstanceOf(EffectExportError);
    try {
      await exportEffectAsPdrawc(effectWith(l), { key: KEY });
    } catch (e) {
      expect(e.issues[0].code).toBe('texture-missing');
      expect(e.message).toContain('layers[0]');
    }
  });

  it('没有签名密钥时明确拒绝（不生成未签名文件）', async () => {
    await expect(exportEffectAsPdrawc(effectWith(defaultEmitterLayer()), {})).rejects.toThrow(/签名密钥/);
  });
});

describe('导出骨架：产物真的能用', () => {
  it('单效果导出：可解码、版本号正确、函数对象带 st/duration', async () => {
    const fx = effectWith({ ...defaultEmitterLayer('外环'), placement: { type: 'disc', params: { count: 32, radius: 1.5 } } }, { start: 500, duration: 2500 });
    const bytes = await exportEffectAsPdrawc(fx, { key: KEY });
    expect(bytes.length).toBeGreaterThan(0);
    const d = await decodePdrawc(bytes);
    expect(d.version).toBe(PDRAWC_VERSION);
    expect(d.functions).toHaveLength(1);
    expect(d.functions[0].st).toBe(500);
    expect(d.functions[0].duration).toBe(2500);
    expect(d.functions[0].source).toContain('func setup()');
  });

  it('产物带着有效签名（能被验签）', async () => {
    const bytes = await exportEffectAsPdrawc(effectWith(defaultEmitterLayer()), { key: KEY });
    const v = await verifyPdrawc(bytes);
    expect(v === true || (v && v.ok === true), JSON.stringify(v)).toBe(true);
  });

  it('工程整包 = 所有效果的函数对象合集（顺序按效果、按层）', async () => {
    // 注意：容器里的函数对象**不带 id/name**（那是编辑器侧的概念，见 pdrawc.js 的编码段），
    // 所以这里用 st/duration 来断言「哪一层的产物排在哪」。
    const p = {
      effects: [
        normalizeEffect({ ...defaultEffect('A', 'fx1'), start: 0, duration: 2000, layers: [defaultEmitterLayer('a1'), defaultEmitterLayer('a2')] }),
        normalizeEffect({ ...defaultEffect('B', 'fx2'), start: 1500, duration: 1234, layers: [defaultEmitterLayer('b1')] }),
      ],
      timeline: { blocks: [] }, textures: [], meshes: [],
    };
    const bytes = await exportProjectAsPdrawc(p, { key: KEY });
    const d = await decodePdrawc(bytes);
    expect(d.functions).toHaveLength(3);
    expect(d.functions.map(f => f.st)).toEqual([0, 0, 1500]);
    expect(d.functions.map(f => f.duration)).toEqual([2000, 2000, 1234]);
    for (const f of d.functions) expect(f.source).toContain('func setup()');
  });

  it('空工程也能导出（没有效果 = 空容器，而不是报错）', async () => {
    const bytes = await exportProjectAsPdrawc({ effects: [], timeline: { blocks: [] }, textures: [], meshes: [] }, { key: KEY });
    const d = await decodePdrawc(bytes);
    expect(d.functions).toHaveLength(0);
  });

  it('一层有问题时整包都不导出（不许导出一半）', async () => {
    const bad = defaultEmitterLayer('坏的');
    bad.uv = { texture: '没提供的贴图', mode: 'static', cols: 1, rows: 1, fps: 12 };
    const p = {
      effects: [
        normalizeEffect({ ...defaultEffect('好的', 'fx1'), layers: [defaultEmitterLayer('ok')] }),
        normalizeEffect({ ...defaultEffect('坏的', 'fx2'), layers: [bad] }),
      ],
      timeline: { blocks: [] }, textures: [], meshes: [],
    };
    await expect(exportProjectAsPdrawc(p, { key: KEY })).rejects.toBeInstanceOf(EffectExportError);
  });
});
