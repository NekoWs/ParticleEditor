// 音频分析（浏览器环境，只在导入音频时才加载）：解码 OGG/WAV → 44100Hz 单声道，逐 512 样本 hop
// 提取特征（FFT/窗函数/谱通量自实现，rms/质心/滚降复用 Meyda；BPM/首拍用 web-audio-beat-detector）。
// 取整与插值在 audio-assets.js，与播放器 ScriptAudio 保持一致。

import { AUDIO_SR, AUDIO_FFT, AUDIO_BANDS } from './audio-assets.js';

const TAU = Math.PI * 2;

// radix-2 复 FFT：就地，长度须为 2 的幂
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    // noinspection JSBitwiseOperatorUsage
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -TAU / len;
    const wRe = Math.cos(ang), wIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cRe = 1, cIm = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = i + k + len / 2;
        const tRe = re[b] * cRe - im[b] * cIm;
        const tIm = re[b] * cIm + im[b] * cRe;
        re[b] = re[a] - tRe; im[b] = im[a] - tIm;
        re[a] += tRe; im[a] += tIm;
        const nRe = cRe * wRe - cIm * wIm;
        cIm = cRe * wIm + cIm * wRe;
        cRe = nRe;
      }
    }
  }
}

// 单 hop：Hann 窗 + FFT → 幅度谱（长度 FFT/2+1，按 Meyda 的做法把幅值除以 FFT）
function ampSpectrumOf(frame) {
  const n = frame.length;
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const w = 0.5 * (1 - Math.cos((TAU * i) / (n - 1)));
    re[i] = frame[i] * w;
  }
  fft(re, im);
  const half = n / 2 + 1;
  const out = new Float32Array(half);
  for (let i = 0; i < half; i++) out[i] = Math.hypot(re[i], im[i]) / n;
  return out;
}

// 16 对数频带（bin 1..256 上按对数边划分），取带内平均幅度
const BAND_EDGES = (() => {
  const edges = [];
  for (let b = 0; b <= AUDIO_BANDS; b++) {
    edges.push(Math.round(Math.pow(256, b / AUDIO_BANDS)));
  }
  return edges;
})();

function logBands(spec) {
  const out = new Float32Array(AUDIO_BANDS);
  for (let b = 0; b < AUDIO_BANDS; b++) {
    const lo = BAND_EDGES[b], hi = Math.min(spec.length - 1, Math.max(lo + 1, BAND_EDGES[b + 1]));
    let sum = 0, cnt = 0;
    for (let k = lo; k <= hi; k++) { sum += spec[k]; cnt++; }
    out[b] = cnt > 0 ? sum / cnt : 0;
  }
  return out;
}

// 采样级脚本 API（a.sampleAt/a.peakAt）看到的带宽直接决定「能不能画出细笔画」：
// AudioContext 会按输出设备采样率（通常 48k）重采样，把 96k/192k 素材的一半带宽砍掉 ——
// 示波器音乐那种「靠高频扫出来的笔画」会直接糊掉，所以解码走 OfflineAudioContext 指定采样率。
// 本工程素材就是 192kHz（24bit FLAC），按 192k 解码才不会在这一步先把带宽砍掉。
export const PCM_DECODE_RATE = 192000;

// 解码原始音频字节 → 逐声道 PCM（不降混）。
// 返回的 channels 是 AudioBuffer 声道数据的视图（零拷贝），buffer 一并带出去让调用方挂住防回收。
export async function decodeChannels(bytes) {
  const off = new OfflineAudioContext(2, 1, PCM_DECODE_RATE);
  const buffer = await off.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const channels = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
  return { buffer, channels, sampleRate: buffer.sampleRate, duration: buffer.duration };
}

// 把已解码的 AudioBuffer 降混 + 重采样成 44100Hz 单声道（OfflineAudioContext：多声道自动取平均）
export async function monoAt44100(decoded) {
  const len = Math.ceil(decoded.duration * AUDIO_SR);
  const off = new OfflineAudioContext(1, len, AUDIO_SR);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  return rendered.getChannelData(0);
}

// 解码为 44100Hz 单声道 Float32Array（特征分析用：多声道取平均）
export async function decodeToMono44100(bytes) {
  const dec = await decodeChannels(bytes);
  return monoAt44100(dec.buffer);
}

// 单 hop 谱通量（onset 检测）：当前帧与上一帧「幅度增长量」之和（Meyda 公式）。
// 自实现不依赖 meyda：依赖 5.6.3 的 spectralFlux 在所有构建里都是坏的
// （未声明变量抛 ReferenceError + 循环从负下标起读出 NaN），修这里不影响播放端（特征只在编辑器侧算）。
function spectralFlux(frame, prev) {
  let sf = 0;
  for (let i = 0; i < frame.length / 2 - 1; i++) {
    const d = Math.abs(frame[i]) - Math.abs(prev[i]);
    sf += (d + Math.abs(d)) / 2;   // 只累计正差值
  }
  return sf;
}

// 逐 hop 特征提取。返回 { rms, peak, centroid, rolloff, onset, bands }（每列为逐 hop 数组）
export async function analyzeSamples(samples) {
  const meydaModule = await import('meyda');
  const meyda = meydaModule.default || meydaModule;
  const extract = meyda.featureExtractors;

  const hopCount = Math.floor(samples.length / AUDIO_FFT);
  const cols = {
    rms: new Array(hopCount), peak: new Array(hopCount),
    centroid: new Array(hopCount), rolloff: new Array(hopCount),
    onset: new Array(hopCount),
    bands: new Float32Array(hopCount * AUDIO_BANDS),
  };
  const frame = new Float32Array(AUDIO_FFT);
  let prev = null;
  for (let i = 0; i < hopCount; i++) {
    const off = i * AUDIO_FFT;
    if (off + AUDIO_FFT <= samples.length) frame.set(samples.subarray(off, off + AUDIO_FFT));
    else { frame.fill(0); frame.set(samples.subarray(off)); }
    const spec = ampSpectrumOf(frame);
    let peak = 0;
    for (let k = 0; k < AUDIO_FFT; k++) { const x = Math.abs(frame[k]); if (x > peak) peak = x; }
    cols.rms[i] = extract.rms({ signal: frame });
    cols.peak[i] = peak;
    // 静音帧：meyda 的质心算 0/0 出 NaN、滚降算成中频附近的值，都没有谱能量支撑，统一记 0
    const silent = peak === 0;
    const finiteOr0 = (v) => (Number.isFinite(v) ? v : 0);
    cols.centroid[i] = silent ? 0 : finiteOr0(extract.spectralCentroid({ ampSpectrum: spec }));
    cols.rolloff[i] = silent ? 0 : finiteOr0(extract.spectralRolloff({ ampSpectrum: spec, sampleRate: AUDIO_SR }));
    cols.onset[i] = prev ? spectralFlux(frame, prev) : 0;
    const bands = logBands(spec);
    for (let b = 0; b < AUDIO_BANDS; b++) cols.bands[i * AUDIO_BANDS + b] = bands[b];
    prev = frame.slice();
  }
  return cols;
}

// BPM + 首拍偏移（web-audio-beat-detector，整曲一次）；失败回退 0
export async function detectBeats(samples) {
  try {
    const module = await import('web-audio-beat-detector');
    // noinspection JSUnresolvedVariable
    const detector = module.default || module;
    // 优先 guess()：一次拿到 { bpm, offset, tempo }；analyze() 只返回裸 tempo 数字
    // （旧实现把 analyze 的数字当对象读 result.tempo → BPM 恒为 0）
    // noinspection JSUnresolvedVariable
    const probe = typeof detector.guess === 'function' ? detector.guess
      : (typeof detector.analyze === 'function' ? detector.analyze : null);
    if (!probe) return { bpm: 0, offsetMs: 0 };
    const buf = new OfflineAudioContext(1, samples.length, AUDIO_SR).createBuffer(1, samples.length, AUDIO_SR);
    buf.copyToChannel(samples, 0);
    const result = await probe(buf);
    if (result && typeof result === 'object') {
      // noinspection JSUnresolvedVariable
      const bpm = Number.isFinite(result.bpm) && result.bpm > 0 ? result.bpm
        // noinspection JSUnresolvedVariable
        : (Number.isFinite(result.tempo) && result.tempo > 0 ? Math.round(result.tempo) : 0);
      // noinspection JSUnresolvedVariable
      return { bpm, offsetMs: Math.round((Number.isFinite(result.offset) ? result.offset : 0) * 1000) };
    }
    const bpm = Number.isFinite(result) && result > 0 ? Math.round(result) : 0;
    return { bpm, offsetMs: 0 };
  } catch (e) {
    return { bpm: 0, offsetMs: 0 };
  }
}