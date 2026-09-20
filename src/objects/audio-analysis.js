// 音频分析：解码 OGG/WAV → 44100Hz 单声道，逐 512 样本 hop 提取特征
// （FFT/窗函数/谱通量/拍速全是自实现，rms/质心/滚降复用 Meyda）。
// 解码那几支要浏览器 Web Audio（Node 里靠 node-web-audio-api 顶上），分析与拍速只用 Float32Array。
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

// —— 拍速 / 首拍探测 ——
//
// 约定：只吃 44100Hz 单声道样本（monoAt44100 的输出），返回 { bpm, offsetMs }；
// bpm = 0 表示「测不出」（静音、起跳点太少、起跳包络连成一片没有拍），界面按「未知」显示。
// 已知限制：拍距一直在变的散拍素材，自相关照样能挑出一个最高峰，会给一个「平均」速度 —— 这类素材的
// 拍点表没有意义，但也绝不会用「默认 120」之类的假数据糊过去。
//
// 为什么自己算而不用 web-audio-beat-detector：那个包把活派给一个用 Blob URL 现建的 DOM Worker，
// Node 里（烘焙示例工程、Node 测试）根本没有 Worker，import 完一调用就 ReferenceError；
// 当时的 try/catch 把它吞成 bpm 0 —— 于是「打开/导入音频后 BPM 一直是 0」，示例工程里存的就是 0。
// 自己算还有两个好处：Node 与浏览器同一份代码、同一个结果（烘焙与界面不会两样），且能在 Node 里测。

const BEAT_ENV_RATE = AUDIO_SR / AUDIO_FFT;    // 起跳包络帧率 ≈ 86.13 帧/秒
const BEAT_HOP_MS = (AUDIO_FFT / AUDIO_SR) * 1000;
const BEAT_MIN_BPM = 55;
const BEAT_MAX_BPM = 210;
const BEAT_ENV_WIN = 34;            // 去局部均值的半窗：34 帧 ≈ 0.4s
const BEAT_MIN_PEAKS = 6;           // 至少 6 个起跳点落在拍上才敢报速度（更短的素材报未知）
const BEAT_RESID_MAX = 0.25;        // 拍点对拟合直线的残差上限（按拍周期计）
const BEAT_PEAKINESS_MIN = 10;      // 起跳包络要够「尖」：p99 / 均值。持续音、稳态噪声的谱变化是连着的，
                                    // 这个比值只有 4～7（实测 纯正弦 3.9、持续和弦 4.0、白噪声 7.2），
                                    // 有鼓点的素材只在起跳那几帧冒高：点击轨 35～52、示例工程两首 16～19。
const BEAT_TEMPO_CENTER = 120;      // 速度先验中心：压住 1/2、2 倍拍级的歧义
const BEAT_TEMPO_SIGMA = 0.9;       // 先验在 log2 空间的高斯宽度

// 起跳包络（onset novelty）：逐 hop 的谱通量再减去 ±0.4s 的局部均值。
// 减局部均值相当于自适应门限：持续音、稳态噪声、窗相位漂移带来的幅度抖动都被压掉，只留突然起来的能量。
// 导出是给 .case-tmp/check-beats.mjs 出「拍点踩没踩在能量峰上」的证据用（同一份包络，不另抄一份公式）。
export function onsetEnvelope(samples) {
  const hopCount = Math.floor(samples.length / AUDIO_FFT);
  const raw = new Float32Array(hopCount);
  const frame = new Float32Array(AUDIO_FFT);
  let prev = null;
  for (let i = 0; i < hopCount; i++) {
    frame.set(samples.subarray(i * AUDIO_FFT, (i + 1) * AUDIO_FFT));
    const spec = ampSpectrumOf(frame);
    if (prev) {
      let flux = 0;
      for (let k = 0; k < AUDIO_FFT / 2; k++) {
        const d = spec[k] - prev[k];
        if (d > 0) flux += d;      // 只累计增长量：能量掉下去不是起跳
      }
      raw[i] = flux;
    }
    prev = spec;
  }
  const out = new Float32Array(hopCount);
  for (let i = 0; i < hopCount; i++) {
    let sum = 0, n = 0;
    for (let k = Math.max(0, i - BEAT_ENV_WIN); k <= Math.min(hopCount - 1, i + BEAT_ENV_WIN); k++) { sum += raw[k]; n++; }
    out[i] = Math.max(0, raw[i] - sum / n);
  }
  return out;
}

// 包络上取线性插值样本（越界当 0）
function envAt(env, x) {
  if (x < 0 || x > env.length - 2) return 0;
  const i = Math.floor(x), f = x - i;
  return env[i] + (env[i + 1] - env[i]) * f;
}

// 抛物线插值求局部极大的亚帧位置：拍周期要靠峰位置回归，整数帧不够准
function envPeakPos(env, i) {
  const a = env[i - 1], b = env[i], c = env[i + 1];
  const d = a - 2 * b + c;
  return Math.abs(d) < 1e-12 ? i : i + 0.5 * (a - c) / d;
}

// 扫一遍相位：取让整格起跳最强的那一相（首拍位置）。步长 0.02 帧 ≈ 0.23ms，够定位首拍。
function bestBeatPhase(env, hopCount, period) {
  let best = 0;
  let bestMean = -1;
  for (let p = 0; p < period; p += 0.02) {
    let sum = 0, n = 0;
    for (let x = p; x < hopCount; x += period) { sum += envAt(env, x); n++; }
    const mean = n ? sum / n : 0;
    if (mean > bestMean) { bestMean = mean; best = p; }
  }
  return best;
}

// 整曲一次估速：起跳包络自相关粗定拍级 → 起跳峰线性回归精修周期与首拍相位。
export async function detectBeats(samples) {
  const hopCount = Math.floor(samples.length / AUDIO_FFT);
  if (hopCount < 4) return { bpm: 0, offsetMs: 0 };
  const env = onsetEnvelope(samples);
  let maxEnv = 0;
  let sumEnv = 0;
  for (let i = 0; i < hopCount; i++) { if (env[i] > maxEnv) maxEnv = env[i]; sumEnv += env[i]; }
  const meanEnv = sumEnv / hopCount;
  if (!(maxEnv > 0) || !(meanEnv > 0)) return { bpm: 0, offsetMs: 0 };   // 静音：一个起跳都没有
  // 起跳包络得够尖才算「有拍」：持续音、稳态噪声的谱变化连成一片，p99 跟均值差不多
  const sortedEnv = Array.from(env).sort((a, b) => a - b);
  const envP99 = sortedEnv[Math.min(sortedEnv.length - 1, Math.floor(sortedEnv.length * 0.99))];
  if (!(envP99 / meanEnv >= BEAT_PEAKINESS_MIN)) return { bpm: 0, offsetMs: 0 };

  // 起跳包络的自相关（整数帧 lag）
  const maxLag = Math.ceil(BEAT_ENV_RATE * 60 / BEAT_MIN_BPM);
  const acf = new Float64Array(maxLag + 1);
  {
    let s = 0;
    for (let i = 0; i < hopCount; i++) s += env[i] * env[i];
    acf[0] = s / hopCount;
  }
  for (let lag = 1; lag <= maxLag; lag++) {
    let s = 0;
    const n = hopCount - lag;
    for (let i = 0; i < n; i++) s += env[i] * env[i + lag];
    acf[lag] = s / n;
  }
  const acfAt = (x) => {
    if (x < 1 || x > maxLag - 1) return 0;
    const i = Math.floor(x), f = x - i;
    return acf[i] + (acf[i + 1] - acf[i]) * f;
  };

  // 粗定拍级：自相关按谐波求和（1、1/2、1/4… 倍周期都算进来，这样 8 分/16 分的细分不会把拍级压低），
  // 再乘速度先验（120BPM 附近最高）—— 拍级清楚时先验只当平手时的裁判，分辨不出拍级时它兜底。
  let coarse = BEAT_MIN_BPM;
  let bestScore = -1;
  for (let bpm = BEAT_MIN_BPM; bpm <= BEAT_MAX_BPM; bpm += 0.02) {
    const period = BEAT_ENV_RATE * 60 / bpm;
    let score = 0, w = 1;
    for (let k = 1; k <= 4; k++) {
      const lag = k * period;
      if (lag > maxLag) break;
      score += w * acfAt(lag);
      w *= 0.5;
    }
    score *= Math.exp(-0.5 * Math.pow(Math.log2(bpm / BEAT_TEMPO_CENTER) / BEAT_TEMPO_SIGMA, 2));
    if (score > bestScore) { bestScore = score; coarse = bpm; }
  }

  // 起跳峰（≥ 0.25 倍最大起跳；带亚帧位置）
  const peakThr = 0.25 * maxEnv;
  const peaks = [];
  for (let i = 1; i < hopCount - 1; i++) {
    if (env[i] >= peakThr && env[i] >= env[i - 1] && env[i] > env[i + 1]) peaks.push(envPeakPos(env, i));
  }
  if (peaks.length < BEAT_MIN_PEAKS) return { bpm: 0, offsetMs: 0 };

  // 粗相位：格点扫一圈，取让整格踩在最响处的那一相
  let period = BEAT_ENV_RATE * 60 / coarse;
  let phase = bestBeatPhase(env, hopCount, period);

  // 峰回归精修：每个峰按最近格点编号，最小二乘拟合 pos = 相位 + 拍号×周期；
  // 交替剔野值（残差 > 1/4 拍的多半不是拍点），周期精度由此到 0.1% 以内。
  let count = 0;
  let residual = 1;
  {
    let use = peaks.map(pos => ({ pos, n: Math.round((pos - phase) / period) }));
    for (let round = 0; round < 3; round++) {
      let sN = 0, sP = 0, sNN = 0, sNP = 0;
      for (const u of use) { sN += u.n; sP += u.pos; sNN += u.n * u.n; sNP += u.n * u.pos; }
      const m = use.length;
      const den = m * sNN - sN * sN;
      if (Math.abs(den) < 1e-9) break;
      const b = (m * sNP - sN * sP) / den;
      const a = (sP - b * sN) / m;
      if (!(b > 0)) break;
      period = b;
      phase = ((a % b) + b) % b;
      let sq = 0;
      for (const u of use) sq += Math.pow(u.pos - (a + b * u.n), 2);
      residual = Math.sqrt(sq / m) / b;
      count = m;
      const keep = use.filter(u => Math.abs(u.pos - (a + b * u.n)) < 0.25 * b);
      if (keep.length < BEAT_MIN_PEAKS || keep.length === use.length) break;
      use = keep;
    }
  }
  if (count < BEAT_MIN_PEAKS) return { bpm: 0, offsetMs: 0 };          // 落在拍上的起跳点太少：太短或太稀
  if (!(residual <= BEAT_RESID_MAX)) return { bpm: 0, offsetMs: 0 };   // 剔完野值仍凑不出等距的拍

  // 周期定了再扫一遍相位：回归给的是整曲的折中相位，鼓点密的素材上会偏开几帧；
  // 相位按「格点踩在最响处」重新取，拍点才真的落在能量峰上。
  phase = bestBeatPhase(env, hopCount, period);

  const bpm = BEAT_ENV_RATE * 60 / period;
  if (!(bpm >= BEAT_MIN_BPM && bpm <= BEAT_MAX_BPM)) return { bpm: 0, offsetMs: 0 };
  return { bpm: Math.round(bpm * 100) / 100, offsetMs: Math.round(phase * BEAT_HOP_MS) };
}