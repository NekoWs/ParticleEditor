// 确定性随机：编辑器侧唯一允许的随机来源。
//
// 为什么单独立一个模块：播放端脚本语言**没有位运算符**（没有 `<<`/`>>>`、也没有 `imul`），
// 所以它算不出 `mulberry32` 那种「乘法 + 移位混合」的 PRNG。它能算的只有 `hash(seed, salt)`
// ——一个只靠加减异或与一次乘法的 MurmurHash3 终结器。
//
// 于是「编辑器预览」与「游戏内播放」想要逐位一致，随机就必须**统一到 hash 上**：
// 这里给出 hash 的 JS 实现，与 `script-lang.js` 里播放端那份**逐位相同**。
// 契约测试会拿真实脚本运行时跑一遍对照（见 test/rand.test.js）——这是「双端一致」的地基，
// 一旦漂移，所有程序化生成的点云都会与预览分岔。
//
// 用法约定：`hashSalt(index, lane)` 把「第几个点」和「哪条 lane」拼成一个 salt，
// 避免不同用途之间撞同一串随机值。

/**
 * MurmurHash3 终结器 → [0,1)。
 *
 * 与 `src/core/script/script-lang.js` 的 `builtin('hash', …)` 逐位一致：
 * ```
 * let x = ((seed ^ salt) + 0x9e3779b9) | 0
 * x = imul(x ^ (x >>> 16), 0x85ebca6b)
 * x = imul(x ^ (x >>> 13), 0xc2b2ae35)
 * x = x ^ (x >>> 16)
 * return ((x >>> 0) & 0x7fffffff) / 2147483648
 * ```
 * 注意返回的是 [0,1)，且**高位被清掉**（只取 31 位）——不是常见的 32 位除法。
 */
export function hash01(seed, salt) {
  let x = (((seed | 0) ^ (salt | 0)) + 0x9e3779b9) | 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) | 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) | 0;
  x = x ^ (x >>> 16);
  return ((x >>> 0) & 0x7fffffff) / 2147483648;
}

// 每条 lane 之间的步长。用 8 而不是 3：早先用 3 时不同 lane 的 salt 会撞在一起
// （i·3+3 与 (i+1)·3+0 相等），相邻粒子的「随机」其实相关。
export const HASH_LANES = 8;

// 别名：生成程序那边（emit-compile.js）按这个名字引用同一个数，
// 两处共用一份常量，避免「改了编辑器侧、忘了程序侧」的静默分岔。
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
 * 用乘法而不是取模：`mod` 在脚本语言里可用，但乘法两边都能算，且不引入偏置讨论。
 */
export function randIntAt(seed, index, lane, n) {
  const m = Math.max(1, n | 0);
  return Math.min(m - 1, Math.floor(randAt(seed, index, lane) * m));
}
