/* 多语言切换：默认中文、英文回退、占位符替换、非法语言忽略、持久化与 <html lang>。 */
import { describe, it, expect, vi } from 'vitest';

// 模块加载时会读 localStorage：桩必须先于 import 生效（vi.hoisted 在任何 import 之前运行）。
const { lsCalls } = vi.hoisted(() => {
  const lsCalls = [];
  globalThis.localStorage = {
    getItem: () => null, // 无保存的语言 → 默认中文
    setItem: (k, v) => { lsCalls.push([k, v]); },
  };
  globalThis.document = { documentElement: {}, querySelectorAll: () => [] };
  return { lsCalls };
});

import { LANG, t, tf, setLanguage } from '../../src/i18n/i18n.js';
import { LANGS } from '../../src/i18n/langs.js';

describe('语言取值与回退', () => {
  it('默认中文：取中文文案', () => {
    setLanguage('zh');
    expect(LANG).toBe('zh');
    expect(t('tool.select')).toBe('框选');
  });

  it('setLanguage(en) 后取英文文案', () => {
    setLanguage('en');
    expect(LANG).toBe('en');
    expect(t('tool.select')).toBe('Box Select');
    setLanguage('zh');
  });

  it('英文缺键时回退中文', () => {
    setLanguage('en');
    const saved = LANGS.en['tool.select'];
    try {
      delete LANGS.en['tool.select'];
      expect(t('tool.select')).toBe('框选');
    } finally {
      LANGS.en['tool.select'] = saved;
    }
    setLanguage('zh');
  });

  it('中英都缺时回退键名本身', () => {
    setLanguage('zh');
    expect(t('no.such.key.here')).toBe('no.such.key.here');
    setLanguage('en');
    expect(t('no.such.key.here')).toBe('no.such.key.here');
    setLanguage('zh');
  });
});

describe('tf 占位符替换', () => {
  it('替换 {0} {1} 多个占位符并把参数转字符串', () => {
    setLanguage('zh');
    expect(tf('tree.editKf', 'pos.x', 42)).toBe('编辑关键帧 · pos.x 42');
  });

  it('多余参数忽略，缺参数保留占位符原样', () => {
    setLanguage('zh');
    expect(tf('guide.step', '1', '2', '3')).toBe('第 1 步');
    expect(tf('tree.editKf', 'X')).toBe('编辑关键帧 · X {1}');
  });

  it('同一占位符出现多次时全部替换（实测：replace 只换第一次）', () => {
    setLanguage('zh');
    expect(tf('err.script.requiresVecOrArray', 'position', 3, 'string'))
      .toBe('position 需要 vec3 或长度为 3 的数字数组，实际是 string');
  });
});

describe('setLanguage 边界', () => {
  it('非法值不切换语言', () => {
    setLanguage('zh');
    setLanguage('fr');
    expect(LANG).toBe('zh');
    setLanguage('EN');
    expect(LANG).toBe('zh');
    setLanguage(null);
    expect(LANG).toBe('zh');
  });

  it('写 localStorage 与 documentElement.lang', () => {
    lsCalls.length = 0;
    setLanguage('en');
    expect(lsCalls).toEqual([['pdraw-lang', 'en']]);
    expect(globalThis.document.documentElement.lang).toBe('en');

    lsCalls.length = 0;
    setLanguage('zh');
    expect(lsCalls).toEqual([['pdraw-lang', 'zh']]);
    expect(globalThis.document.documentElement.lang).toBe('zh-CN');
  });
});