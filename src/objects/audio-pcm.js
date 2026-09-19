// 采样级 PCM 运行期缓存：脚本 a.sampleAt(ms) / a.peakAt(ms, win) 读的就是这份数据。
//
// 约定：**采样不进工程文件**（工程里存的是原始 OGG/WAV 字节，导入分析时与播放解码时各得到
// 一份单声道 PCM，注册到这里供脚本逐采样读取）。缓存按资产 id 索引，删资产/清缓存时一并清掉。
// 时间一律用「资产本地毫秒」（= 全局毫秒 − 资产 st），与 a.progress 同一坐标。

const cache = new Map();   // assetId -> { data: Float32Array, rate: number, durationMs: number }

/** 注册某个资产的单声道 PCM（data 为 [-1,1] 的样本，rate 为采样率）。 */
export function setAssetPcm(id, data, rate) {
  if (!id || !data || !(rate > 0)) return null;
  const entry = { data, rate, durationMs: (data.length / rate) * 1000 };
  cache.set(id, entry);
  return entry;
}

export function getAssetPcm(id) { return cache.get(id) || null; }

export function clearAssetPcm(id) { cache.delete(id); }

export function clearAllAssetPcm() { cache.clear(); }

/** 已注册的资产数量（测试/调试用） */
export function assetPcmCount() { return cache.size; }

// 本地毫秒 → 采样下标（可为小数，越界返回 NaN 交由调用方处理）
function sampleIndex(entry, ms) {
  const idx = (ms / 1000) * entry.rate;
  if (!Number.isFinite(idx) || idx < 0 || idx > entry.data.length - 1) return NaN;
  return idx;
}

/**
 * 单点采样（线性插值）；越界（区间外/没数据）返回 0，等价于静音。
 * @param {{data:Float32Array, rate:number}} entry setAssetPcm 注册的条目
 * @param {number} ms 资产本地毫秒
 */
export function pcmSampleAt(entry, ms) {
  if (!entry) return 0;
  const idx = sampleIndex(entry, ms);
  if (Number.isNaN(idx)) return 0;
  const i0 = Math.floor(idx);
  const i1 = Math.min(i0 + 1, entry.data.length - 1);
  const f = idx - i0;
  return entry.data[i0] * (1 - f) + entry.data[i1] * f;
}

/**
 * 窗口内峰值（|sample| 最大）；窗口不足一个采样时取该点，越界返回 0。
 * 波形显示用：一列粒子代表一段时间，取峰值才是「真实波形」的包络（单点抽样会走样）。
 * @param {number} ms 窗口起点（资产本地毫秒）
 * @param {number} windowMs 窗口长度（毫秒，>0）
 */
export function pcmPeakAt(entry, ms, windowMs) {
  if (!entry) return 0;
  const len = entry.data.length;
  const from = (ms / 1000) * entry.rate;
  const to = ((ms + Math.max(0, windowMs)) / 1000) * entry.rate;
  let a = Math.floor(from);
  let b = Math.ceil(to);
  if (b <= a) b = a + 1;
  if (b <= 0 || a >= len) return 0;          // 窗口整个在音频之外
  if (a < 0) a = 0;
  if (b > len) b = len;
  let peak = 0;
  for (let i = a; i < b; i++) {
    const v = entry.data[i] < 0 ? -entry.data[i] : entry.data[i];
    if (v > peak) peak = v;
  }
  return peak;
}
