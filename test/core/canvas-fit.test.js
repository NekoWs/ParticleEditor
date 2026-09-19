/* 高 DPI 画布适配：按 devicePixelRatio 放大画布实际像素并缩放绘图上下文，返回 CSS 像素尺寸。 */
import { describe, it, expect, afterEach } from 'vitest';
import { fitCanvasDpr } from '../../src/ui/canvas-fit.js';

// 模块在调用时才读 window：每个用例设假 window，结束后清掉。
afterEach(() => { delete globalThis.window; });

function fakeCanvas(w, h) {
  return { clientWidth: w, clientHeight: h, width: 0, height: 0 };
}

describe('fitCanvasDpr', () => {
  it('按 dpr 放大画布像素并设置 ctx 变换，返回 CSS 尺寸', () => {
    globalThis.window = { devicePixelRatio: 2 };
    const canvas = fakeCanvas(320, 180);
    const calls = [];
    const ctx = { setTransform: (...args) => calls.push(args) };

    const r = fitCanvasDpr(canvas, ctx);

    expect(r).toEqual({ w: 320, h: 180 });
    expect(canvas.width).toBe(640);
    expect(canvas.height).toBe(360);
    expect(calls).toEqual([[2, 0, 0, 2, 0, 0]]);
  });

  it('window 缺 devicePixelRatio 时回退 1', () => {
    globalThis.window = {};
    const canvas = fakeCanvas(200, 100);
    const calls = [];
    const ctx = { setTransform: (...args) => calls.push(args) };

    const r = fitCanvasDpr(canvas, ctx);

    expect(r).toEqual({ w: 200, h: 100 });
    expect(canvas.width).toBe(200);
    expect(canvas.height).toBe(100);
    expect(calls).toEqual([[1, 0, 0, 1, 0, 0]]);
  });

  it('clientWidth / clientHeight 为 0 时回退 1', () => {
    globalThis.window = { devicePixelRatio: 3 };
    const canvas = fakeCanvas(0, 0);
    const calls = [];
    const ctx = { setTransform: (...args) => calls.push(args) };

    const r = fitCanvasDpr(canvas, ctx);

    expect(r).toEqual({ w: 1, h: 1 });
    expect(canvas.width).toBe(3);
    expect(canvas.height).toBe(3);
    expect(calls).toEqual([[3, 0, 0, 3, 0, 0]]);
  });
});