// 高 DPI 画布尺寸适配：按 devicePixelRatio 放大后备像素，并把绘图上下文按 dpr 变换，
// 后续绘制一律使用 CSS 像素坐标。返回 { w, h }（CSS 像素尺寸）。
export function fitCanvasDpr(canvas, ctx) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 1, h = canvas.clientHeight || 1;
  canvas.width = w * dpr; canvas.height = h * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { w, h };
}