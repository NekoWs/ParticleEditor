// 效果包（.pdpack）：zip 容器，条目 effect.json / effect.pdrawc / textures.json / meta.json。
// Ed25519 对 UTF8(effect.json)+pdrawc 字节签名（只防篡改、不承诺内容保护）；结构/版本/CRC 不对一律报错。

import { buildZip, parseZip } from '../export/zip.js';
import { normalizeEffect } from './effect-model.js';
import { exportEffectAsPdrawc } from './effect-export.js';
import { readPubKeyBase64 } from '../export/pdrawc.js';
import { signData, verifyData, bytesToBase64, base64ToBytes } from '../export/crypto.js';
import { nextEffectId } from './effect-actions.js';

export const PACK_FORMAT = 'pdpack';
export const PACK_VERSION = 1;

const te = new TextEncoder();
const td = new TextDecoder();

/**
 * 打包一条效果。textures = { 名: {width,height,data} }（层 uv 引用的必须提供）。
 * @returns {Promise<{ok:true, bytes:Uint8Array, entries:string[]} | {ok:false, error:string}>}
 */
export async function buildEffectPack({ effect, textures = {}, key, author = '', version = '' }) {
  if (!effect || !Array.isArray(effect.layers)) return { ok: false, error: '效果不可用' };
  if (!key || !key.private) return { ok: false, error: '需要签名密钥（state.key）' };
  const fx = normalizeEffect(effect);

  let pdrawc;
  try {
    pdrawc = await exportEffectAsPdrawc(fx, { key, textures });
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
  const effectJson = JSON.stringify({ format: 'pdpack:effect', v: 1, effect: fx });
  const effectBytes = te.encode(effectJson);

  // 被签名的数据 = 可编辑定义 + 可播放资产（绑一起：改哪一个都验不过）
  const signed = new Uint8Array(effectBytes.length + pdrawc.length);
  signed.set(effectBytes, 0);
  signed.set(pdrawc, effectBytes.length);
  const sig = await signData(key.private, signed);   // Uint8Array
  const sigB64 = bytesToBase64(sig);               // meta 里存 base64（JSON 可序列化）

  const texEntries = {};
  for (const [name, t] of Object.entries(textures || {})) {
    texEntries[name] = { width: t.width, height: t.height, dataBase64: bytesToBase64(t.data) };
  }

  const meta = { format: PACK_FORMAT, v: PACK_VERSION, name: fx.name, author, version, sig: sigB64, thumb: false };
  const entries = {
    'effect.json': effectJson,
    'effect.pdrawc': pdrawc,
    'textures.json': JSON.stringify(texEntries),
    'meta.json': JSON.stringify(meta),
  };
  return { ok: true, bytes: buildZip(entries), entries: Object.keys(entries) };
}

/**
 * 解析 + 验签。
 * @returns {Promise<{ok:true, effect, meta, signed:boolean, verify:'valid'|'invalid'|'unsigned', by:string} | {ok:false, code, error}>}
 */
export async function parseEffectPack(bytes) {
  let entries;
  try {
    entries = parseZip(bytes);
  } catch (e) {
    return { ok: false, code: 'zip-invalid', error: String(e && e.message || e) };
  }
  const jsonBytes = entries.get('effect.json');
  const pdrawc = entries.get('effect.pdrawc');
  if (!jsonBytes || !pdrawc) return { ok: false, code: 'entries-missing', error: '包里缺少 effect.json / effect.pdrawc' };

  let effectRaw;
  try {
    effectRaw = JSON.parse(td.decode(jsonBytes));
  } catch (e) {
    return { ok: false, code: 'effect-json-invalid', error: 'effect.json 解析失败' };
  }
  if (!effectRaw || effectRaw.format !== 'pdpack:effect') {
    return { ok: false, code: 'effect-format-unknown', error: 'effect.json 的格式标识不对' };
  }
  const effect = normalizeEffect(effectRaw.effect);

  let meta = null;
  const metaBytes = entries.get('meta.json');
  if (metaBytes) {
    try { meta = JSON.parse(td.decode(metaBytes)); } catch (e) { meta = null; }
  }
  if (!meta || meta.format !== PACK_FORMAT) return { ok: false, code: 'meta-missing', error: '包里缺少 meta.json' };
  if (Number(meta.v) > PACK_VERSION) return { ok: false, code: 'version-too-new', error: '效果包版本过新：v' + meta.v };
  if (Number(meta.v) < PACK_VERSION) return { ok: false, code: 'version-too-old', error: '效果包版本过旧：v' + meta.v };

  // 验签：从 pdrawc 里读公钥（播放端也用它），对「定义 + 资产」两块数据一起验证
  let signed = false, verify = 'unsigned', by = meta.author || '';
  if (meta.sig) {
    signed = true;
    try {
      const pub = readPubKeyBase64(pdrawc);
      const signedData = new Uint8Array(jsonBytes.length + pdrawc.length);
      signedData.set(jsonBytes, 0);
      signedData.set(pdrawc, jsonBytes.length);
      const ok = await verifyData(pub, signedData, base64ToBytes(meta.sig));   // verifyData 只认 BufferSource
      verify = ok ? 'valid' : 'invalid';
    } catch (e) {
      verify = 'invalid';
    }
  }
  return { ok: true, effect, meta, signed, verify, by };
}

// 读回 textures.json（RGBA 原始字节）。解析失败必须显式报错——悄悄返回空表会
// 让导入的贴图凭空消失，直到导出才报 texture-missing（绝不悄悄读一半）。
function packTextures(entries) {
  const raw = entries.get('textures.json');
  if (!raw) return { ok: true, textures: {} };
  try {
    const obj = JSON.parse(td.decode(raw));
    const out = {};
    for (const [name, t] of Object.entries(obj)) {
      out[name] = { width: t.width, height: t.height, data: base64ToBytes(t.dataBase64) };
    }
    return { ok: true, textures: out };
  } catch (e) {
    return { ok: false, code: 'textures-invalid', error: 'textures.json 解析失败：' + (e && e.message ? e.message : String(e)) };
  }
}

/** 把效果里引用的贴图名按重命名表重写。 */
function remapEffectTextures(effect, rename) {
  for (const layer of effect.layers || []) {
    if (layer.kind === 'emitter' && layer.uv && layer.uv.texture && rename[layer.uv.texture]) {
      layer.uv.texture = rename[layer.uv.texture];
    }
  }
}

/**
 * 导入效果包：解析 + 验签 + 插入一条效果（新 id）+ 合并贴图（同名不同内容就重命名并改写引用）。
 * @param {{effects:Array, textures:Object}} state
 * @param {Uint8Array} bytes .pdpack 字节
 * @returns {Promise<{ok:true, effect, verify, by, merged:string[], renamed:number, renames:Record<string,string>} | {ok:false, code, error}>}
 */
export async function importEffectPack(state, bytes) {
  const parsed = await parseEffectPack(bytes);
  if (!parsed.ok) return parsed;

  const entries = parseZip(bytes);
  const texResult = packTextures(entries);
  if (!texResult.ok) return texResult;
  const packedTex = texResult.textures;

  // 贴图合并：同名同内容复用；同名不同内容重命名（name-2、name-3…）并改写效果里的引用
  const rename = {};
  const merged = [];
  let renamedCount = 0;
  const stateTex = state.textures || {};
  for (const [name, t] of Object.entries(packedTex)) {
    const existing = stateTex[name];
    if (existing && existing.width === t.width && existing.height === t.height
      && existing.data.length === t.data.length && bytesSame(existing.data, t.data)) {
      merged.push(name);
      continue;
    }
    if (!existing) {
      stateTex[name] = t;
      merged.push(name);
      continue;
    }
    let n = 2;
    while (stateTex[name + '-' + n]) n++;
    const newName = name + '-' + n;
    stateTex[newName] = t;
    rename[name] = newName;
    renamedCount++;
    merged.push(newName);
  }
  remapEffectTextures(parsed.effect, rename);

  const effect = { ...parsed.effect, id: nextEffectId(state.effects || []) };
  (state.effects || []).push(effect);
  return { ok: true, effect, verify: parsed.verify, by: parsed.by, merged, renamed: renamedCount, renames: rename };
}

function bytesSame(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// 测试/调试用：包里的条目名
export async function packEntries(bytes) {
  return [...parseZip(bytes).keys()];
}

// 测试篡改检测用：改动被签名的内容（effect.json，改名字）。签名绑定的数据是
// UTF8(effect.json) + pdrawc，动 meta 不影响验签（meta 不在签名范围内）。
export function _tamperEffectJson(bytes) {
  const entries = parseZip(bytes);
  const effectRaw = JSON.parse(td.decode(entries.get('effect.json')));
  effectRaw.effect.name = (effectRaw.effect.name || '') + ' 篡改';
  const out = new Map(entries);
  out.set('effect.json', new TextEncoder().encode(JSON.stringify(effectRaw)));
  return buildZip(Object.fromEntries(out));
}