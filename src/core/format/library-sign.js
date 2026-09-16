// 资产库签名（§9.3 B2）：让「这个库是谁做的、有没有被改过」可验证。
//
// 与 `.pdrawc` 用同一套 Ed25519（`core/format/crypto.js`），但**目的不同**：
//   · `.pdrawc` 的签名保护的是「这份动画数据没被改过」；
//   · 库签名保护的是「这条资产来自谁」——库是人分享的，作者身份比二进制完整性更重要。
//
// ## 为什么要把「被签名的内容」规范化
//
// 签名是对**字节**做的，而 `JSON.stringify` 的输出取决于键的插入顺序。同一个库在 A 机器上
// 的键顺序与 B 机器上不同，签出来的字节就不同 → 校验永远失败（或者更糟：为了让校验通过而
// 不改动数据，于是把顺序也当成数据的一部分，一个字段调整就让所有签名失效）。
// 所以这里把库压成**键有序、无空白**的规范串，并且**排除签名字段本身**。
//
// ## 签名不进入资产数据
//
// `sig` 只挂在库对象上（`lib.sig`），不写进每条资产——资产要能单独复制到别的库里，
// 带着旧签名会立刻变成「无效签名」（它是为另一个整体签的）。

import { bytesToBase64, base64ToBytes, signData, verifyData } from './crypto.js';

/** 参与签名的字段（顺序固定）。加字段必须同时升 `LIB_VERSION`，否则老签名会静默失效。 */
const SIGNED_FIELDS = ['v', 'name', 'author', 'items'];

/**
 * 规范化串：键有序、无空白、排除 `sig`。
 *
 * 数组的顺序**保留**（资产的先后是有意义的），对象内部的键按名字排序。
 */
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

/** 库里有没有签名 */
export function hasLibrarySignature(lib) {
  return !!(lib && lib.sig && lib.sig.sig && lib.sig.publicKey);
}

/**
 * 签名。`privateB64` 来自 `state.key.private`（同一个密钥也用于导出 .pdrawc）。
 *
 * @returns {Promise<object>} 带 `sig` 的新库对象（不改原对象）
 */
export async function signLibrary(lib, key, opts = {}) {
  // 只要私钥是**不够的**：签名块里必须带公钥，否则别人拿到库也验不了（会显示成「未签名」）。
  // 所以入参是 {private, public}——与 state.key 同形。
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

/**
 * 校验。
 *
 * @returns {Promise<{state:'none'|'valid'|'invalid', reason?:string, by?:string, at?:string}>}
 */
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

void bytesToBase64;
void base64ToBytes;
