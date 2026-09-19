// 音频播放（编辑器预览）：Web Audio 解码缓存 + 播放头驱动的播放。
//
// 行为（仿 FL Studio）：
// - **只有播放状态出声**：拖动播放头（scrub）本身不发声，也不会变速刮擦——停止时拖动是安静的。
// - 播放中拖动播放头 → 位置按时间轴缩放吸附跳格（吸附在 main/timeline-layers 的拖动处做），
//   音源发现「实际位置 vs 播放头」差超过阈值就停源、从新位置重开，于是听到的是一格一格的跳播。
// - 换源时做 4ms 淡入 / 淡出：跳格与循环回卷不会「咔」一声。
// - 音频对象的属性（音量/倍速/声像/淡入淡出，可打关键帧）每帧按播放头求值后应用到音源：
//   音量与淡入淡出合成一个增益、声像走 StereoPanner、倍速走 playbackRate（同时决定内容位置）。

import { state } from '../state/constants.js';
// 只依赖求值层（animation-eval）：animation.js 会连带 render.js 与整片 UI，音频播放用不着那些。
import { audioActiveAt, audioContentMsAt, audioPropAt } from './animation-eval.js';
import { audioFadeEnv, audioSpeedOf } from './audio-props.js';
import { setAssetPcm, clearAllAssetPcm } from './audio-pcm.js';

const FADE_S = 0.004;             // 换源淡入淡出时长（秒）
const GAIN_SMOOTH_S = 0.02;       // 音量/包络变化的平滑时长（秒）：逐帧设值也不爆音
const DRIFT_TOL_S = 0.06;         // 实际播放位置与播放头差超过它就重开
const decodedCache = new Map();   // assetId -> AudioBuffer（解码中暂存 Promise，并发调用共用同一份）
let audioCtx = null;
let current = null;               // { id, src, gain, panner, rate, posSec, lastCtxTime, gainTarget, panTarget }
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

// 把音频对象的属性（可关键帧）按播放头应用到音源：增益 = 音量 × 淡入淡出包络，
// 声像走 StereoPanner，倍速走 playbackRate。返回本帧实际生效的播放速率（内容位置的推进率）。
function applyMix(a, c) {
  const ms = state.time;
  const gain = Math.max(0, audioPropAt(a, 'vol', ms));
  const pan = Math.max(-1, Math.min(1, audioPropAt(a, 'pan', ms)));
  const speed = audioSpeedOf(audioPropAt(a, 'speed', ms));
  const contentMs = audioContentMsAt(a, ms);
  const env = audioFadeEnv(contentMs, a.durMs || 0, audioPropAt(a, 'fadeIn', ms), audioPropAt(a, 'fadeOut', ms));
  const now = ctx().currentTime;
  const target = gain * env;
  if (Math.abs(target - c.gainTarget) > 1e-4) {
    const g = c.gain.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(target, now + GAIN_SMOOTH_S);   // 20ms 平滑：逐帧设值也不阶跃爆音
    c.gainTarget = target;
  }
  if (c.panner && Math.abs(pan - c.panTarget) > 1e-4) {
    c.panner.pan.value = pan;
    c.panTarget = pan;
  }
  const rate = (state.playSpeed || 1) * speed;
  if (Math.abs(rate - c.rate) > 1e-4) c.src.playbackRate.value = rate;
  return rate;
}

// 主循环每帧调用：只有 state.playing 才出声（scrub 本身不发声）；
// 播放头跳格（拖动吸附 / 循环回卷）时按漂移阈值停源重开，听到的是一格一格跳播。
export async function updateAudioPlayback() {
  if (typeof window === 'undefined') return;
  if (updating) return;   // 上一次还在解码：等它跑完，避免每帧各开一路并发解码
  updating = true;
  try {
    if (!state.playing) { stopCurrent(); return; }   // 只有播放时会播放
    const a = state.audios.find(x => audioActiveAt(x, state.time) && (x.hopCount || 0) > 0);
    if (!a) { stopCurrent(); return; }

    const buf = await decodeAsset(a);
    if (!buf) { stopCurrent(); return; }
    // 目标内容位置（秒）：倍速参与映射（内容位置 = (播放头 − 起点) × 倍速）
    const target = Math.min(audioContentMsAt(a, state.time) / 1000, Math.max(0, buf.duration - 0.02));

    if (current && current.id === a.id) {
      // 内容位置按播放速率积分推进（倍速可关键帧），与目标位置比漂移
      const now = ctx().currentTime;
      current.posSec += (now - current.lastCtxTime) * current.rate;
      current.lastCtxTime = now;
      if (Math.abs(current.posSec - target) > DRIFT_TOL_S) {
        stopCurrent(); // 播放头跳格（拖动吸附 / 循环回卷）：停源，下面从新位置重开
      } else {
        current.rate = applyMix(a, current);
        return;
      }
    } else if (current) {
      stopCurrent();
    }

    const c = ctx();
    const src = c.createBufferSource();
    const gain = c.createGain();
    src.buffer = buf;
    // 声像：浏览器支持就串一个 StereoPanner（老环境没有就退回纯增益）
    const panner = typeof c.createStereoPanner === 'function' ? c.createStereoPanner() : null;
    const speed = audioSpeedOf(audioPropAt(a, 'speed', state.time));
    const rate = (state.playSpeed || 1) * speed;
    src.playbackRate.value = rate;
    src.connect(gain);
    if (panner) gain.connect(panner); else gain.connect(c.destination);
    if (panner) panner.connect(c.destination);
    // 淡入 4ms：从静止起播或跳格重开都不会「咔」一声；音量与包络随后逐帧覆盖
    const startGain = Math.max(0, audioPropAt(a, 'vol', state.time))
      * audioFadeEnv(audioContentMsAt(a, state.time), a.durMs || 0,
        audioPropAt(a, 'fadeIn', state.time), audioPropAt(a, 'fadeOut', state.time));
    gain.gain.setValueAtTime(0, c.currentTime);
    gain.gain.linearRampToValueAtTime(startGain, c.currentTime + FADE_S);
    if (panner) panner.pan.value = Math.max(-1, Math.min(1, audioPropAt(a, 'pan', state.time)));
    try { src.start(0, target); } catch (e) { return; }
    current = {
      id: a.id, src, gain, panner, rate,
      posSec: target, lastCtxTime: c.currentTime,
      gainTarget: startGain, panTarget: panner ? panner.pan.value : 0,
    };
  } finally {
    updating = false;
  }
}