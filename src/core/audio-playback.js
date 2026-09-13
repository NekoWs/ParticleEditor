// 音频播放（编辑器预览）：Web Audio 解码缓存 + 播放头驱动的播放/暂停 + 变速 scrub。
// 播放或拖动时间轴时，播放头在音频区间内即出声；scrub 速率由时间轴时间速度映射
// （拖快播快、拖慢播慢，负速率倒放），漂移超阈值时停源 + offset 重开。

import { state } from './constants.js';
import { audioWindowAt } from './audio-assets.js';

const decodedCache = new Map();   // assetId -> AudioBuffer
let audioCtx = null;
let current = null;               // { id, src, rate, startCtxTime, startOffset }
let lastSample = null;            // { time, now }：scrub 速率采样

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
  const buf = await ctx().decodeAudioData(
    a.data.buffer.slice(a.data.byteOffset, a.data.byteOffset + a.data.byteLength),
  );
  decodedCache.set(a.id, buf);
  return buf;
}

export function clearAudioCache() {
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
        current.startOffset = actual; // 换速率后按当前实际位置重锚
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
}