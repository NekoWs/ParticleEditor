/* color.js：颜色构造、分量访问、RGB/HSV 互转与 COLOR_METHODS 实例方法。 */
import { describe, it, expect } from 'vitest';

import { vec2, vec3, vec4 } from '../../src/script/vec.js';
import {
  color, isColor, colorComponent, colorWithComponent, colorFromVec, colorToVec4,
  red, green, blue, alpha, rgb2hsv, hsv2rgb, hue, saturation, value, COLOR_METHODS,
} from '../../src/script/color.js';

describe('构造与判定', () => {
  it('color 记录 rgba，isColor 只认颜色', () => {
    expect(color(1, 2, 3, 4)).toEqual({ t: 'color', r: 1, g: 2, b: 3, a: 4 });
    expect(isColor(color(0, 0, 0, 1))).toBe(true);
    expect(isColor({ r: 1, g: 1, b: 1 })).toBe(false);
    expect(isColor(vec3(1, 1, 1))).toBe(false);
    expect(isColor(null)).toBe(false);
  });
});

describe('分量访问与写入', () => {
  const c = () => color(0.25, 0.5, 0.75, 0.5);

  it('x/y/z/w 与 alpha 都是别名', () => {
    expect(colorComponent(c(), 'x')).toBe(0.25);
    expect(colorComponent(c(), 'y')).toBe(0.5);
    expect(colorComponent(c(), 'z')).toBe(0.75);
    expect(colorComponent(c(), 'w')).toBe(0.5);
    expect(colorComponent(c(), 'alpha')).toBe(0.5);
    expect(colorComponent(c(), 'a')).toBe(0.5);
  });

  it('非法分量与非颜色都报错', () => {
    expect(() => colorComponent(c(), 'q')).toThrow("color has no component 'q'");
    expect(() => colorComponent(5, 'r')).toThrow('component access requires a color');
  });

  it('colorWithComponent 钳制到 0..1，别名写对应通道，不改原颜色', () => {
    const src = c();
    expect(colorWithComponent(src, 'r', 2)).toEqual(color(1, 0.5, 0.75, 0.5));
    expect(colorWithComponent(src, 'g', -1)).toEqual(color(0.25, 0, 0.75, 0.5));
    expect(colorWithComponent(src, 'w', 2)).toEqual(color(0.25, 0.5, 0.75, 1));
    expect(colorWithComponent(src, 'alpha', -1)).toEqual(color(0.25, 0.5, 0.75, 0));
    expect(colorWithComponent(src, 'z', 0.5)).toEqual(color(0.25, 0.5, 0.5, 0.5));
    expect(src).toEqual(color(0.25, 0.5, 0.75, 0.5));
    expect(() => colorWithComponent(src, 'q', 0)).toThrow("color has no component 'q'");
    expect(() => colorWithComponent(5, 'r', 0)).toThrow('component assignment requires a color');
  });
});

describe('vec 互转', () => {
  it('colorFromVec：vec3 补 a=1，vec4 取 w，越界钳制', () => {
    expect(colorFromVec(vec3(2, -1, 0.5))).toEqual(color(1, 0, 0.5, 1));
    expect(colorFromVec(vec4(0.2, 0.3, 0.4, 2))).toEqual(color(0.2, 0.3, 0.4, 1));
  });

  it('colorFromVec 非法类型报错', () => {
    expect(() => colorFromVec(7)).toThrow(/color conversion requires a vec3 or vec4/);
    expect(() => colorFromVec(null)).toThrow(/color conversion requires a vec3 or vec4/);
    expect(() => colorFromVec(vec2(1, 1))).toThrow(/color conversion requires a vec3 or vec4/);
  });

  it('colorToVec4 原样搬运 rgba', () => {
    expect(colorToVec4(color(1, 2, 3, 4))).toEqual(vec4(1, 2, 3, 4));
    expect(() => colorToVec4(5)).toThrow('colorToVec4 requires a color');
  });
});

describe('单通道写函数 red/green/blue/alpha', () => {
  it('写单通道并钳制，其余通道不动，原颜色不变', () => {
    const src = color(0.1, 0.2, 0.3, 0.4);
    expect(red(src, 2)).toEqual(color(1, 0.2, 0.3, 0.4));
    expect(green(src, -1)).toEqual(color(0.1, 0, 0.3, 0.4));
    expect(blue(src, 0.5)).toEqual(color(0.1, 0.2, 0.5, 0.4));
    expect(alpha(src, 0.75)).toEqual(color(0.1, 0.2, 0.3, 0.75));
    expect(src).toEqual(color(0.1, 0.2, 0.3, 0.4));
  });

  it('非 number 值报错', () => {
    const c = color(0, 0, 0, 1);
    expect(() => red(c, 'x')).toThrow('red requires a num');
    expect(() => green(c, null)).toThrow('green requires a num');
    expect(() => blue(c, undefined)).toThrow('blue requires a num');
    expect(() => alpha(c, [1])).toThrow('alpha requires a num');
    expect(() => red(5, 1)).toThrow('red requires a color');
  });
});

describe('rgb2hsv/hsv2rgb', () => {
  it('红绿蓝三原色的色相与饱和', () => {
    const rh = rgb2hsv(color(1, 0, 0, 1));
    expect(rh.x).toBe(0);
    expect(rh.y).toBe(1);
    expect(rh.z).toBe(1);
    const gh = rgb2hsv(color(0, 1, 0, 1));
    expect(gh.x).toBeCloseTo(1 / 3, 12);
    expect(gh.y).toBe(1);
    const bh = rgb2hsv(color(0, 0, 1, 1));
    expect(bh.x).toBeCloseTo(2 / 3, 12);
    expect(bh.z).toBe(1);
  });

  it('灰与黑：饱和度 0，黑明度 0', () => {
    const g = rgb2hsv(color(0.5, 0.5, 0.5, 1));
    expect(g.x).toBe(0);
    expect(g.y).toBe(0);
    expect(g.z).toBe(0.5);
    const k = rgb2hsv(color(0, 0, 0, 1));
    expect(k.y).toBe(0);
    expect(k.z).toBe(0);
  });

  it('hsv2rgb 接受 vec3 与三标量两种形式', () => {
    expect(hsv2rgb(vec3(0, 1, 1))).toEqual(color(1, 0, 0, 1));
    expect(hsv2rgb(0, 1, 1)).toEqual(color(1, 0, 0, 1));
    expect(hsv2rgb(1 / 3, 1, 1).g).toBeCloseTo(1, 12);
  });

  it('hsv2rgb 色相折回、sv 钳制', () => {
    expect(hsv2rgb(1.25, 1, 1)).toEqual(hsv2rgb(0.25, 1, 1));
    expect(hsv2rgb(0, 2, -1)).toEqual(color(0, 0, 0, 1));
  });

  it('hsv2rgb 参数错误', () => {
    expect(() => hsv2rgb(0.5)).toThrow('hsv2rgb requires 3 scalars or a vec3');
    expect(() => hsv2rgb('x', 1, 1)).toThrow('hsv2rgb requires 3 scalars or a vec3');
    expect(() => hsv2rgb(0, 'x', 1)).toThrow('hsv2rgb requires 3 scalars or a vec3');
  });

  it('往返：红绿蓝灰黑与随机样本误差 < 1e-9', () => {
    const samples = [
      [1, 0, 0], [0, 1, 0], [0, 0, 1],
      [0.25, 0.25, 0.25], [0.8, 0.8, 0.8], [0, 0, 0], [1, 1, 1],
    ];
    // 简单 LCG：样本确定、可复现
    let s = 987654321;
    const rnd = () => {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      return s / 0x7fffffff;
    };
    for (let i = 0; i < 40; i++) samples.push([rnd(), rnd(), rnd()]);
    for (const [r, g, b] of samples) {
      const back = hsv2rgb(rgb2hsv(color(r, g, b, 1)));
      expect(back.r).toBeCloseTo(r, 9);
      expect(back.g).toBeCloseTo(g, 9);
      expect(back.b).toBeCloseTo(b, 9);
      expect(back.a).toBe(1);
    }
  });
});

describe('hue/saturation/value 设定函数', () => {
  it('hue 改色相、保持 sv、角度折回', () => {
    const redc = color(1, 0, 0, 1);
    expect(hue(redc, 1 / 3)).toEqual(color(0, 1, 0, 1));
    // 折回后色相带浮点尾差，结果按分量逼近
    const wrapPos = hue(redc, 4 / 3);
    expect(wrapPos.r).toBeCloseTo(0, 9);
    expect(wrapPos.g).toBeCloseTo(1, 9);
    expect(wrapPos.b).toBeCloseTo(0, 9);
    const wrapNeg = hue(redc, -2 / 3);
    expect(wrapNeg.r).toBeCloseTo(0, 9);
    expect(wrapNeg.g).toBeCloseTo(1, 9);
    expect(wrapNeg.b).toBeCloseTo(0, 9);
    expect(() => hue(redc, 'x')).toThrow('hue requires a num');
    expect(() => hue(5, 0.5)).toThrow('hue requires a color');
  });

  it('saturation 设饱和度并钳制', () => {
    const c = color(1, 0.5, 0.5, 1); // 饱和度 0.5
    expect(saturation(c, 1)).toEqual(color(1, 0, 0, 1));
    expect(saturation(c, 0)).toEqual(color(1, 1, 1, 1));
    expect(saturation(c, 2)).toEqual(color(1, 0, 0, 1));
    expect(() => saturation(c, 'x')).toThrow('saturation requires a num');
  });

  it('value 设明度并钳制', () => {
    const c = color(1, 0, 0, 1);
    expect(value(c, 0.5)).toEqual(color(0.5, 0, 0, 1));
    expect(value(c, -1)).toEqual(color(0, 0, 0, 1));
    expect(value(c, 2)).toEqual(color(1, 0, 0, 1));
    expect(() => value(c, null)).toThrow('value requires a num');
  });
});

describe('COLOR_METHODS 实例方法', () => {
  const c = () => color(0.25, 0.5, 0.75, 0.4);

  it('toRGB/toHSV 返回对象值', () => {
    const o = COLOR_METHODS.toRGB(c(), []);
    expect(o.t).toBe('obj');
    expect(o.fields.get('r')).toBe(0.25);
    expect(o.fields.get('g')).toBe(0.5);
    expect(o.fields.get('b')).toBe(0.75);
    expect(o.fields.get('a')).toBe(0.4);
    const hsv = rgb2hsv(c());
    const h = COLOR_METHODS.toHSV(c(), []);
    expect(h.t).toBe('obj');
    expect(h.fields.get('h')).toBeCloseTo(hsv.x, 12);
    expect(h.fields.get('s')).toBeCloseTo(hsv.y, 12);
    expect(h.fields.get('v')).toBeCloseTo(hsv.z, 12);
    expect(() => COLOR_METHODS.toRGB(c(), [1])).toThrow('toRGB takes no arguments');
    expect(() => COLOR_METHODS.toHSV(c(), [1])).toThrow('toHSV takes no arguments');
  });

  it('分量方法：无参读、带参写、参数个数错报错', () => {
    expect(COLOR_METHODS.red(c(), [])).toBe(0.25);
    expect(COLOR_METHODS.alpha(c(), [])).toBe(0.4);
    expect(COLOR_METHODS.red(c(), [2])).toEqual(color(1, 0.5, 0.75, 0.4));
    expect(COLOR_METHODS.green(c(), [-1])).toEqual(color(0.25, 0, 0.75, 0.4));
    expect(COLOR_METHODS.blue(c(), [0.5])).toEqual(color(0.25, 0.5, 0.5, 0.4));
    expect(COLOR_METHODS.alpha(c(), [0.2])).toEqual(color(0.25, 0.5, 0.75, 0.2));
    expect(() => COLOR_METHODS.red(c(), [1, 2])).toThrow('red expects 0 or 1 argument(s), got 2');
    expect(() => COLOR_METHODS.red(c(), ['x'])).toThrow('red requires a num');
    expect(() => COLOR_METHODS.green(5, [])).toThrow('green requires a color');
  });

  it('hue/saturation/value 方法读改写', () => {
    const redc = color(1, 0, 0, 1);
    expect(COLOR_METHODS.hue(redc, [])).toBe(0);
    expect(COLOR_METHODS.hue(redc, [1 / 3])).toEqual(color(0, 1, 0, 1));
    const wrap = COLOR_METHODS.hue(redc, [4 / 3]);
    expect(wrap.r).toBeCloseTo(0, 9);
    expect(wrap.g).toBeCloseTo(1, 9);
    expect(wrap.b).toBeCloseTo(0, 9);
    expect(COLOR_METHODS.saturation(redc, [])).toBe(1);
    expect(COLOR_METHODS.saturation(redc, [0])).toEqual(color(1, 1, 1, 1));
    expect(COLOR_METHODS.value(redc, [])).toBe(1);
    expect(COLOR_METHODS.value(redc, [0.5])).toEqual(color(0.5, 0, 0, 1));
    expect(() => COLOR_METHODS.hue(redc, [1, 2])).toThrow('hue expects 0 or 1 argument(s), got 2');
    expect(() => COLOR_METHODS.value(redc, ['x'])).toThrow('value requires a num');
  });

  it('shift_hue 平移色相并折回', () => {
    const redc = color(1, 0, 0, 1);
    expect(COLOR_METHODS.shift_hue(redc, [0.5])).toEqual(color(0, 1, 1, 1));
    expect(COLOR_METHODS.shift_hue(redc, [0.25])).toEqual(color(0.5, 1, 0, 1));
    expect(COLOR_METHODS.shift_hue(redc, [-0.25])).toEqual(color(0.5, 0, 1, 1));
    expect(() => COLOR_METHODS.shift_hue(redc, [])).toThrow('shift_hue expects 1 argument');
    expect(() => COLOR_METHODS.shift_hue(redc, ['x'])).toThrow('shift_hue requires a num');
    expect(() => COLOR_METHODS.shift_hue(redc, [0.5, 1])).toThrow('shift_hue expects 1 argument');
  });
});