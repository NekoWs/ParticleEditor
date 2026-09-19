// 音频播放（编辑器预览）：Web Audio 解码缓存 + 播放头驱动的播放。
//
// 行为（仿 FL Studio）：
// - **只有播放状态出声**：拖动播放头（scrub）本身不发声，也不会变速刮擦——停止时拖动是安静的。
// - 播放中拖动播放头 → 位置按时间轴缩放吸附跳格（吸附在 main/timeline-layers 的拖动处做），
//   音源发现「实际位置 vs 播放头」差超过阈值就停源、从新位置重开，于是听到的是一格一格的跳播。
// - 换源时做 4ms 淡入 / 淡出：跳格与循环回卷不会「咔」一声。

import { state } from '../state/constants.js';
import { audioWindowAt } from './audio-assets.js';
import { setAssetPcm, clearAllAssetPcm } from './audio-pcm.js';

const FADE_S = 0.004;             // 换源淡入淡出时长（秒）
const DRIFT_TOL_S = 0.06;         // 实际播放位置与播放头差超过它就重开
const decodedCache = new Map();   // assetId -> AudioBuffer（解码中暂存 Promise，并发调用共用同一份）
let audioCtx = null;
let current = null;               // { id, src, gain, rate, startCtxTime, startOffset }
let cacheGen = 0;                 // clearAudioCache 的代数：清空后，还在飞行的解码不再回填
let updating = false;             // updateAudioPlayback 重入闸：解码期间每帧调用不能各开一路

function ctx() {
  if (!audioCtx) {
    // noinspection JSUnresolvedVariable
    const AC = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AC();
  }
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
}

export async function decodeAsset(a) {
  if (decodedCache.has(a.id)) return decodedCache.get(a.id);
  if (!a.data || !a.data.length) return null;
  // 先把解码 Promise 放进缓存：decodeAudioData 要几百毫秒，期间每帧的 updateAudioPlayback
  // 都会再进来一次，不复用同一份就会对同一文件并发解码几十遍，整段 PCM 同时驻留内存 → OOM。
  const gen = cacheGen;
  const p = ctx().decodeAudioData(
    a.data.buffer.slice(a.data.byteOffset, a.data.byteOffset + a.data.byteLength),
  ).then((buf) => {
    if (gen === cacheGen) decodedCache.set(a.id, buf);   // 成功：缓存换成真缓冲
    registerPcm(a.id, buf);                              // 顺带把采样给脚本用（a.sampleAt/a.peakAt）
    return buf;
  }).catch(() => {
    if (gen === cacheGen) decodedCache.delete(a.id);     // 失败：清掉，下次再试
    return null;
  });
  decodedCache.set(a.id, p);
  return p;
}

// 解码出来的缓冲 → 注册给脚本（a.sampleAt/a.peakAt）：逐声道原样保留（不降混），
// 声道数组是 AudioBuffer 的视图，buffer 一起挂住防回收。脚本按声道号读。
function registerPcm(id, buf) {
  try {
    const channels = [];
    for (let c = 0; c < buf.numberOfChannels; c++) channels.push(buf.getChannelData(c));
    setAssetPcm(id, channels, buf.sampleRate, buf);
  } catch (e) { /* 拿不到通道数据就算了：脚本那两个方法会回 0 */ }
}

export function clearAudioCache() {
  cacheGen++;
  decodedCache.clear();
  clearAllAssetPcm();
  stopAudio();
}

// 停源：先按 4ms 淡出再 stop，避免跳格/回卷时的爆音。
function stopCurrent() {
  if (!current) return;
  const c = current;
  current = null;
  try {
    const t = ctx().currentTime;
    if (c.gain) {
      c.gain.gain.cancelScheduledValues(t);
      c.gain.gain.setValueAtTime(c.gain.gain.value, t);
      c.gain.gain.linearRampToValueAtTime(0, t + FADE_S);
      c.src.stop(t + FADE_S * 1.5);
    } else {
      c.src.stop();
    }
  } catch (e) { /* 已停止 */ }
}
export function stopAudio() { stopCurrent(); }

// 主循环每帧调用：只有 state.playing 才出声（scrub 本身不发声）；
// 播放头跳格（拖动吸附 / 循环回卷）时按漂移阈值停源重开，听到的是一格一格跳播。
export async function updateAudioPlayback() {
  if (typeof window === 'undefined') return;
  if (updating) return;   // 上一次还在解码：等它跑完，避免每帧各开一路并发解码
  updating = true;
  try {
    if (!state.playing) { stopCurrent(); return; }   // 只有播放时会播放
    const a = state.audios.find(x => audioWindowAt(x, state.time) && (x.hopCount || 0) > 0);
    if (!a) { stopCurrent(); return; }

    const rate = state.playSpeed || 1;
    const buf = await decodeAsset(a);
    if (!buf) { stopCurrent(); return; }
    const localMs = Math.min(Math.max(state.time - (a.st || 0), 0), a.durMs || 0);
    const clamped = Math.min(localMs / 1000, Math.max(0, buf.duration - 0.02));

    if (current && current.id === a.id) {
      const actual = current.startOffset + (ctx().currentTime - current.startCtxTime) * current.rate;
      if (Math.abs(actual - clamped) > DRIFT_TOL_S) {
        stopCurrent(); // 播放头跳格（拖动吸附 / 循环回卷）：停源，下面从新位置重开
      } else {
        if (Math.abs(current.rate - rate) > 1e-3) {
          current.rate = rate;
          current.src.playbackRate.value = rate;
          current.startCtxTime = ctx().currentTime;
          current.startOffset = actual; // 换速率后从当前实际位置重新起算
        }
        return;
      }
    } else if (current && current.id !== a.id) {
      stopCurrent();
    }

    const c = ctx();
    const src = c.createBufferSource();
    const gain = c.createGain();
    src.buffer = buf;
    src.playbackRate.value = rate;
    src.connect(gain);
    gain.connect(c.destination);
    // 淡入 4ms：从静止起播或跳格重开都不会「咔」一声
    gain.gain.setValueAtTime(0, c.currentTime);
    gain.gain.linearRampToValueAtTime(1, c.currentTime + FADE_S);
    try { src.start(0, clamped); } catch (e) { return; }
    current = { id: a.id, src, gain, rate, startCtxTime: c.currentTime, startOffset: clamped };
  } finally {
    updating = false;
  }
}