// 时间轴效果块的几何：块矩形与点击判定、start/duration 钳制取整。
// 规则：start ≥0 按 50ms 取整；duration ≥200ms 按 100ms 取整；右缘 6px 内点击 = 拉长度，其余 = 拖动整块。

export const FX_EDGE_PX = 6;             // 右缘点击区宽度
export const FX_MIN_DURATION = 200;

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
 * 单块点击：返回 'move' | 'stretch' | null（px/py 是画布 CSS 坐标）。
 * 右缘 FX_EDGE_PX 内点击 = stretch（拉长度），块体 = move（拖动整块）。
 */
export function hitEffectLane(fx, px, py, viewStart, pxPerMs, rowY, rowH) {
  if (!fx || !fx.id) return null;
  const r = effectLaneRect(fx, viewStart, pxPerMs, rowY, rowH);
  if (px < r.x0 || px > r.x1) return null;
  if (py < r.y0 || py > r.y1) return null;
  return px >= r.x1 - FX_EDGE_PX ? 'stretch' : 'move';
}