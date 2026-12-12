// 时间轴效果块的几何：块矩形与点击判定、start/duration 钳制取整；以及标尺刻度与拖动吸附步长。
// 刻度/吸附是纯缩放计算，放在这里（纯函数，可单测）——UI 侧只传当前的每毫秒像素。

export const FX_EDGE_PX = 6;
export const FX_MIN_DURATION = 200;
const FX_SNAP_PX = 8;

// 标尺刻度档位（毫秒）：从 50ms 到 20 分钟，足够覆盖所有缩放
const NICE_STEPS = [50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000];

/** 根据缩放选出「好看」的主刻度间隔（毫秒）。targetPx 为主刻度目标像素间距。 */
export function tlNiceStep(pxPerMs, targetPx = 64) {
  const rough = Math.max(0.001, targetPx / Math.max(1e-6, pxPerMs));
  for (const s of NICE_STEPS) if (s >= rough - 1e-9) return s;
  return 1200000;
}

/**
 * 拖动播放头时的吸附步长（毫秒）= 当前缩放下标尺最小刻度的间距（主刻度 / 5）。
 * 于是「跳跃距离」随缩放变化：放大一格跳得细、缩小一格跳得粗。
 */
export function tlSnapStepMs(pxPerMs) {
  return Math.max(1, Math.round(tlNiceStep(pxPerMs, 40) / 5));
}

/** 把时间吸附到缩放决定的步长上（拖动播放头用；输入框里手打的数值不吸附）。 */
export function snapMsToStep(ms, stepMs) {
  const step = Math.max(1, Math.round(Number(stepMs) || 1));
  return Math.round((Number(ms) || 0) / step) * step;
}

export function clampEffectStart(ms) {
  return Math.max(0, Math.round((Number(ms) || 0) / 50) * 50);
}

export function clampEffectDuration(ms) {
  return Math.max(FX_MIN_DURATION, Math.round((Number(ms) || 0) / 100) * 100);
}

/** 效果块在其 lane 行里的矩形（CSS px）。rowY/rowH 是行带位置，由 lane 布局给。 */
export function effectLaneRect(fx, viewStart, pxPerMs, rowY, rowH) {
  const start = Number(fx && fx.start) || 0;
  const duration = Number(fx && fx.duration) || 0;
  const x0 = (start - viewStart) * pxPerMs;
  const x1 = ((start + duration) - viewStart) * pxPerMs;
  return { x0, x1, y0: rowY + 2, y1: rowY + rowH - 2 };
}

/**
 * 两端调整起止时间。缩小时每端最多占块宽的四分之一，留出可移动的区域。
 */
export function hitEffectLane(fx, px, py, viewStart, pxPerMs, rowY, rowH) {
  if (!fx || !fx.id) return null;
  const r = effectLaneRect(fx, viewStart, pxPerMs, rowY, rowH);
  if (px < r.x0 || px > r.x1) return null;
  if (py < r.y0 || py > r.y1) return null;
  const edge = Math.min(FX_EDGE_PX, (r.x1 - r.x0) / 4);
  if (px <= r.x0 + edge) return 'trim-start';
  if (px >= r.x1 - edge) return 'stretch';
  return 'move';
}

/** 根据按下时的区间和位移求新范围；吸附时整块两端都可以对齐时间点。 */
export function dragEffectRange(mode, start, duration, delta, pxPerMs, targets, bypass) {
  const end = start + duration;
  const minDuration = Math.min(duration, FX_MIN_DURATION);
  const anchors = mode === 'move' ? [start, end] : [mode === 'trim-start' ? start : end];
  const minDelta = mode === 'stretch' ? minDuration - duration : -start;
  const maxDelta = mode === 'trim-start' ? duration - minDuration : Infinity;
  let snap = null;
  let distance = FX_SNAP_PX / pxPerMs;
  if (!bypass) {
    for (const time of targets) {
      for (const anchor of anchors) {
        const toTarget = time - anchor;
        const gap = Math.abs(toTarget - delta);
        if (toTarget < minDelta || toTarget > maxDelta || gap >= distance) continue;
        distance = gap;
        snap = { time, delta: toTarget };
      }
    }
  }
  const step = bypass ? 1 : mode === 'stretch' ? 100 : 50;
  const shift = snap?.delta ?? Math.min(maxDelta, Math.max(minDelta, snapMsToStep(delta, step)));
  const nextStart = mode === 'stretch' ? start : start + shift;
  const nextDuration = mode === 'move' ? duration : duration + (mode === 'stretch' ? shift : -shift);
  return { start: nextStart, duration: nextDuration, snapTime: snap?.time ?? null };
}
