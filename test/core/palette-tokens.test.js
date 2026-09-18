// 调色板防漂移：palette.js 里颜色名 → CSS 变量映射与 fallback 值必须和 css/themes/*.css 一致，
// 否则 node 环境（无计算样式）下画面会与浏览器不一致。

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { PALETTE_TOKENS, PALETTE_FALLBACK } from '../../src/ui/palette.js';

function parseThemeVars(css) {
  const out = {};
  const re = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let m;
  while ((m = re.exec(css))) out[m[1]] = m[2].trim();
  return out;
}

const norm = (s) => String(s).replace(/\s+/g, '').toLowerCase();

const dark = parseThemeVars(fs.readFileSync(new URL('../../css/themes/dark.css', import.meta.url), 'utf8'));
const light = parseThemeVars(fs.readFileSync(new URL('../../css/themes/light.css', import.meta.url), 'utf8'));

describe('调色板与主题令牌', () => {
  it('每个颜色名在明暗两套主题里都有定义', () => {
    for (const [key, varName] of Object.entries(PALETTE_TOKENS)) {
      expect(dark[varName], `暗色缺 ${varName}（${key}）`).toBeTruthy();
      expect(light[varName], `亮色缺 ${varName}（${key}）`).toBeTruthy();
    }
  });

  it('每个颜色名都有 fallback', () => {
    for (const key of Object.keys(PALETTE_TOKENS)) {
      expect(PALETTE_FALLBACK[key], `缺 fallback: ${key}`).toBeTruthy();
    }
  });

  it('fallback 取值与暗色主题一致', () => {
    for (const [key, value] of Object.entries(PALETTE_FALLBACK)) {
      const varName = PALETTE_TOKENS[key];
      expect(varName, `fallback 里有未登记的键 ${key}`).toBeTruthy();
      expect(norm(dark[varName]), `${key} 的 fallback 与 ${varName} 漂移`).toBe(norm(value));
    }
  });
});
