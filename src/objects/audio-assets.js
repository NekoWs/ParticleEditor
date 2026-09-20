// 音频资产（生成器模式）：OGG/WAV → 解码下混 44100Hz 单声道 → 逐 hop（512 样本 ≈ 11.61ms）提取响度/峰值/16 对数频带/onset/质心/rolloff，另算 BPM 与逐拍毫秒表。
// 特征取整后存成列式表进工程；脚本 this.get() 只读、帧时查表+线性插值，播放器（Kotlin）用同一套取整与插值公式，两端结果完全相同；原始音频字节进 .pdrawc 供游戏内播放。

import { t } from '../i18n/i18n.js';
import { state } from '../state/constants.js';
import { setAssetPcm, clearAssetPcm } from './audio-pcm.js';
import { normalizeAudioProps, audioOwnerId } from './audio-props.js';

// 与播放器 ScriptAudio 保持一致的分析常量
export const AUDIO_SR = 44100;
export const AUDIO_FFT = 512;          // 每 hop 512 样本，无重叠 → hopMs = 512/44100 ≈ 11.61ms
export const AUDIO_HOP_MS = (AUDIO_FFT / AUDIO_SR) * 1000;
export const AUDIO_BANDS = 16;
export const AUDIO_NYQUIST = AUDIO_SR / 2;

const MAX_AUDIO_BYTES = 50 * 1024 * 1024;   // 导入上限 50MB

export function nextAudioId() {
  let n = 1;
  while (state.audios.some(a => a.id === 'aud' + n)) n++;
  return 'aud' + n;
}
export function nextAudioName() {
  let n = 1;
  const pre = t('default.audioName');
  while (state.audios.some(a => a.name === pre + n)) n++;
  return pre + n;
}
export function getAudioAsset(id) { return state.audios.find(a => a.id === id) || null; }
export function findAudioAssetByName(name) { return state.audios.find(a => a.name === name) || null; }

// 取整（u16/u8 列式存储；与播放器 ScriptAudio 结果完全相同）

function q16(v, scale) {
  const x = Math.min(1, Math.max(0, v / scale));
  return Math.round(x * 65535);
}
function q8(v, scale) {
  const x = Math.min(1, Math.max(0, v / scale));
  return Math.round(x * 255);
}

// 分析结果为逐 hop 浮点列；quantizeColumns 转成类型化数组并写回 asset。
// onset 按它自己的最大值缩到 0..1（onsetMax 存入 asset，解码时反算）。
export function quantizeColumns(asset, cols) {
  const n = cols.rms.length;
  const rms = new Uint16Array(n), peak = new Uint16Array(n);
  const centroid = new Uint16Array(n), onset = new Uint8Array(n), rolloff = new Uint8Array(n);
  const bands = new Uint8Array(n * AUDIO_BANDS);
  let onsetMax = 0;
  for (const v of cols.onset) if (v > onsetMax) onsetMax = v;
  if (!(onsetMax > 1e-6)) onsetMax = 1;
  for (let i = 0; i < n; i++) {
    rms[i] = q16(cols.rms[i], 1);
    peak[i] = q16(cols.peak[i], 1);
    centroid[i] = q16(cols.centroid[i], AUDIO_NYQUIST);
    onset[i] = q8(cols.onset[i], onsetMax);
    rolloff[i] = q8(cols.rolloff[i], AUDIO_NYQUIST);
    for (let b = 0; b < AUDIO_BANDS; b++) {
      bands[i * AUDIO_BANDS + b] = q8(cols.bands[i * AUDIO_BANDS + b], 1);
    }
  }
  asset.rms = rms; asset.peak = peak; asset.centroid = centroid;
  asset.onset = onset; asset.rolloff = rolloff; asset.bands = bands;
  asset.onsetMax = onsetMax;
  asset.hopCount = n;
  return asset;
}

// 帧时查表 + 线性插值（与播放器 ScriptAudio.audioValueAt 结果完全相同）

export function audioValueAt(a, localMs) {
  const n = a.hopCount || 0;
  if (n <= 0) {
    return { rms: 0, peak: 0, centroid: 0, rolloff: 0, onset: 0, bands: new Array(AUDIO_BANDS).fill(0) };
  }
  const durMs = a.durMs || (n * AUDIO_HOP_MS);
  const pos = Math.min(Math.max(localMs, 0), durMs) / (durMs / n);
  let i = Math.floor(pos);
  let f = pos - i;
  if (i >= n - 1) { i = n - 1; f = 0; }
  if (i < 0) { i = 0; f = 0; }
  const j = i + (f > 0 ? 1 : 0);
  const lerp = (a0, a1) => a0 + (a1 - a0) * f;
  const out = {
    rms: lerp(a.rms[i] / 65535, a.rms[j] / 65535),
    peak: lerp(a.peak[i] / 65535, a.peak[j] / 65535),
    centroid: lerp(a.centroid[i] / 65535, a.centroid[j] / 65535) * AUDIO_NYQUIST,
    rolloff: lerp(a.rolloff[i] / 255, a.rolloff[j] / 255) * AUDIO_NYQUIST,
    onset: lerp(a.onset[i] / 255, a.onset[j] / 255) * (a.onsetMax || 1),
    bands: new Array(AUDIO_BANDS),
  };
  for (let b = 0; b < AUDIO_BANDS; b++) {
    out.bands[b] = lerp(a.bands[i * AUDIO_BANDS + b] / 255, a.bands[j * AUDIO_BANDS + b] / 255);
  }
  return out;
}

// 播放头是否在音频区间内见 animation-eval.js 的 audioActiveAt：那里要算上倍速（属性可能有关键帧），
// 所以区间判断不在这个纯内容模块里，避免逆向依赖。

export async function importAudioFile(file) {
  if (file.size > MAX_AUDIO_BYTES) throw new Error(t('audioObj.tooBig'));
  const ext = file.name.toLowerCase().split('.').pop();
  if (ext !== 'ogg' && ext !== 'wav') throw new Error(t('audioObj.badFormat'));

  const bytes = new Uint8Array(await file.arrayBuffer());
  const { decodeChannels, monoAt44100, analyzeSamples, detectBeats } = await import('./audio-analysis.js');
  // 一次解码拿两样东西：逐声道 PCM（采样级脚本 API 用）与 44100 单声道（特征分析用）
  const dec = await decodeChannels(bytes);
  const samples = await monoAt44100(dec.buffer);
  if (!samples || samples.length < AUDIO_FFT) throw new Error(t('audioObj.decodeFail'));

  const asset = {
    id: nextAudioId(),
    name: (file.name.replace(/\.(ogg|wav)$/i, '') || 'audio').trim(),
    fmt: ext,
    data: bytes,
    st: Math.max(0, Math.round(state.time)),
    durMs: Math.round((samples.length / AUDIO_SR) * 1000),
    hopCount: 0,
    bpm: 0,
    beatOffsetMs: 0,
    beats: [],
    onsetMax: 1,
    rms: null, peak: null, centroid: null, onset: null, rolloff: null, bands: null,
    vol: 1, speed: 1, pan: 0, fadeIn: 0, fadeOut: 0,   // 可关键帧的播放属性（见 audio-props.js）
  };
  const cols = await analyzeSamples(samples);
  quantizeColumns(asset, cols);
  // 采样级缓存：脚本 a.sampleAt()/a.peakAt() 直接读这份多声道 PCM（不进工程文件，
  // 工程里只有原始字节；不导入的话会在载入/首次播放解码时补注册）。
  setAssetPcm(asset.id, dec.channels, dec.sampleRate, dec.buffer);
  const beat = await detectBeats(samples);
  asset.bpm = beat.bpm;
  asset.beatOffsetMs = beat.offsetMs;
  asset.beats = beatGrid(asset.durMs, beat.bpm, beat.offsetMs);
  return normalizeAudioProps(asset);
}

// 由 BPM 网格 + 首拍偏移生成逐拍毫秒事件表（整数毫秒，与 .pdrawc 的 varint 编码一致；变速曲会漂，已知限制）
export function beatGrid(durMs, bpm, offsetMs) {
  if (!(bpm > 0)) return [];
  const step = 60000 / bpm;
  const beats = [];
  for (let ms = offsetMs % step; ms < durMs; ms += step) beats.push(Math.round(ms));
  return beats;
}

// 界面文案：bpm <= 0 是「测不出」（见 audio-analysis.js 的 detectBeats），显示成「未知」而不是误导性的 0
export function audioBpmText(a) {
  const bpm = Number(a && a.bpm);
  return bpm > 0 && Number.isFinite(bpm) ? String(Math.round(bpm * 100) / 100) : t('audioObj.unknown');
}
/** 拍点数文案：速度测不出时拍点表本来就是空的，报 0 会让人以为「算过，是 0」 */
export function audioBeatCountText(a) {
  const bpm = Number(a && a.bpm);
  if (!(bpm > 0 && Number.isFinite(bpm))) return t('audioObj.unknown');
  return String(((a && a.beats) || []).length);
}

export function deleteAudioAsset(a) {
  const idx = state.audios.indexOf(a);
  if (idx >= 0) state.audios.splice(idx, 1);
  if (state.selectedAudio === a.id) state.selectedAudio = null;
  // 属性轨道跟着对象走：留下 'a:<id>' 轨道会变成没有属主的孤儿轨道（导出时会被丢掉，预览也不该留着）
  state.tracks = state.tracks.filter(tr => !(tr.ids || []).includes(audioOwnerId(a.id)));
  clearAssetPcm(a.id);   // 采样级缓存跟着资产走，别留下几十 MB 的孤儿 PCM
}