/* 资产库签名：签了能验、改了能查出来、换机器也能验。签名最容易「看起来能用其实不能用」的三种坑：
 * 键顺序不同（换机验不过）、签名块被算进被签内容、篡改后仍验过。 */
import { describe, it, expect, beforeAll } from 'vitest';

import { generateKeyPair, isEd25519Supported } from '../../src/export/crypto.js';
import {
  canonicalLibraryString, signLibrary, verifyLibrary, hasLibrarySignature, signatureBadgeKey,
} from '../../src/export/library-sign.js';

let keys = null;
let supported = false;

beforeAll(async () => {
  supported = await isEd25519Supported();
  if (supported) keys = await generateKeyPair();
});

const mkLib = (over = {}) => ({
  v: 1,
  name: '霓虹爆裂',
  author: 'alice',
  items: [
    { id: 'fx1', kind: 'emitter', name: '爆裂', version: '1.0.0', data: { bursts: 3 } },
    { id: 'ms1', kind: 'mesh', name: '二十面体', version: '1.0.0', data: { q: [1, 2, 3] } },
  ],
  ...over,
});

describe('规范字符串', () => {
  it('键顺序不同 → 串相同', () => {
    const a = canonicalLibraryString(mkLib());
    const b = canonicalLibraryString({ items: mkLib().items, author: 'alice', name: '霓虹爆裂', v: 1 });
    expect(b).toBe(a);
  });

  it('嵌套对象的键顺序也不影响', () => {
    const a = canonicalLibraryString(mkLib({ items: [{ id: 'x', data: { a: 1, b: 2 } }] }));
    const b = canonicalLibraryString(mkLib({ items: [{ data: { b: 2, a: 1 }, id: 'x' }] }));
    expect(b).toBe(a);
  });

  it('数组顺序**保留**（资产的先后有意义）', () => {
    const a = canonicalLibraryString(mkLib({ items: [{ id: 'x' }, { id: 'y' }] }));
    const b = canonicalLibraryString(mkLib({ items: [{ id: 'y' }, { id: 'x' }] }));
    expect(b).not.toBe(a);
  });

  it('排除签名字段本身（否则改作者名会自相矛盾）', () => {
    const a = canonicalLibraryString(mkLib());
    const b = canonicalLibraryString(mkLib({ sig: { sig: 'zzz', publicKey: 'ppp', by: 'bob' } }));
    expect(b).toBe(a);
  });
});

describe('签名与校验', () => {
  it('签完能验过，并带上作者与时间', async () => {
    if (!supported) return;
    const lib = await signLibrary(mkLib(), keys, { by: 'alice', at: '2025-01-01T00:00:00.000Z' });
    expect(hasLibrarySignature(lib)).toBe(true);
    const res = await verifyLibrary(lib);
    expect(res.state).toBe('valid');
    expect(res.by).toBe('alice');
    expect(res.at).toBe('2025-01-01T00:00:00.000Z');
    expect(signatureBadgeKey(res)).toBe('lib.sigValid');
  });

  it('没签名的库是 none（不是 invalid——不能把没签当成坏的）', async () => {
    const res = await verifyLibrary(mkLib());
    expect(res.state).toBe('none');
    expect(signatureBadgeKey(res)).toBe('lib.sigNone');
  });

  it('改一个资产里的数字就验不过', async () => {
    if (!supported) return;
    const lib = await signLibrary(mkLib({ items: [{ id: 'fx1', data: { bursts: 3 } }] }), keys);
    const tampered = { ...lib, items: [{ id: 'fx1', data: { bursts: 99 } }] };
    const res = await verifyLibrary(tampered);
    expect(res.state).toBe('invalid');
    expect(res.reason).toBe('bad-signature');
    expect(signatureBadgeKey(res)).toBe('lib.sigInvalid');
  });

  it('改作者名也验不过（作者名在被签内容里）', async () => {
    if (!supported) return;
    const lib = await signLibrary(mkLib(), keys);
    const res = await verifyLibrary({ ...lib, author: 'mallory' });
    expect(res.state).toBe('invalid');
  });

  it('换一套密钥签的签名对不上（不是只看有没有签）', async () => {
    if (!supported) return;
    const other = await generateKeyPair();
    const lib = await signLibrary(mkLib(), keys);
    const forged = { ...lib, sig: { ...lib.sig, publicKey: other.public } };
    const res = await verifyLibrary(forged);
    expect(res.state).toBe('invalid');
  });

  it('签名块缺字段 → invalid，且不抛', async () => {
    if (!supported) return;
    expect((await verifyLibrary(mkLib({ sig: { sig: 'x' } }))).state).toBe('none');   // 认不出来算没签
    expect((await verifyLibrary(mkLib({ sig: { sig: 'x', publicKey: 'p' } }))).state).toBe('invalid');
    expect((await verifyLibrary(mkLib({ sig: { sig: 'x', publicKey: 'p', alg: 'RSA' } }))).reason).toBe('unknown-alg');
    expect((await verifyLibrary(mkLib({ sig: { sig: 'x', publicKey: 'p', canon: 2 } }))).reason).toBe('unknown-canon');
  });

  it('没有密钥时签名报错（而不是签出一个空签名）', async () => {
    await expect(signLibrary(mkLib(), null)).rejects.toThrow(/密钥/);
  });
});
