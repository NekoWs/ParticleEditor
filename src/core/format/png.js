// 纯计算 PNG 编码（RGBA → PNG 字节），不依赖 canvas / DOM。
//
// 为什么需要它：容器（.pdrawc）把贴图 PNG **内嵌**进文件（播放端读 texData 注册 DynamicTexture），
// .pdraw 存盘的 texData 也走这一份。原来两条路都靠 canvas 的 toBlob，有两个问题：
//   1. 单测跑不了（Node 里没有 canvas）→ 贴图导出这条链只能用手写桩去"证明"，等于没证明；
//   2. 不同浏览器的 PNG 编码器输出字节不一样（压缩参数不同）→ 同样的工程导出两次字节可能不同，
//      「存读往返逐位一致」这类断言就失去意义。
// 所以这里自己写：**确定性的 stored-deflate**（不压缩，代价是文件略大，但字节完全可复现），
// 出的是标准 PNG，播放端与任何看图软件都能读。io.js 的 textureToBase64 与
// effect-export 的内嵌路径现在都走 encodePNG。
//
// 只支持 8 位 RGBA（编辑器贴图就是 Uint8ClampedArray(w*h*4)）。

export const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// —— CRC32（PNG 每个 chunk 都要）——
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// 导出给 zip.js（.pdpack 容器）复用同一张 CRC 表
export { crc32 };

// —— Adler32（zlib 流的校验）——
function adler32(bytes) {
  let a = 1, b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

// zlib 流：2 字节头 + stored deflate 块（每块最多 65535 字节）+ 4 字节 adler32。
// stored 块 = 1 字节 (BFINAL|BTYPE=00) + LEN(2, LE) + ~LEN(2, LE) + 原始字节。
export function zlibStored(raw) {
  const blocks = Math.max(1, Math.ceil(raw.length / 65535));
  const out = new Uint8Array(2 + raw.length + blocks * 5 + 4);
  let p = 0;
  out[p++] = 0x78; out[p++] = 0x01;            // CMF/FLG：deflate，无预设字典
  for (let i = 0; i < blocks; i++) {
    const off = i * 65535;
    const len = Math.min(65535, raw.length - off);
    const last = i === blocks - 1 ? 1 : 0;
    out[p++] = last;
    out[p++] = len & 0xff; out[p++] = (len >>> 8) & 0xff;
    const nlen = (~len) & 0xffff;
    out[p++] = nlen & 0xff; out[p++] = (nlen >>> 8) & 0xff;
    out.set(raw.subarray(off, off + len), p);
    p += len;
  }
  const ad = adler32(raw);
  out[p++] = (ad >>> 24) & 0xff; out[p++] = (ad >>> 16) & 0xff; out[p++] = (ad >>> 8) & 0xff; out[p++] = ad & 0xff;
  return out.subarray(0, p);
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/**
 * RGBA 像素 → PNG 字节。
 * @param {Uint8ClampedArray|Uint8Array} rgba 长度必须是 w*h*4
 * @param {number} width
 * @param {number} height
 * @returns {Uint8Array}
 */
export function encodePNG(rgba, width, height) {
  const w = Math.max(1, Math.round(Number(width) || 0));
  const h = Math.max(1, Math.round(Number(height) || 0));
  const px = rgba || new Uint8ClampedArray(w * h * 4);
  if (px.length !== w * h * 4) {
    throw new Error(`encodePNG: 像素数不对（期望 ${w * h * 4}，实际 ${px.length}）`);
  }
  // 每行前面加一个 filter 字节 0（None）
  const raw = new Uint8Array(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    const dst = y * (1 + w * 4);
    raw[dst] = 0;
    raw.set(px.subarray(y * w * 4, (y + 1) * w * 4), dst + 1);
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr[8] = 8;    // bit depth
  ihdr[9] = 6;    // color type: RGBA
  ihdr[10] = 0;   // compression
  ihdr[11] = 0;   // filter
  ihdr[12] = 0;   // interlace
  const parts = [
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlibStored(raw)),
    chunk('IEND', new Uint8Array(0)),
  ];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}
