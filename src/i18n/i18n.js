// 多语言加载器：文本以固定键存于 langs.js（window.LANGS = { zh, en }）。t(key) 取当前语言文本，
// tf() 替换 {0} {1} 占位符；缺键回退中文再回退键名。data-i18n* 标注静态文本，语言存 localStorage('pdraw-lang')。
import { LANGS } from './langs.js';
const I18N_LANGS = (typeof LANGS !== 'undefined') ? LANGS : { zh: {}, en: {} };

export let LANG = 'zh';
try {
  const s = localStorage.getItem('pdraw-lang');
  if (s === 'en' || s === 'zh') LANG = s;
} catch (e) { /* 无 localStorage（隐私模式等）时忽略 */ }

export function t(key) {
  const zh = I18N_LANGS.zh || {};
  if (LANG === 'en') {
    const en = I18N_LANGS.en || {};
    if (en[key] != null) return en[key];
  }
  if (zh[key] != null) return zh[key];
  return key;
}

// 带占位符的翻译：替换 {0} {1}（键在这里不加引号，免得被 i18n 键扫描当成真键）。
// split/join 全量替换：同一占位符出现多次要全部换掉，replace 只换第一次。
export function tf(key) {
  let s = t(key);
  for (let i = 1; i < arguments.length; i++) {
    s = s.split('{' + (i - 1) + '}').join(String(arguments[i]));
  }
  return s;
}

// 错误消息翻译（公式/拼图解析报错展示用）
export function _et(key) { return t(key); }
export function _etf(key, a) { return tf(key, a); }

export function applyI18nDom() {
  document.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll('[data-i18n-title]').forEach(el => { el.title = t(el.dataset.i18nTitle); });
  document.querySelectorAll('[data-i18n-placeholder]').forEach(el => { el.placeholder = t(el.dataset.i18nPlaceholder); });
}

// 语言切换：更新静态文本（动态面板由各自交互/渲染路径就地刷新）
export function setLanguage(lang) {
  if (lang !== 'zh' && lang !== 'en') return;
  LANG = lang;
  try { localStorage.setItem('pdraw-lang', lang); } catch (e) { }
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  applyI18nDom();
}
