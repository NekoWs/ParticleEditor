// 统一调色板：canvas 绘制与 Three.js 材质的唯一取色入口。真源是 css/themes/*.css 的 CSS 变量，这里只做「token 名 → CSS 变量名」对照并缓存（canvas 每帧取色，不能每帧读 getComputedStyle）。
// FALLBACK 只在没有计算样式的环境（Vitest 测试、首帧）生效，数值须与 themes/dark.css 一致，由 test/palette-tokens.test.js 校验。

import { cssVar } from './theme.js';

export const PALETTE_TOKENS = {
  bg: '--bg',
  panel: '--panel',
  panel2: '--panel-2',
  panel3: '--panel-3',
  panel4: '--panel-4',
  border: '--border',
  borderSoft: '--border-soft',
  borderStrong: '--border-strong',
  text: '--text',
  muted: '--muted',
  onAccent: '--text-on-accent',
  ink: '--ink',
  accent: '--accent',
  accentHover: '--accent-hover',
  accentActive: '--accent-active',
  accentSoft: '--accent-soft',
  accentSelected: '--accent-selected',
  hover: '--hover',
  selected: '--selected',
  orange: '--orange',
  danger: '--danger',
  dangerSoft: '--danger-soft',
  success: '--success',
  scrollbarThumb: '--scrollbar-thumb',
  stageClear: '--stage-clear',
  stageGrad1: '--stage-grad-1',
  stageGrad2: '--stage-grad-2',
  gridColor: '--grid-color',
  gridDot: '--grid-dot',
  axisX: '--axis-x',
  axisY: '--axis-y',
  axisZ: '--axis-z',
  camWidget: '--cam-widget',
  camWidgetActive: '--cam-widget-active',
  laneBg: '--lane-bg',
  laneLine: '--lane-line',
  playhead: '--playhead',
  kfX: '--kf-x',
  kfY: '--kf-y',
  kfZ: '--kf-z',
  kfR: '--kf-r',
  kfG: '--kf-g',
  kfB: '--kf-b',
  kfA: '--kf-a',
  kfDefault: '--kf-default',
  barGroup: '--bar-group',
  barFx: '--bar-fx',
  barParticle: '--bar-particle',
  barText: '--bar-text',
  barAudio: '--bar-audio',
  barCamera: '--bar-camera',
  barDefault: '--bar-default',
  texBg: '--tex-bg',
  texCell: '--tex-cell',
  checkerA: '--checker-a',
  checkerB: '--checker-b',
  codeBg: '--code-bg',
  terminalBg: '--terminal-bg',
  eeBg: '--ee-bg',
  eeGrid: '--ee-grid',
  eeGridMajor: '--ee-grid-major',
  tooltipBg: '--tooltip-bg',
  tooltipText: '--tooltip-text',
  blkPos: '--blk-pos',
  blkColor: '--blk-color',
  blkAppearance: '--blk-appearance',
  blkMath: '--blk-math',
  blkVec: '--blk-vec',
  blkMat: '--blk-mat',
  blkVar: '--blk-var',
  blkConst: '--blk-const',
  blkLogic: '--blk-logic',
  blkArray: '--blk-array',
  blkRaw: '--blk-raw',
  blkComment: '--blk-comment',
  blkCtl: '--blk-ctl',
  blkStart: '--blk-start',
  blkFrag: '--blk-frag',
  blkText: '--blk-text',
};

/** 与 css/themes/dark.css 对应的备用值（只在没有计算样式的环境使用）。 */
export const PALETTE_FALLBACK = {
  bg: '#1e1f22', panel: '#2b2d30', panel2: '#313438', panel3: '#393b40', panel4: '#43454a',
  border: '#393b40', borderSoft: '#303236', borderStrong: '#4b4d52',
  text: '#dfe1e5', muted: '#9da0a8', onAccent: '#ffffff', ink: '#1e1f22',
  accent: '#3574f0', accentHover: '#4a83f2', accentActive: '#2b64d9',
  accentSoft: 'rgba(53, 116, 240, 0.16)', accentSelected: 'rgba(53, 116, 240, 0.28)',
  hover: 'rgba(255, 255, 255, 0.06)', selected: 'rgba(53, 116, 240, 0.22)',
  orange: '#e0a03f', danger: '#db5c5c', dangerSoft: 'rgba(219, 92, 92, 0.16)', success: '#5fad65',
  scrollbarThumb: '#4a4d53',
  stageClear: '#1e1f22', stageGrad1: '#2a2c30', stageGrad2: '#1e1f22',
  gridColor: '#393b40', gridDot: 'rgba(255, 255, 255, 0.10)',
  axisX: '#e05c5c', axisY: '#5fad65', axisZ: '#4a83f2',
  camWidget: '#4fbfa0', camWidgetActive: '#e09a3f',
  laneBg: '#232427', laneLine: '#303236', playhead: '#e0a03f',
  kfX: '#e0a03f', kfY: '#5a9cf8', kfZ: '#57b98a', kfR: '#e0705f', kfG: '#57b98a',
  kfB: '#5a9cf8', kfA: '#c97fc0', kfDefault: '#9da0a8',
  barGroup: '#d0a650', barFx: '#9484e8', barParticle: '#6e9fd8', barText: '#d08fc4',
  barAudio: '#d08a4b', barCamera: '#5fbfa0', barDefault: '#5b8fd6',
  texBg: '#1e1f22', texCell: '#2b2d30', checkerA: '#3a3d42', checkerB: '#2e3136',
  codeBg: '#1e1f22', terminalBg: '#1e1f22',
  eeBg: '#232427', eeGrid: '#303236', eeGridMajor: '#3d4045',
  tooltipBg: '#393b40', tooltipText: '#dfe1e5',
  blkPos: '#328053', blkColor: '#9a5bc4', blkAppearance: '#a86a22', blkMath: '#3568bd',
  blkVec: '#7b5bd9', blkMat: '#26788d', blkVar: '#a8621f', blkConst: '#6b7280',
  blkLogic: '#96731a', blkArray: '#b04a6d', blkRaw: '#2b2d30', blkComment: '#6e7681',
  blkCtl: '#313438', blkStart: '#547a3a', blkFrag: '#7d6e40', blkText: '#ffffff',
};

const cache = new Map();
const listeners = new Set();

/** 把 #rgb / #rrggbb / #rrggbbaa / rgb() / rgba() 解析成 [r,g,b,a]，失败返回 null。 */
export function parseColor(str) {
  if (typeof str !== 'string') return null;
  const s = str.trim();
  if (!s) return null;
  if (s[0] === '#') {
    const h = s.slice(1);
    if (h.length === 3 || h.length === 4) {
      const r = parseInt(h[0] + h[0], 16), g = parseInt(h[1] + h[1], 16), b = parseInt(h[2] + h[2], 16);
      const a = h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1;
      return [r, g, b, a];
    }
    if (h.length === 6 || h.length === 8) {
      const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
      const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
      return [r, g, b, a];
    }
    return null;
  }
  const m = /^rgba?\(([^)]+)\)$/i.exec(s);
  if (!m) return null;
  const parts = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
}

function clamp255(n) { return Math.max(0, Math.min(255, Math.round(n))); }

/**
 * 颜色名 → 原始 CSS 值（可能是 hex 或 rgba()）。
 * @param {string} key 调色板名（PALETTE_TOKENS 的键）
 * @returns {string} 未知名字返回空串
 */
export function palette(key) {
  const token = PALETTE_TOKENS[key];
  if (!token) return '';
  if (cache.has(key)) return cache.get(key);
  const v = cssVar(token, PALETTE_FALLBACK[key] || '') || '';
  cache.set(key, v);
  return v;
}

/** 颜色名 → '#rrggbb'。 */
export function paletteHex(key) {
  const raw = palette(key);
  const c = parseColor(raw);
  if (!c) return raw;
  return '#' + [c[0], c[1], c[2]].map((n) => clamp255(n).toString(16).padStart(2, '0')).join('');
}

/** 颜色名 → Three.js 材质用的 0xrrggbb 数值。 */
export function paletteNum(key) {
  const c = parseColor(palette(key));
  if (!c) return 0xffffff;
  return (clamp255(c[0]) << 16) | (clamp255(c[1]) << 8) | clamp255(c[2]);
}

/** 颜色名 → [r,g,b]，取值为 0..255。 */
export function paletteRgb(key) {
  const c = parseColor(palette(key));
  return c ? [clamp255(c[0]), clamp255(c[1]), clamp255(c[2])] : [255, 255, 255];
}

/** 颜色名 → [r,g,b,a]，取值为 0..255 与 0..1。 */
export function paletteRgbaParts(key) {
  return parseColor(palette(key)) || [255, 255, 255, 1];
}

/** 颜色名叠加指定透明度 → 'rgba(r, g, b, a)'。 */
export function paletteRgba(key, alpha) {
  const [r, g, b] = paletteRgb(key);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** 主题切换后丢弃缓存并通知订阅者（canvas 需要按新色重绘）。 */
export function refreshPalette() {
  cache.clear();
  listeners.forEach((fn) => { try { fn(); } catch (e) { /* 单个订阅者出错不影响其它 */ } });
}

/** 订阅配色变化，返回取消订阅函数。 */
export function onPaletteChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('pdraw-theme-change', refreshPalette);
}
