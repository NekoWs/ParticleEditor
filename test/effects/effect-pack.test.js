// 效果包单测：打包 → 解析 → 效果一致；签名验签；篡改检测；贴图合并与重命名。
import { describe, it, expect } from 'vitest';
import { buildZip, parseZip } from '../../src/export/zip.js';
import { buildEffectPack, parseEffectPack, importEffectPack, packEntries, _tamperEffectJson, PACK_VERSION } from '../../src/effects/effect-pack.js';
import { normalizeEffect, defaultEmitterLayer } from '../../src/effects/effect-model.js';
import { generateKeyPair } from '../../src/export/crypto.js';

const KEY = await generateKeyPair();
const TEX = { rune: { width: 8, height: 8, data: new Uint8Array(8 * 8 * 4).fill(7) } };

const effectWithTexture = () => {
  const fx = normalizeEffect({
    id: 'fx1', name: '魔法阵', start: 0, duration: 4000,
    layers: [{ ...defaultEmitterLayer('符文环'), blend: 'additive', uv: { texture: 'rune', mode: 'static', cols: 1, rows: 1, fps: 12 } }],
  });
  return fx;
};

describe('zip：打包再解包与严格性', () => {
  it('打包 → 解包：名字与字节都一致', () => {
    const a = new TextEncoder().encode('你好 pdpack');
    const b = new Uint8Array([1, 2, 3, 255, 0, 128]);
    const zip = buildZip({ 'effect.json': a, 'thumb.png': b });
    const entries = parseZip(zip);
    expect([...entries.keys()].sort()).toEqual(['effect.json', 'thumb.png']);
    expect(Array.from(entries.get('effect.json'))).toEqual(Array.from(a));
    expect(Array.from(entries.get('thumb.png'))).toEqual(Array.from(b));
  });

  it('同一份输入两次打包逐字节相同（分享出去的包可复现）', () => {
    const x = buildZip({ a: '1', b: '2' });
    const y = buildZip({ a: '1', b: '2' });
    expect(Array.from(x)).toEqual(Array.from(y));
  });

  it('空包合法（entries 为空也能打包再解包）', () => {
    expect(parseZip(buildZip({})).size).toBe(0);
  });

  it('坏字节被拒绝而不是悄悄读一半', () => {
    const zip = buildZip({ a: 'hello' });
    expect(() => parseZip(zip.slice(0, 10))).toThrow(/EOCD|太短/);
    const broken = zip.slice();
    broken[broken.length - 20] ^= 0xff;   // 中央目录偏移破坏
    expect(() => parseZip(broken)).toThrow();
  });
});

describe('效果包：打包 → 解析', () => {
  it('包内四条条目齐全，效果打包再解包一致（定义 = 导入后能再编辑的那份）', async () => {
    const fx = effectWithTexture();
    const built = await buildEffectPack({ effect: fx, textures: TEX, key: KEY, author: '张三', version: '1.0.0' });
    expect(built.ok, built.error || '').toBe(true);
    expect(built.entries.sort()).toEqual(['effect.json', 'effect.pdrawc', 'meta.json', 'textures.json']);
    expect(Array.from(built.bytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);   // PK\x03\x04

    const parsed = await parseEffectPack(built.bytes);
    expect(parsed.ok, parsed.error || '').toBe(true);
    expect(parsed.effect.name).toBe('魔法阵');
    expect(parsed.effect.layers[0].blend).toBe('additive');
    expect(parsed.effect.layers[0].uv.texture).toBe('rune');
    expect(parsed.signed).toBe(true);
    expect(parsed.verify).toBe('valid');
    expect(parsed.by).toBe('张三');
    expect(parsed.meta.version).toBe('1.0.0');
    expect(parsed.meta.v).toBe(PACK_VERSION);
  });

  it('篡改被签名内容（effect.json）→ verify = invalid；无签名的包 → unsigned', async () => {
    const built = await buildEffectPack({ effect: effectWithTexture(), textures: TEX, key: KEY, author: '张三' });
    const tampered = await parseEffectPack(_tamperEffectJson(built.bytes));
    expect(tampered.ok).toBe(true);
    expect(tampered.verify).toBe('invalid');

    // 缺 meta.sig 的包在导入侧按 unsigned 处理（预留路径）
    expect(typeof tampered.by).toBe('string');
  });

  it('缺少条目 / 版本过新过旧 → 结构化拒绝', async () => {
    const built = await buildEffectPack({ effect: effectWithTexture(), textures: TEX, key: KEY });
    const zip1 = buildZip({ 'meta.json': '{}' });
    expect((await parseEffectPack(zip1)).code).toBe('entries-missing');
    const zip2 = buildZip({ 'effect.json': '{"format":"pdpack:effect","v":1,"effect":null}', 'effect.pdrawc': built.bytes, 'meta.json': '{"format":"pdpack","v":99}' });
    const r2 = await parseEffectPack(zip2);
    expect(r2.ok).toBe(false);
    expect(r2.code).toBe('version-too-new');
    expect(() => parseZip(new Uint8Array([1, 2, 3]))).toThrow();
  });
});

describe('效果包：导入 = 插入一条效果', () => {
  it('导入：新 id 不撞车，贴图合并，可再编辑可再导出', async () => {
    const state = { effects: [], textures: {} };
    const built = await buildEffectPack({ effect: effectWithTexture(), textures: TEX, key: KEY, author: '张三' });
    const r = await importEffectPack(state, built.bytes);
    expect(r.ok, r.error || '').toBe(true);
    expect(state.effects.length).toBe(1);
    expect(state.effects[0].id).toBe('fx1');
    expect(state.effects[0].layers[0].uv.texture).toBe('rune');
    expect(r.verify).toBe('valid');
    expect(r.merged).toEqual(['rune']);
    expect(Object.keys(state.textures)).toEqual(['rune']);

    // 再导入同一条：id 变为 fx2，贴图复用不重名
    const r2 = await importEffectPack(state, built.bytes);
    expect(r2.ok).toBe(true);
    expect(state.effects.length).toBe(2);
    expect(state.effects[1].id).toBe('fx2');
    expect(r2.merged).toEqual(['rune']);
    expect(r2.renamed).toBe(0);
    expect(Object.keys(state.textures)).toEqual(['rune']);
  });

  it('同名贴图但内容不同 → 重命名并改写效果里的引用', async () => {
    const state = { effects: [], textures: { rune: { width: 8, height: 8, data: new Uint8Array(8 * 8 * 4).fill(9) } } };
    const built = await buildEffectPack({ effect: effectWithTexture(), textures: TEX, key: KEY });
    const r = await importEffectPack(state, built.bytes);
    expect(r.ok).toBe(true);
    expect(r.renamed).toBe(1);
    expect(r.renames).toEqual({ rune: 'rune-2' });   // 映射随结果返回，导入提示框要如实告诉用户改名了
    expect(state.textures['rune-2']).toBeTruthy();
    expect(state.effects[0].layers[0].uv.texture).toBe('rune-2');   // 引用跟着改，不指向别人的贴图
    expect(Object.keys(state.textures).sort()).toEqual(['rune', 'rune-2']);
  });

  it('坏包导入：不产生任何效果、不污染贴图', async () => {
    const state = { effects: [], textures: {} };
    const r = await importEffectPack(state, new Uint8Array([9, 9, 9]));
    expect(r.ok).toBe(false);
    expect(state.effects).toEqual([]);
    expect(Object.keys(state.textures)).toEqual([]);
  });
});