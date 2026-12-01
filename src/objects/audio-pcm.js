// 采样级 PCM 运行期缓存：脚本 a.sampleAt(ms[, ch]) / a.peakAt(ms, win[, ch]) 读的就是这份数据。
//
// 约定：**采样不进工程文件**（工程里存的是原始 OGG/WAV 字节，导入分析时与播放解码时各注册一份
// PCM），缓存按资产 id 索引，删资产/清缓存时一并清掉。
// 多声道：entry.channels 是逐声道的 Float32Array（0 = 左/单声道），原样保留解码出来的声道，
// 不做降混——降混只发生在特征分析那条路上（16 频带/响度等列本身按单声道约定存）。
// entry.keepAlive 用来挂住 AudioBuffer，防止底层样本被回收（声道数组是它的视图，零拷贝）。
// 时间一律用「资产本地毫秒」（= 全局毫秒 − 资产 st），与 a.progress 同一坐标。

import { wavSample } from './wav-pcm.js';

// 导入和播放按同一高采样率解码，保留示波器脚本读取的高频细节。
export const PCM_DECODE_RATE = 192000;

const cache = new Map();   // assetId -> { channels: Float32Array[], rate, channelCount, frameCount, durationMs, keepAlive }

/**
 * 注册某个资产的多声道 PCM。
 * @param {string} id 资产 id
 * @param {Float32Array[]|Float32Array} channels 逐声道样本（单个 Float32Array 视为单声道）
 * @param {number} rate 采样率
 * @param {object} [keepAlive] 需要一起挂住的对象（通常是 AudioBuffer）
 */
export function setAssetPcm(id, channels, rate, keepAlive = null) {
  if (!id || !(rate > 0)) return null;
  const list = Array.isArray(channels) ? channels.filter(c => c && c.length) : (channels ? [channels] : []);
  if (list.length === 0) return null;
  const frameCount = Math.min(...list.map(c => c.length));
  const entry = {
    channels: list,
    rate,
    channelCount: list.length,
    frameCount,
    durationMs: (frameCount / rate) * 1000,
    keepAlive,
  };
  cache.set(id, entry);
  return entry;
}

// WAV（PCM）直接读：注册原始字节 + fmt/data 偏移，样本在读取时就地解析 —— 不解码、不建 Float32 数组。
// 96kHz 无损素材整曲上百 MB：走 decodeAudioData 会一次性生成几百 MB Float32（打开工程就卡几秒），
// 而 PCM WAV 只是交错整数，按索引读即可。OGG 没有这种直接寻址的性质，那条路仍走 setAssetPcm。
export function setAssetWavPcm(id, bytes, wav) {
  if (!id || !bytes || !wav || !(wav.rate > 0) || !(wav.frames > 0)) return null;
  const entry = {
    wav: true,
    bytes,
    wavInfo: wav,
    rate: wav.rate,
    channelCount: wav.channels,
    frameCount: wav.frames,
    durationMs: (wav.frames / wav.rate) * 1000,
    keepAlive: bytes,
  };
  cache.set(id, entry);
  return entry;
}

export function getAssetPcm(id) { return cache.get(id) || null; }

export function clearAssetPcm(id) { cache.delete(id); }

export function clearAllAssetPcm() { cache.clear(); }

/** 已注册的资产数量（测试/调试用） */
export function assetPcmCount() { return cache.size; }

// 取某声道的样本数组；声道号非法时返回 null（调用方决定报错还是回 0）
function channelOf(entry, ch) {
  if (!entry || !Number.isInteger(ch) || ch < 0 || ch >= entry.channelCount) return null;
  if (entry.wav) return entry.bytes;   // WAV 直接读：字节就是「数据」
  return entry.channels[ch];
}

// 本地毫秒 → 采样下标（可为小数；越界返回 NaN）
function sampleIndex(entry, ms) {
  const idx = (ms / 1000) * entry.rate;
  if (!Number.isFinite(idx) || idx < 0 || idx > entry.frameCount - 1) return NaN;
  return idx;
}

// 单声道样本值：WAV 走字节解析，解码路径读 Float32Array
function sampleOf(entry, data, i, ch) {
  if (entry.wav) return wavSample(entry.wavInfo, entry.bytes, i, ch);
  return data[i];
}

/**
 * 单点采样（线性插值）；声道越界/时间越界/无数据一律返回 0（等同静音）。
 * @param {object} entry 资产 PCM 缓存项（setAssetPcm / setAssetWavPcm 注册的）
 * @param {number} ms 资产本地毫秒
 * @param {number} [ch] 声道号，缺省 0（单声道文件就是它本身）
 */
export function pcmSampleAt(entry, ms, ch = 0) {
  const data = channelOf(entry, ch);
  if (!data) return 0;
  const idx = sampleIndex(entry, ms);
  if (Number.isNaN(idx)) return 0;
  const i0 = Math.floor(idx);
  const i1 = Math.min(i0 + 1, entry.frameCount - 1);
  const f = idx - i0;
  return sampleOf(entry, data, i0, ch) * (1 - f) + sampleOf(entry, data, i1, ch) * f;
}

/**
 * 窗口内峰值（|sample| 最大）；窗口不足一个采样时取该点，越界返回 0。
 * 波形显示用：一列粒子代表一段时间，取峰值才是「真实波形」的包络（单点抽样会走样）。
 * @param {object} entry 资产 PCM 缓存项（setAssetPcm / setAssetWavPcm 注册的）
 * @param {number} ms 资产本地毫秒
 * @param {number} windowMs 窗口长度（毫秒，>0）
 * @param {number} [ch] 声道号，缺省 0
 */
export function pcmPeakAt(entry, ms, windowMs, ch = 0) {
  const data = channelOf(entry, ch);
  if (!data) return 0;
  const from = (ms / 1000) * entry.rate;
  const to = ((ms + Math.max(0, windowMs)) / 1000) * entry.rate;
  let a = Math.floor(from);
  let b = Math.ceil(to);
  if (b <= a) b = a + 1;
  if (b <= 0 || a >= entry.frameCount) return 0;   // 窗口整个在音频之外
  if (a < 0) a = 0;
  if (b > entry.frameCount) b = entry.frameCount;
  let peak = 0;
  for (let i = a; i < b; i++) {
    const v = sampleOf(entry, data, i, ch);
    const av = v < 0 ? -v : v;
    if (av > peak) peak = av;
  }
  return peak;
}

/** 多声道平均（等权降混）在 ms 处的值；用于「想听个大概」或单声道文件之外的场景。 */
export function pcmMixAt(entry, ms) {
  if (!entry) return 0;
  let sum = 0;
  for (let ch = 0; ch < entry.channelCount; ch++) sum += pcmSampleAt(entry, ms, ch);
  return sum / entry.channelCount;
}
