/* Ed25519 密钥与签名（WebCrypto）：base64 互转、密钥对、签名/验签、能力检测。
   全部走 async 路径；Node ≥ 19 的 WebCrypto 支持 Ed25519。 */
import { describe, it, expect } from 'vitest';
import {
  bytesToBase64,
  base64ToBytes,
  generateKeyPair,
  signData,
  verifyData,
  isEd25519Supported,
} from '../../src/export/crypto.js';

// 固定种子的伪随机字节（不用 Math.random，保证确定性）
function randBytes(n, seed = 0x9e3779b9) {
  const out = new Uint8Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = (s >>> 24) & 0xff;
  }
  return out;
}

describe('base64 互转', () => {
  it('空字节往返', () => {
    expect(bytesToBase64(new Uint8Array(0))).toBe('');
    expect([...base64ToBytes('')]).toEqual([]);
  });

  it('单字节往返', () => {
    const b = new Uint8Array([255]);
    expect([...base64ToBytes(bytesToBase64(b))]).toEqual([255]);
  });

  it('超过 0x8000 的长随机字节往返（分块拼接路径）', () => {
    const bytes = randBytes(0x8000 + 123);
    const rt = base64ToBytes(bytesToBase64(bytes));
    expect([...rt]).toEqual([...bytes]);
  });
});

describe('密钥对与签名', () => {
  it('generateKeyPair 返回可 JSON 序列化的 { private, public }', async () => {
    const pair = await generateKeyPair();
    expect(typeof pair.private).toBe('string');
    expect(typeof pair.public).toBe('string');
    // 能安全 JSON 序列化/反序列化（两个字段都是标准 base64 字符串）
    expect(JSON.parse(JSON.stringify(pair))).toEqual(pair);
    // 公钥是 raw 32 字节
    expect(base64ToBytes(pair.public)).toHaveLength(32);
  });

  it('signData 返回 64 字节签名', async () => {
    const pair = await generateKeyPair();
    const sig = await signData(pair.private, randBytes(100));
    expect(sig).toBeInstanceOf(Uint8Array);
    expect(sig).toHaveLength(64);
  });

  it('verifyData：正确签名 true；篡改数据 / 换密钥 / 空签名 false', async () => {
    const a = await generateKeyPair();
    const b = await generateKeyPair();
    const data = randBytes(200);
    const sig = await signData(a.private, data);

    expect(await verifyData(a.public, data, sig)).toBe(true);

    const tampered = data.slice();
    tampered[100] ^= 0xff;   // 真正改一个字节（同种子生成的是同一份数据，不能拿来当篡改）
    expect(await verifyData(a.public, tampered, sig)).toBe(false);
    expect(await verifyData(b.public, data, sig)).toBe(false);
    expect(await verifyData(a.public, data, new Uint8Array(0))).toBe(false);
  });

  it('isEd25519Supported 为 true（Node 自带 WebCrypto）', async () => {
    expect(await isEd25519Supported()).toBe(true);
  });
});