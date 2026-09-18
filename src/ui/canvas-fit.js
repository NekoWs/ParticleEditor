// 高 DPI 适配：按 devicePixelRatio 放大画布实际像素并缩放绘图上下文，之后的绘制一律用 CSS 像素坐标。返回 { w, h }（CSS 像素）。
export function fitCanvasDpr(canvas, ctx) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 1, h = canvas.clientHeight || 1;
  canvas.width = w * dpr; canvas.height = h * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { w, h };
}