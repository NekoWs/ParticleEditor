/* 贴图重采样：双线性缩放采样（resampleRGBA 纯函数） */
import { describe, it, expect } from 'vitest';
import { resampleRGBA } from '../../src/ui/resample.js';

const px = (r, g, b, a) => [r, g, b, a];
const image = (w, h, pixels) => {
  const d = new Uint8ClampedArray(w * h * 4);
  pixels.forEach((p, i) => { d.set(p, i * 4); });
  return { d, w, h };
};

describe('resampleRGBA', () => {
  it('1:1 原样', () => {
    const { d, w, h } = image(2, 2, [
      px(255, 0, 0, 255), px(0, 255, 0, 255),
      px(0, 0, 255, 255), px(255, 255, 255, 128),
    ]);
    const out = resampleRGBA(d, w, h, 2, 2);
    expect(out[0]).toBeCloseTo(1);
    expect(out[1]).toBeCloseTo(0);
    expect(out[2]).toBeCloseTo(0);
    expect(out[3]).toBeCloseTo(1);
    expect(out[3 * 4]).toBeCloseTo(1);   // g
    expect(out[2 * 4 + 2]).toBeCloseTo(1); // b
    expect(out[3 * 4 + 3]).toBeCloseTo(128 / 255);
  });

  it('2×2 全透明色 → 1×1 平均', () => {
    const { d, w, h } = image(2, 2, [
      px(255, 0, 0, 255), px(255, 0, 0, 255),
      px(255, 0, 0, 255), px(255, 0, 0, 255),
    ]);
    const out = resampleRGBA(d, w, h, 1, 1);
    expect(out[0]).toBeCloseTo(1);
    expect(out[1]).toBeCloseTo(0);
    expect(out[2]).toBeCloseTo(0);
    expect(out[3]).toBeCloseTo(1);
  });

  it('透明像素不污染颜色（按预期平均）', () => {
    const { d, w, h } = image(2, 1, [
      px(255, 255, 255, 255), px(255, 0, 0, 0),
    ]);
    const out = resampleRGBA(d, w, h, 1, 1);
    expect(out[0]).toBeCloseTo(1);
    expect(out[1]).toBeCloseTo(1);
    expect(out[2]).toBeCloseTo(1);
    expect(out[3]).toBeCloseTo(0.5);
  });

  it('降采样邻居贡献按占比加权', () => {
    const { d, w, h } = image(3, 1, [
      px(255, 0, 0, 255), px(0, 255, 0, 255), px(0, 0, 255, 255),
    ]);
    const out = resampleRGBA(d, w, h, 2, 1);
    // 输出 0 取 p0 全部 + p1 一半 → 2/3 红、1/3 绿
    expect(out[0]).toBeCloseTo(2 / 3);
    expect(out[1]).toBeCloseTo(1 / 3);
    expect(out[2]).toBeCloseTo(0);
    expect(out[3]).toBeCloseTo(1);
    // 输出 1 取 p1 一半 + p2 全部 → 1/3 绿、2/3 蓝
    expect(out[4]).toBeCloseTo(0);
    expect(out[5]).toBeCloseTo(1 / 3);
    expect(out[6]).toBeCloseTo(2 / 3);
    expect(out[7]).toBeCloseTo(1);
  });

  it('半透明像素按 alpha 加权平均（预乘）', () => {
    const { d, w, h } = image(2, 1, [
      px(255, 0, 0, 100), px(0, 0, 255, 200),
    ]);
    const out = resampleRGBA(d, w, h, 1, 1);
    expect(out[3]).toBeCloseTo((100 + 200) / 2 / 255);
    // 颜色 = (红*100 + 蓝*200) / (100+200)
    expect(out[0]).toBeCloseTo((255 * 100) / 300 / 255);
    expect(out[1]).toBeCloseTo(0);
    expect(out[2]).toBeCloseTo((255 * 200) / 300 / 255);
  });

  it('写入调用方给的 out 数组', () => {
    const { d, w, h } = image(1, 1, [px(10, 20, 30, 40)]);
    const out = new Float32Array(4);
    const ret = resampleRGBA(d, w, h, 1, 1, out);
    expect(ret).toBe(out);
    expect(out[0]).toBeCloseTo(10 / 255);
    expect(out[3]).toBeCloseTo(40 / 255);
  });
});