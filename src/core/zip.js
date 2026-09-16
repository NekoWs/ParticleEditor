// store-only ZIP 读写（.pdpack 容器用），零依赖、确定性。
//
// 为什么自己写：Node/浏览器都没有内置 zip，引依赖又会让「效果包」这块核心分发能力
// 依赖第三方库的取舍。store（不压缩）的 zip 格式很简单：本地文件头 + 数据 + 中央目录 + EOCD，
// 全部按字节写，同一份输入两次产出**逐字节相同**（与 png.js 的 stored-deflate 同一套思路）。
// 代价是文件不压缩——效果包本来就小（脚本 + 签名 + 贴图 PNG），可接受。
//
// 只实现规范子集：STORE 方法、UTF-8 文件名、无注释/额外字段、单盘。解析时**严格**：
// 结构不对直接报错（分发物的读入必须严格，静默读一半会产出坏效果）。

import { crc32 } from './png.js';

const te = new TextEncoder();
const td = new TextDecoder();

/**
 * 打包。
 * @param {Record<string, Uint8Array|string>} entries 文件名 → 字节（字符串按 UTF-8）
 * @returns {Uint8Array}
 */
export function buildZip(entries) {
  const names = Object.keys(entries).sort();   // 键序确定 → 字节确定
  const datas = names.map(n => (typeof entries[n] === 'string' ? te.encode(entries[n]) : entries[n]));
  const parts = [];
  const central = [];
  let offset = 0;

  datas.forEach((data, i) => {
    const name = te.encode(names[i]);
    const crc = crc32(data);
    const head = new Uint8Array(30 + name.length);
    const dv = new DataView(head.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);           // version needed
    dv.setUint16(6, 0, true);            // flags
    dv.setUint16(8, 0, true);            // method = store
    dv.setUint16(10, 0, true);           // time
    dv.setUint16(12, 0, true);           // date
    dv.setUint32(14, crc, true);
    dv.setUint32(18, data.length, true); // comp size
    dv.setUint32(22, data.length, true); // uncomp size
    dv.setUint16(26, name.length, true);
    dv.setUint16(28, 0, true);           // extra len
    head.set(name, 30);
    parts.push(head, data);

    const cd = new Uint8Array(46 + name.length);
    const c = new DataView(cd.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);            // version made by
    c.setUint16(6, 20, true);            // version needed
    c.setUint16(8, 0, true);
    c.setUint16(10, 0, true);
    c.setUint16(12, 0, true);
    c.setUint16(14, 0, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true);
    c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true);
    c.setUint16(30, 0, true);            // extra
    c.setUint16(32, 0, true);            // comment
    c.setUint16(34, 0, true);            // disk
    c.setUint16(36, 0, true);            // int attrs
    c.setUint32(38, 0, true);            // ext attrs
    c.setUint32(42, offset, true);       // local header offset
    cd.set(name, 46);
    central.push(cd);
    offset += head.length + data.length;
  });

  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const e = new DataView(eocd.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(4, 0, true);
  e.setUint16(6, 0, true);
  e.setUint16(8, names.length, true);
  e.setUint16(10, names.length, true);
  e.setUint32(12, cdSize, true);
  e.setUint32(16, offset, true);
  e.setUint16(20, 0, true);

  const total = offset + cdSize + 22;
  const out = new Uint8Array(total);
  let p = 0;
  for (const part of parts) { out.set(part, p); p += part.length; }
  for (const c of central) { out.set(c, p); p += c.length; }
  out.set(eocd, p);
  return out;
}

/**
 * 解包：返回 Map<name, Uint8Array>。结构不对抛错（含原因）。
 * @param {Uint8Array} bytes
 */
export function parseZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 22) throw new Error('zip: 太短，没有 EOCD');
  // EOCD 在末尾 22 字节（无注释）
  if (view.getUint32(bytes.length - 22, true) !== 0x06054b50) throw new Error('zip: 找不到 EOCD');
  const count = view.getUint16(bytes.length - 12, true);   // entries（EOCD+10）
  const cdSize = view.getUint32(bytes.length - 10, true);  // cd size（EOCD+12）
  const cdOffset = view.getUint32(bytes.length - 6, true); // cd offset（EOCD+16）
  if (cdOffset + cdSize > bytes.length - 22) throw new Error('zip: 中央目录越界');

  const entries = new Map();
  let p = cdOffset;
  const cdEnd = cdOffset + cdSize;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cdEnd) throw new Error('zip: 中央目录被截断');
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error('zip: 中央目录签名不对');
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const crc = view.getUint32(p + 16, true);
    const size = view.getUint32(p + 24, true);
    const localOff = view.getUint32(p + 42, true);
    const name = td.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    // 本地文件头：30 + nameLen + extraLen，数据紧跟着
    if (localOff + 30 > bytes.length) throw new Error('zip: 本地文件头越界：' + name);
    const lNameLen = view.getUint16(localOff + 26, true);
    const lExtraLen = view.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    if (dataStart + size > bytes.length) throw new Error('zip: 数据越界：' + name);
    const data = bytes.slice(dataStart, dataStart + size);
    if (crc32(data) !== crc) throw new Error('zip: CRC 校验失败：' + name);
    entries.set(name, data);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}