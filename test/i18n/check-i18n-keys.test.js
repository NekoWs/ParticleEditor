/* i18n 完整性校验：
   1. zh/en 键集合一致，键名是短 ASCII、不含中文；
   2. 源码/HTML 里以字面量出现的键（t/tf/_et/_etf/data-i18n*）必须真的存在。
   键从源码里扫字面量（而不是靠某个模块的键表）：删掉模块不会连带误报，且能覆盖所有面板文案。 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { LANGS } from '../../src/i18n/langs.js';

const DIR = path.resolve(process.cwd(), 'src');
const texts = [];
for (const f of fs.readdirSync(DIR, { recursive: true })) {
  if (typeof f === 'string' && f.endsWith('.js') && !f.endsWith('langs.js')) {
    texts.push(fs.readFileSync(path.join(DIR, f), 'utf8'));
  }
}
texts.push(fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8'));

// 源码里用到的字面量键：t('a.b') / tf('a.b', ...) / _et('a.b') / data-i18n="a.b"；以 '.' 结尾的是动态拼接前缀，跳过。
const KEY_CALL = /\b(?:t|tf|_et|_etf)\(\s*'([A-Za-z][\w.]*)'/g;
const KEY_ATTR = /data-i18n(?:-title|-placeholder)?="([A-Za-z][\w.]*)"/g;

function usedKeys() {
  const out = new Set();
  for (const text of texts) {
    for (const m of text.matchAll(KEY_CALL)) if (!m[1].endsWith('.')) out.add(m[1]);
    for (const m of text.matchAll(KEY_ATTR)) if (!m[1].endsWith('.')) out.add(m[1]);
  }
  return out;
}

describe('i18n 键完整性', () => {
  it('zh/en 键集合一致且键名为短 ASCII', () => {
    const KEY_RE = /^[A-Za-z0-9_.]+$/;
    for (const [lang, table] of Object.entries(LANGS)) {
      for (const k of Object.keys(table)) {
        expect(KEY_RE.test(k), `[${lang}] 键名非短英文: ${k}`).toBe(true);
        expect(/[\u4e00-\u9fff\u3400-\u4dbf]/.test(k), `[${lang}] 键名含中文: ${k}`).toBe(false);
      }
    }
    const zk = new Set(Object.keys(LANGS.zh));
    const ek = new Set(Object.keys(LANGS.en));
    for (const k of zk) expect(ek.has(k), `en 缺失: ${k}`).toBe(true);
    for (const k of ek) expect(zk.has(k), `zh 缺失: ${k}`).toBe(true);
  });

  it('源码里用到的每个字面量键都存在（两种语言）', () => {
    const missing = [];
    for (const k of usedKeys()) {
      if (!(k in LANGS.zh) || !(k in LANGS.en)) missing.push(k);
    }
    expect(missing, '源码引用了不存在的 i18n 键: ' + missing.join(', ')).toEqual([]);
  });

  it('两种语言的每个键都有非空文本', () => {
    const empty = [];
    for (const lang of ['zh', 'en']) {
      for (const [k, v] of Object.entries(LANGS[lang])) {
        if (typeof v !== 'string' || v.length === 0) empty.push(`${lang}:${k}`);
      }
    }
    expect(empty, '空文案: ' + empty.join(', ')).toEqual([]);
  });
});
