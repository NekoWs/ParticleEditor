// 同样的种子给同样的随机序列：编辑器侧唯一允许的随机来源。播放端脚本没有位运算符、只能算 hash（MurmurHash3 终结器），
// 两边结果完全相同，因此统一用 hash01（和 script-lang.js 的 builtin('hash') 算得一模一样，test/rand.test.js 有测试校验两边一致）。hashSalt(index, lane) 把「第几个点 + 哪条 lane」拼成 salt，避免用途间撞随机串。

/**
 * MurmurHash3 终结器 → [0,1)。和 script-lang.js 的 builtin('hash') 结果完全相同；
 * 高位被清掉（只取 31 位）——不是常见的 32 位除法。
 */
export function hash01(seed, salt) {
  let x = (((seed | 0) ^ (salt | 0)) + 0x9e3779b9) | 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) | 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) | 0;
  x = x ^ (x >>> 16);
  return ((x >>> 0) & 0x7fffffff) / 2147483648;
}

// 每条 lane 之间的步长。用 8 而不是 3：用 3 时不同 lane 的 salt 会撞（i·3+3 ≡ (i+1)·3+0），相邻粒子「随机」其实相关。
export const HASH_LANES = 8;

// 别名：生成程序侧（emit-compile.js）按这个名字引用同一个数，两处共用一份常量，避免只改一边、另一边悄悄跑偏。
export const HASH_LANE_COUNT = HASH_LANES;

/** 把「第 i 个点、第 lane 条用途」拼成一个 salt */
export function hashSalt(index, lane) {
  return ((index | 0) * HASH_LANES + (lane | 0)) | 0;
}

/** 逐点随机 [0,1)：`hash01(seed, hashSalt(i, lane))` */
export function randAt(seed, index, lane) {
  return hash01(seed, hashSalt(index, lane));
}

/** 逐点随机 [-1,1) */
export function randAtS(seed, index, lane) {
  return randAt(seed, index, lane) * 2 - 1;
}

/**
 * 把 [0,1) 的随机值映射成整数区间 [0, n)（n ≤ 2^31）。
 * 用乘法而不是取模：`mod` 在脚本语言里也能用，但乘法两边都能算，也不会有取模偏置的问题。
 */
export function randIntAt(seed, index, lane, n) {
  const m = Math.max(1, n | 0);
  return Math.min(m - 1, Math.floor(randAt(seed, index, lane) * m));
}
