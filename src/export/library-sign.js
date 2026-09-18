// 资产库签名：保护「这条资产来自谁」（.pdrawc 签名保护的是数据完整性，目的不同）。
// 被签内容规范化为键有序、无空白的串并排除 sig（JSON 键序不稳定会让校验永远失败）；sig 只挂在库对象上，不写进资产。

import { signData, verifyData } from './crypto.js';

/** 参与签名的字段（顺序固定）。加字段必须同时升 `LIB_VERSION`，否则老签名会悄悄失效。 */
const SIGNED_FIELDS = ['v', 'name', 'author', 'items'];

/** 规范化串：键有序、无空白、排除 `sig`。数组顺序保留（资产的先后有意义），对象内部键按名排序。 */
export function canonicalLibraryString(lib) {
  const pick = (v) => {
    if (Array.isArray(v)) return v.map(pick);
    if (v && typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v).sort()) out[k] = pick(v[k]);
      return out;
    }
    return v;
  };
  const body = {};
  for (const f of SIGNED_FIELDS) {
    if (lib && lib[f] !== undefined) body[f] = pick(lib[f]);
  }
  return JSON.stringify(body);
}

export function hasLibrarySignature(lib) {
  return !!(lib && lib.sig && lib.sig.sig && lib.sig.publicKey);
}

/**
 * 签名（不改原对象）。密钥与导出 .pdrawc 共用（state.key）。
 * @returns {Promise<object>} 带 `sig` 的新库对象
 */
export async function signLibrary(lib, key, opts = {}) {
  // 签名块必须带公钥（别人拿到库才验得了），入参 {private, public} 与 state.key 同形。
  const priv = typeof key === 'string' ? key : key && key.private;
  const pub = typeof key === 'string' ? (opts.publicKey || null) : key && key.public;
  if (!priv) throw new Error('没有签名密钥');
  if (!pub) throw new Error('没有公钥：签名块里要带公钥，否则别人无法校验');
  const data = new TextEncoder().encode(canonicalLibraryString(lib));
  const sig = await signData(priv, data);
  return {
    ...lib,
    sig: {
      alg: 'Ed25519',
      by: opts.by || lib.author || '',
      at: opts.at == null ? new Date().toISOString() : opts.at,
      publicKey: pub,
      sig,
      // 规范化规则进签名块：将来换规则时能看出这份签名是按哪版算的
      canon: 1,
    },
  };
}

/** 校验。@returns {Promise<{state:'none'|'valid'|'invalid', reason?:string, by?:string, at?:string}>} */
export async function verifyLibrary(lib) {
  if (!hasLibrarySignature(lib)) return { state: 'none' };
  const sig = lib.sig;
  if (sig.alg && sig.alg !== 'Ed25519') return { state: 'invalid', reason: 'unknown-alg' };
  if (sig.canon !== 1) return { state: 'invalid', reason: 'unknown-canon' };
  if (!sig.publicKey) return { state: 'invalid', reason: 'missing-key' };
  try {
    const data = new TextEncoder().encode(canonicalLibraryString(lib));
    const ok = await verifyData(sig.publicKey, data, sig.sig);
    if (!ok) return { state: 'invalid', reason: 'bad-signature', by: sig.by, at: sig.at };
    return { state: 'valid', by: sig.by, at: sig.at };
  } catch (e) {
    return { state: 'invalid', reason: 'verify-failed: ' + (e && e.message ? e.message : String(e)) };
  }
}

/** 一次签名里要检查的东西（面板/导入时的提示用） */
export function signatureBadgeKey(res) {
  if (!res) return 'lib.sigNone';
  if (res.state === 'valid') return 'lib.sigValid';
  if (res.state === 'invalid') return 'lib.sigInvalid';
  return 'lib.sigNone';
}
