// 属性面板 / 底部时间轴标尺 / 函数对象属性面板：右侧属性面板显示与写入、
// 底部播放进度标尺与 scrub 自动平移、函数对象属性面板与变量关键帧编辑。

import { palette, paletteRgba } from './palette.js';
import { previewRange } from '../state/preview-range.js';
import { state } from '../state/constants.js';
import { rgbToHex, hexToRgb } from './ui.js';
import { fitCanvasDpr } from './canvas-fit.js';
import { tlNiceStep, tlSnapStepMs, snapMsToStep } from '../effects/timeline-effects.js';
// 标尺刻度档位原地维护在 effects/timeline-effects.js（纯函数、可单测），这里只转出去给 lane 用。
export { tlNiceStep };
// 动态属性面板（菱形启用轨道 / 按选中对象渲染）由 prop-panel.js 提供。
export { updatePropPanel, refreshPropPanel } from './prop-panel.js';
export { rgbToHex, hexToRgb };

// —— 时间轴（底部：仅播放进度） ——

export let TL_PX_PER_MS = 0.04;   // 每毫秒像素（可缩放，见 setTLPxPerMs）
export function setTLPxPerMs(v) { TL_PX_PER_MS = Math.max(0.001, Math.min(4, v)); }
export let timelineViewStart = 0;
// 组件时间轴左侧负轴（负毫秒）：0ms 不贴画布左缘，
// 配合钉边缘余量让播放头/关键帧能真正停在 0 上
export const COMP_TL_MIN_VIEW_START = -250;
export let compTimelineViewStart = COMP_TL_MIN_VIEW_START;
// 跨模块写入（main / tree / timeline-layers 的平移与自动追赶）。
export function setTimelineViewStart(v) { timelineViewStart = v; }
export function setCompTimelineViewStart(v) { compTimelineViewStart = v; }

export function updateLoopIndicator() {
  const el = document.getElementById('loop-indicator');
  if (el) el.style.opacity = state.loop ? '1' : '0.25';
}

export function drawTimeline() {
  const canvas = document.getElementById('timeline');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const { w, h } = fitCanvasDpr(canvas, ctx);
  ctx.clearRect(0, 0, w, h);
  const pxPerMs = TL_PX_PER_MS;
  const viewEnd = timelineViewStart + w / pxPerMs;
  ctx.fillStyle = palette('panel2'); ctx.fillRect(0, 0, w, h);

  const range = previewRange(state.projectFile, Infinity);
  if (range) {
    const x = (range.start - timelineViewStart) * pxPerMs;
    const width = (range.end - range.start) * pxPerMs;
    ctx.fillStyle = paletteRgba('accent', 0.22);
    ctx.fillRect(x, 0, width, h);
    ctx.fillStyle = palette('accent');
    ctx.fillRect(x, h - 3, width, 3);
    ctx.fillRect(x, 0, 2, h);
    ctx.fillRect(x + width - 2, 0, 2, h);
  }

  // 缩放自适应的刻度：主刻度带数字；主刻度 ≥ 100ms 时按秒显示，更细（50ms 档）时按毫秒显示。
  const major = tlNiceStep(pxPerMs, 40);
  const unit = major >= 100 ? 's' : 'ms';
  const minor = major / 5;
  const start = Math.max(0, Math.floor(timelineViewStart / minor) * minor);
  const count = Math.ceil((viewEnd - start) / minor) + 1;
  // 主刻度用不透明文字色而非 borderSoft（对比度只有 1.03:1，等于没有标尺）
  const tickMinor = paletteRgba('muted', 0.6);
  const tickMajor = palette('muted');
  ctx.fillStyle = paletteRgba('text', 0.8);
  ctx.font = '11px sans-serif';
  ctx.textBaseline = 'top';
  for (let i = 0; i < count; i++) {
    const t = start + i * minor;
    if (t < 0 || t > viewEnd + minor) continue;
    const x = (t - timelineViewStart) * pxPerMs;
    const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
    ctx.strokeStyle = isMajor ? tickMajor : tickMinor;
    ctx.beginPath();
    ctx.moveTo(x, h - (isMajor ? 13 : 6));
    ctx.lineTo(x, h);
    ctx.stroke();
    if (isMajor) ctx.fillText(tlFormatMs(t, unit), x + 3, 2);
  }

  // 效果块画在 lane 画布（timeline-layers.js 的 drawEffectLane），标尺只画刻度与播放头
  const phx = Math.max(0, Math.min(w, (state.time - timelineViewStart) * pxPerMs));
  ctx.strokeStyle = palette('playhead'); ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(phx, 0); ctx.lineTo(phx, h); ctx.stroke();
  ctx.fillStyle = palette('playhead'); ctx.beginPath();
  ctx.moveTo(Math.max(0, phx - 5), 0); ctx.lineTo(Math.min(w, phx + 5), 0); ctx.lineTo(phx, 8);
  ctx.closePath(); ctx.fill();
}

export function tlFormatMs(v, unit) {
  const ms = Math.round(v);
  if (unit === 's') {
    const s = ms / 1000;
    return (Number.isInteger(s) ? s : Math.round(s * 100) / 100) + 's';
  }
  return ms + 'ms';
}

// 拖动播放头时的吸附步长与吸附：纯计算在 effects/timeline-effects.js（可单测），
// 这里只把当前缩放的 TL_PX_PER_MS 接进去。
export function timelineSnapMs() {
  return tlSnapStepMs(TL_PX_PER_MS);
}

/** 把时间吸附到缩放决定的步长上（拖动播放头用；输入框里手打的数值不吸附）。 */
export function snapTimelineMs(ms) {
  return snapMsToStep(ms, timelineSnapMs());
}

export function timelineXToMs(clientX) {
  const canvas = document.getElementById('timeline');
  const rect = canvas.getBoundingClientRect();
  return timelineViewStart + (clientX - rect.left) / TL_PX_PER_MS;
}

// scrub 播放头拖动：AE 式「滞后自动平移」。
// drag 是拖动状态对象（读写 drag.edge/edgeVs/peakOut，跨帧记住追赶方向与峰值）；pinMarginPx 是钉边缘时
// 播放头留在可视区内的距离。返回 { viewStart, time }。
// 指针在可视区内 1:1 跟随、视图不动；越过右/左缘后视图单向往外追赶（播放头钉在边缘内侧）；
// 指针仍在可视区外时视图不回缩，重新进入可视区才恢复跟随。
export function scrubAutoPan(drag, clientX, rect, viewStart, time, pxPerMs, minStart, pinMarginPx) {
  const W = rect.width;
  const x = clientX - rect.left;         // 相对画布左缘（可 <0 或 >W）
  const m = Math.max(0, pinMarginPx || 0); // 钉边缘的可见余量（像素）
  if (drag.edge === undefined) drag.edge = 0;

  if (drag.edge === 0) {
    if (x >= W) {                        // 越过右缘 → 进入右追赶
      drag.edge = 1;
      drag.edgeVs = viewStart;
      drag.peakOut = x - W;
      return { viewStart, time: viewStart + (W - m) / pxPerMs };  // 钉右缘内侧
    }
    if (x <= 0) {                        // 越过左缘 → 进入左追赶
      drag.edge = -1;
      drag.edgeVs = viewStart;
      drag.peakOut = -x;
      return { viewStart, time: Math.max(0, viewStart + m / pxPerMs) };   // 钉左缘内侧
    }
    return { viewStart, time: Math.max(0, viewStart + x / pxPerMs) }; // 可视区内：跟随指针
  }

  if (drag.edge === 1) {
    if (x >= W) {                        // 仍在右缘外：单调右追，反向不回缩
      drag.peakOut = Math.max(drag.peakOut, x - W);
      const vs = drag.edgeVs + drag.peakOut / pxPerMs;
      return { viewStart: vs, time: vs + (W - m) / pxPerMs };     // 钉右缘内侧
    }
    drag.edge = 0;                       // 指针回到可视区 → 恢复跟随
    return { viewStart, time: Math.max(0, viewStart + x / pxPerMs) };
  }

  // drag.edge === -1
  if (x <= 0) {                          // 仍在左缘外：单调左追，反向不回缩
    drag.peakOut = Math.max(drag.peakOut, -x);
    const vs = Math.max(minStart, drag.edgeVs - drag.peakOut / pxPerMs);
    return { viewStart: vs, time: Math.max(0, vs + m / pxPerMs) };          // 钉左缘内侧
  }
  drag.edge = 0;                         // 指针回到可视区 → 恢复跟随
  return { viewStart, time: Math.max(0, viewStart + x / pxPerMs) };
}
