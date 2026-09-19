/* store-only ZIP 读写：打包→解包往返、确定性、条目排序、错误路径。 */
import { describe, it, expect } from 'vitest';
import { buildZip, parseZip } from '../../src/export/zip.js';

// 固定种子的伪随机字节（不用 Math.random，保证确定性）
function randBytes(n, seed = 0x12345678) {
  const out = new Uint8Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = (s >>> 24) & 0xff;
  }
  return out;
}

describe('打包与解包', () => {
  it('空条目表只有 EOCD（22 字节），解出空表', () => {
    const z = buildZip({});
    expect(z).toHaveLength(22);
    expect(new DataView(z.buffer, z.byteOffset, z.byteLength).getUint32(0, true)).toBe(0x06054b50);
    expect(parseZip(z).size).toBe(0);
  });

  it('多条目（二进制 + UTF-8 中文名）打包→解包字节一致', () => {
    const data1 = randBytes(300, 1);
    const data2 = randBytes(500, 2);
    const z = buildZip({ '中文名.txt': data1, 'data.bin': data2 });
    const map = parseZip(z);
    expect(map.size).toBe(2);
    // 键按字典序：ASCII 排在中文前
    expect([...map.keys()]).toEqual(['data.bin', '中文名.txt']);
    expect([...map.get('data.bin')]).toEqual([...data2]);
    expect([...map.get('中文名.txt')]).toEqual([...data1]);
  });

  it('字符串值按 UTF-8 打包，能解回原字符串', () => {
    const z = buildZip({ 'note.txt': '你好，world' });
    expect(new TextDecoder().decode(parseZip(z).get('note.txt'))).toBe('你好，world');
  });

  it('同样内容两次打包字节完全相同（键排序固定）', () => {
    const entries = { b: randBytes(64), a: randBytes(32) };
    expect(Array.from(buildZip(entries))).toEqual(Array.from(buildZip(entries)));
  });

  it('条目按键字典序排列', () => {
    const z = buildZip({
      'c.dat': new Uint8Array([3]),
      'a.bin': new Uint8Array([1]),
      'b.txt': new Uint8Array([2]),
    });
    expect([...parseZip(z).keys()]).toEqual(['a.bin', 'b.txt', 'c.dat']);
  });
});

describe('错误路径', () => {
  it('太短（不足 22 字节，连 EOCD 都放不下）', () => {
    expect(() => parseZip(new Uint8Array(10))).toThrow(/太短/);
  });

  it('EOCD 签名被破坏', () => {
    const z = buildZip({ 'a.bin': randBytes(50) });
    const bad = z.slice();
    bad[bad.length - 22] = 0;
    expect(() => parseZip(bad)).toThrow(/找不到 EOCD/);
  });

  it('中央目录签名被破坏', () => {
    const z = buildZip({ 'a.bin': randBytes(50) });
    const bad = z.slice();
    const cdOffset = new DataView(bad.buffer, bad.byteOffset, bad.byteLength).getUint32(bad.length - 6, true);
    bad[cdOffset] = 0;
    expect(() => parseZip(bad)).toThrow(/中央目录签名不对/);
  });

  it('CRC 校验失败（改了数据字节）', () => {
    const z = buildZip({ 'a.bin': randBytes(50) });
    const bad = z.slice();
    bad[35] ^= 0xff;   // 30 字节本地文件头 + 5 字节文件名，数据从 35 开始
    expect(() => parseZip(bad)).toThrow(/CRC 校验失败/);
  });

  it('尾部被截断', () => {
    const z = buildZip({ 'a.bin': randBytes(50) });
    const cut = z.slice(0, z.length - 10);
    expect(() => parseZip(cut)).toThrow(/zip:/);
  });
});