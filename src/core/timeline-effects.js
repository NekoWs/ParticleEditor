// 时间轴效果块的几何：块矩形、命中判定、起始/时长的钳制与取整。
//
// 为什么纯函数：拖拽命中与时间换算是最容易写出「只在鼠标手感里出 bug」的地方——
// 差 1px 的命中区、取整方向、钳制边界，单测里必须逐条钉死，不能让它们散在事件处理里。
// 画布绘制（panels.drawTimeline）与拖拽（main.js 的 tlCanvas 事件）都调用这里，两边共用同一套公式，
// 保证「画在哪、就点得中哪」。
//
// 规则（与播放端/预览一致）：
// - start 钳到 ≥0，按 50ms 取整（时间轴 tick 粒度）。
// - duration 钳到 ≥200ms，按 100ms 取整。
// - 右缘 6px 内命中 = 拉长度；其余 = 拖动整块。

export const FX_BLOCK_TOP_OFFSET = 10;   // 块带离画布底部的距离（块高 12px，位于标尺上方）
export const FX_BLOCK_HEIGHT = 12;
export const FX_EDGE_PX = 6;             // 右缘命中带宽度
export const FX_MIN_DURATION = 200;

export function clampEffectStart(ms) {
  return Math.max(0, Math.round((Number(ms) || 0) / 50) * 50);
}

export function clampEffectDuration(ms) {
  return Math.max(FX_MIN_DURATION, Math.round((Number(ms) || 0) / 100) * 100);
}

/** 效果块在时间轴画布上的矩形（CSS px）。viewStart 毫秒、pxPerMs 缩放、w/h 画布尺寸。 */
export function effectBlockRect(fx, viewStart, pxPerMs, w, h) {
  const start = Number(fx && fx.start) || 0;
  const duration = Number(fx && fx.duration) || 0;
  const x0 = (start - viewStart) * pxPerMs;
  const x1 = ((start + duration) - viewStart) * pxPerMs;
  const y0 = h - FX_BLOCK_TOP_OFFSET - FX_BLOCK_HEIGHT;
  return { x0, x1, y0, y1: h - FX_BLOCK_TOP_OFFSET };
}

/**
 * 命中判定：返回 { mode: 'move' | 'stretch', id } 或 null。
 * px/py 是画布 CSS 坐标（clientX/Y 减 canvas.getBoundingClientRect() 的 left/top）。
 * 重叠时**后绘制的块（列表靠后的）优先**——画在上面的就该先被点到，否则用户点到的永远不是
 * 他看见的那块（两个块完全重叠时尤其明显：列表顺序会让点击「打不中最上面的」）。
 */
export function hitEffectBlock(effects, px, py, viewStart, pxPerMs, w, h) {
  const list = Array.isArray(effects) ? effects : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const fx = list[i];
    if (!fx || !fx.id) continue;
    const r = effectBlockRect(fx, viewStart, pxPerMs, w, h);
    if (px < r.x0 || px > r.x1) continue;
    if (py < r.y0 - 2 || py > r.y1 + 2) continue;
    if (px >= r.x1 - FX_EDGE_PX) return { mode: 'stretch', id: fx.id };
    return { mode: 'move', id: fx.id };
  }
  return null;
}

/** 拖动整块：按指针所在毫秒回推起始（grabOffsetMs = 按下时指针毫秒 − 块起始）。 */
export function effectStartFromDrag(pointerMs, grabOffsetMs) {
  return clampEffectStart(pointerMs - grabOffsetMs);
}

/** 拉伸右缘：按指针所在毫秒定时长（起始不变）。 */
export function effectDurationFromDrag(fx, pointerMs) {
  const start = Number(fx && fx.start) || 0;
  return clampEffectDuration(pointerMs - start);
}