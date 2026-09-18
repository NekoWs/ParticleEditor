/* i18n 反方向检查：langs.js 里的每个键都必须真的被引用（删掉功能后残留的键，前面的检查发现不了）。
   拼出来的键（t('prop.' + name) 之类）无法用字面量匹配，按源码里出现的前缀放行。 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { LANGS } from '../../src/i18n/langs.js';

const DIR = path.resolve(process.cwd(), 'src');
const files = [];
for (const f of fs.readdirSync(DIR, { recursive: true })) {
  if (typeof f === 'string' && f.endsWith('.js') && !f.endsWith('langs.js')) {
    files.push(fs.readFileSync(path.join(DIR, f), 'utf8'));
  }
}
files.push(fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8'));

// 源码里以 '前缀' + 变量 形式拼出的键族；camelCase 前缀（如 textObj.align）也算。匹配：
//   'xxx.' + var、`xxx.${...}`、以及 looksLikePrefix 判定的 camelCase 前缀。
const dynamicPrefixes = new Set();
const looksLikePrefix = (p) => /\.$/.test(p) || (/^[a-z][A-Za-z0-9]*[A-Z]/.test(p) && !p.includes(':'));
for (const text of files) {
  for (const m of text.matchAll(/['"`]([A-Za-z][\w.:]*\.)['"`]\s*\+/g)) dynamicPrefixes.add(m[1]);
  for (const m of text.matchAll(/['"`]([A-Za-z][\w.]*)['"`]\s*\+/g)) if (looksLikePrefix(m[1])) dynamicPrefixes.add(m[1]);
  for (const m of text.matchAll(/`([A-Za-z][\w.]*\.)\$\{/g)) dynamicPrefixes.add(m[1]);
}

// 确实暂时用不上、但有意保留的键（新增请附一行原因）
const KEEP_UNUSED = new Set([
]);

describe('i18n 无残留键', () => {
  it('langs.js 的每个键都被源码或 HTML 引用', () => {
    const unused = [];
    for (const key of Object.keys(LANGS.zh)) {
      if (KEEP_UNUSED.has(key)) continue;
      if (files.some(text => text.includes(key))) continue;
      let dynamic = false;
      for (const p of dynamicPrefixes) { if (key.startsWith(p)) { dynamic = true; break; } }
      if (!dynamic) unused.push(key);
    }
    expect(unused, '未被引用的 i18n 键（删功能后忘记删文案？）: ' + unused.join(', ')).toEqual([]);
  });

});
