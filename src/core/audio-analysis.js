// 音频分析（浏览器环境，仅导入音频时动态加载）：解码 OGG/WAV → 44100Hz 单声道，
// 逐 512 样本 hop 提取特征（FFT/窗函数自实现，特征公式复用 Meyda 提取器），
// BPM/首拍用 web-audio-beat-detector。量化与插值在 audio-assets.js，播放器 ScriptAudio 对齐。

import { AUDIO_SR, AUDIO_FFT, AUDIO_BANDS } from './audio-assets.js';

const TAU = Math.PI * 2;

// —— radix-2 复 FFT（就地，长度必须为 2 的幂）——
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

// 单 hop：Hann 窗 + FFT → 幅度谱（长度 FFT/2+1，按 Meyda 的归一化：幅值 / FFT）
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

// 解码为 44100Hz 单声道 Float32Array（OfflineAudioContext 重采样；多声道取平均）
export async function decodeToMono44100(bytes) {
  // noinspection JSUnresolvedVariable
  const AC = window.AudioContext || window.webkitAudioContext;
  const audioCtx = new AC();
  try {
    const decoded = await audioCtx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const len = Math.ceil(decoded.duration * AUDIO_SR);
    const off = new OfflineAudioContext(1, len, AUDIO_SR);
    const src = off.createBufferSource();
    src.buffer = decoded;
    src.connect(off.destination);
    src.start();
    const rendered = await off.startRendering();
    return rendered.getChannelData(0);
  } finally {
    // noinspection JSUnresolvedFunction
    audioCtx.close().catch(() => {});
  }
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
    cols.centroid[i] = extract.spectralCentroid({ ampSpectrum: spec });
    cols.rolloff[i] = extract.spectralRolloff({ ampSpectrum: spec, sampleRate: AUDIO_SR });
    cols.onset[i] = prev
      ? extract.spectralFlux({ signal: frame, previousSignal: prev, bufferSize: AUDIO_FFT })
      : 0;
    const bands = logBands(spec);
    for (let b = 0; b < AUDIO_BANDS; b++) cols.bands[i * AUDIO_BANDS + b] = bands[b];
    prev = frame.slice();
  }
  return cols;
}

// BPM + 首拍偏移（web-audio-beat-detector，整曲一次）；失败回退 120bpm/0ms
export async function detectBeats(samples) {
  try {
    const module = await import('web-audio-beat-detector');
    // noinspection JSUnresolvedVariable
    const detector = module.default || module;
    // noinspection JSUnresolvedVariable
    const analyze = typeof detector.analyze === 'function'
      ? detector.analyze
      : (detector.AnalyzeBeatDetector ? new detector.AnalyzeBeatDetector().analyze.bind(new detector.AnalyzeBeatDetector()) : null);
    if (!analyze) return { bpm: 0, offsetMs: 0 };
    const buf = new OfflineAudioContext(1, samples.length, AUDIO_SR).createBuffer(1, samples.length, AUDIO_SR);
    buf.copyToChannel(samples, 0);
    const result = await analyze(buf);
    // noinspection JSUnresolvedVariable
    const bpm = Number.isFinite(result.tempo) && result.tempo > 0 ? result.tempo : 0;
    // noinspection JSUnresolvedVariable
    return { bpm, offsetMs: Math.round((Number.isFinite(result.offset) ? result.offset : 0) * 1000) };
  } catch (e) {
    return { bpm: 0, offsetMs: 0 };
  }
}