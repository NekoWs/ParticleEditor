// PNG 编码器单测：结构正确 + **像素能被独立解回来**（用 Node 的 zlib 解 IDAT，不让编码器自己说自己对）。
import { describe, it, expect } from 'vitest';
import zlib from 'node:zlib';
import { encodePNG, zlibStored, PNG_SIGNATURE } from '../../src/export/png.js';

// 固定测试贴图：带透明像素的 RGBA 数据（模拟程序贴图的 alpha 遮罩）
function testTexture(size) {
  const px = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      px[i] = (x * 7) & 0xff;
      px[i + 1] = (y * 13) & 0xff;
      px[i + 2] = ((x + y) * 5) & 0xff;
      px[i + 3] = (x + y) % 9 === 0 ? 0 : 255;
    }
  }
  return px;
}

// 最小 PNG 解析：取所有 chunk 的 (type, data)
function chunks(bytes) {
  const out = [];
  let p = 8;
  while (p + 8 <= bytes.length) {
    const len = (bytes[p] << 24 | bytes[p + 1] << 16 | bytes[p + 2] << 8 | bytes[p + 3]) >>> 0;
    const type = String.fromCharCode(bytes[p + 4], bytes[p + 5], bytes[p + 6], bytes[p + 7]);
    const data = bytes.subarray(p + 8, p + 8 + len);
    out.push({ type, data });
    p += 12 + len;
  }
  return out;
}

function decodeRGBA(bytes) {
  const cs = chunks(bytes);
  const ihdr = cs.find(c => c.type === 'IHDR').data;
  const w = (ihdr[0] << 24 | ihdr[1] << 16 | ihdr[2] << 8 | ihdr[3]) >>> 0;
  const h = (ihdr[4] << 24 | ihdr[5] << 16 | ihdr[6] << 8 | ihdr[7]) >>> 0;
  expect(ihdr[8]).toBe(8);   // bit depth
  expect(ihdr[9]).toBe(6);   // RGBA
  const idat = Buffer.concat(cs.filter(c => c.type === 'IDAT').map(c => Buffer.from(c.data)));
  const raw = zlib.inflateSync(idat);          // 用 Node 的 zlib 解，独立于被测编码器
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    expect(raw[y * (1 + w * 4)]).toBe(0);      // filter = None
    for (let i = 0; i < w * 4; i++) out[y * w * 4 + i] = raw[y * (1 + w * 4) + 1 + i];
  }
  return { w, h, rgba: out };
}

describe('PNG 编码：结构', () => {
  it('签名 + IHDR/IDAT/IEND 齐全，顺序正确', () => {
    const px = new Uint8ClampedArray(2 * 2 * 4).fill(255);
    const png = encodePNG(px, 2, 2);
    expect(Array.from(png.subarray(0, 8))).toEqual(Array.from(PNG_SIGNATURE));
    expect(chunks(png).map(c => c.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
  });

  it('IHDR 里的宽高与传入一致', () => {
    const png = encodePNG(new Uint8ClampedArray(3 * 5 * 4), 3, 5);
    const ihdr = chunks(png).find(c => c.type === 'IHDR').data;
    const dv = new DataView(ihdr.buffer, ihdr.byteOffset, ihdr.byteLength);
    expect(dv.getUint32(0)).toBe(3);
    expect(dv.getUint32(4)).toBe(5);
  });

  it('像素数与尺寸不符时直接抛错（不产出坏文件）', () => {
    expect(() => encodePNG(new Uint8ClampedArray(10), 2, 2)).toThrow(/像素数不对/);
  });
});

describe('PNG 编码：像素正确（用 Node zlib 独立解回）', () => {
  it('2×2 四色图像逐像素一致', () => {
    const px = new Uint8ClampedArray([
      255, 0, 0, 255, 0, 255, 0, 255,
      0, 0, 255, 128, 255, 255, 255, 0,
    ]);
    const { w, h, rgba } = decodeRGBA(encodePNG(px, 2, 2));
    expect([w, h]).toEqual([2, 2]);
    expect(Array.from(rgba)).toEqual(Array.from(px));
  });

  it('大图（超过单个 stored 块上限）也能正确编码再解回', () => {
    // 64×64 RGBA = 16384 字节原始数据；用 2×2 放大到 200×200 会超 65535，验证多块路径
    const w = 200, h = 200;
    const px = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < px.length; i++) px[i] = (i * 7) & 0xff;
    const { rgba } = decodeRGBA(encodePNG(px, w, h));
    expect(rgba.length).toBe(px.length);
    expect(Array.from(rgba.subarray(0, 64))).toEqual(Array.from(px.subarray(0, 64)));
    expect(Array.from(rgba.subarray(px.length - 64))).toEqual(Array.from(px.subarray(px.length - 64)));
  });

  it('程序贴图的 alpha 遮罩编码后逐像素一致（导出到游戏的就是这些像素）', () => {
    const size = 32;
    const data = testTexture(size);
    const { rgba } = decodeRGBA(encodePNG(data, size, size));
    expect(Array.from(rgba)).toEqual(Array.from(data));
  });

  it('输入是普通 Uint8Array 也接受（贴图管线两种类型都出现过）', () => {
    const px = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    const { rgba } = decodeRGBA(encodePNG(px, 2, 2));
    expect(Array.from(rgba)).toEqual(Array.from(px));
  });
});

describe('PNG 编码：同样的输入给同样的结果（同字节）', () => {
  it('两次编码逐字节相同（stored deflate，不依赖浏览器压缩器）', () => {
    const data = testTexture(24);
    const a = encodePNG(data, 24, 24);
    const b = encodePNG(data, 24, 24);
    expect(Array.from(a)).toEqual(Array.from(b));
  });

  it('zlibStored 的空输入也产出合法流头', () => {
    const s = zlibStored(new Uint8Array(0));
    expect(s[0]).toBe(0x78);
    expect(s.length).toBe(2 + 5 + 4);   // 头 + 一个空的 stored 块 + adler32
  });
});
