// 音频播放（编辑器预览）：Web Audio 解码缓存 + 播放头驱动的播放/暂停/变速 scrub。
// 播放头落在音频区间内即出声；scrub 速率由时间轴速度映射（拖快播快、负速率倒放），漂移超阈值时停源重开。

import { state } from '../state/constants.js';
import { audioWindowAt } from './audio-assets.js';

const decodedCache = new Map();   // assetId -> AudioBuffer（解码中暂存 Promise，并发调用共用同一份）
let audioCtx = null;
let current = null;               // { id, src, rate, startCtxTime, startOffset }
let lastSample = null;            // { time, now }：scrub 速率采样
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
    return buf;
  }).catch(() => {
    if (gen === cacheGen) decodedCache.delete(a.id);     // 失败：清掉，下次再试
    return null;
  });
  decodedCache.set(a.id, p);
  return p;
}

export function clearAudioCache() {
  cacheGen++;
  decodedCache.clear();
  stopAudio();
}

function stopCurrent() {
  if (current) {
    try { current.src.stop(); } catch (e) { /* 已停止 */ }
    current = null;
  }
}
export function stopAudio() { stopCurrent(); }

// 主循环每帧调用：按 state.time/playing/scrubbing 同步 Web Audio 源。
export async function updateAudioPlayback() {
  if (typeof window === 'undefined') return;
  if (updating) return;   // 上一次还在解码：等它跑完，避免每帧各开一路并发解码
  updating = true;
  try {
    const a = state.audios.find(x => audioWindowAt(x, state.time) && (x.hopCount || 0) > 0);
    if (!a) { stopCurrent(); return; }
    const active = state.playing || state.scrubbing;
    if (!active) { stopCurrent(); return; }

    // 时间轴时间速度 → 播放速率。播放中跟随 playSpeed；scrub 按指针速度映射，负速率倒放。
    const now = performance.now();
    let rate = state.playing ? (state.playSpeed || 1) : 1;
    if (state.scrubbing) {
      if (lastSample && now > lastSample.now) {
        rate = (state.time - lastSample.time) / (now - lastSample.now);
        rate = Math.max(-4, Math.min(4, rate));
      }
      lastSample = { time: state.time, now };
      if (Math.abs(rate) < 0.02) { stopCurrent(); return; }
    }
    lastSample = { time: state.time, now };

    const buf = await decodeAsset(a);
    if (!buf) { stopCurrent(); return; }
    const localMs = Math.min(Math.max(state.time - (a.st || 0), 0), a.durMs || 0);
    const clamped = Math.min(localMs / 1000, Math.max(0, buf.duration - 0.02));

    if (current && current.id === a.id) {
      const actual = current.startOffset + (ctx().currentTime - current.startCtxTime) * current.rate;
      if (Math.abs(actual - clamped) > 0.06) {
        stopCurrent(); // 漂移超阈值：停源重开（scrub 跳变 / 循环回卷）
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

    const src = ctx().createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    src.connect(ctx().destination);
    try { src.start(0, clamped); } catch (e) { return; }
    current = { id: a.id, src, rate, startCtxTime: ctx().currentTime, startOffset: clamped };
  } finally {
    updating = false;
  }
}