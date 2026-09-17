// 表格行高缩放：时间轴左轨、lane 画布、属性面板/变量行共用一个行高值。
// Ctrl+滚轮在表格区上缩放（拦掉浏览器页面缩放），行高与字号一起变，设置存本地。

import { cssVar } from '../core/theme.js';

const KEY = 'pdraw-row-h';
export const ROW_H_MIN = 20;
export const ROW_H_MAX = 48;
const ROW_H_DEFAULT = 28;
const COARSE_DEFAULT = 32;

const listeners = new Set();
let current = read();
let bound = false;

function coarse() {
  try { return matchMedia('(pointer: coarse)').matches; } catch (e) { return false; }
}

function clamp(v) { return Math.max(ROW_H_MIN, Math.min(ROW_H_MAX, v)); }

function read() {
  let px = NaN;
  try { px = parseFloat(localStorage.getItem(KEY)); } catch (e) { /* 无 localStorage 时用默认 */ }
  if (!Number.isFinite(px)) px = coarse() ? COARSE_DEFAULT : ROW_H_DEFAULT;
  return clamp(Math.round(px));
}

/** 行高对应的字号：28px → 13px，每增 5px 字号增 1px（10..18）。 */
export function rowFontFor(h) {
  return Math.max(10, Math.min(18, Math.round(13 + (h - 28) * 0.2)));
}

function apply() {
  const root = document.documentElement;
  if (root && root.style && root.style.setProperty) {
    root.style.setProperty('--row-h', current + 'px');
    root.style.setProperty('--row-fs', rowFontFor(current) + 'px');
  }
}

/** 当前行高（px）。 */
export function getRowH() { return current; }

/** 当前表格字号（px）。 */
export function getRowFs() { return rowFontFor(current); }

/**
 * 设置行高。persist=false 用于拖动中的中间态。
 * 返回是否真的发生了变化。
 */
export function setRowH(px, persist = true) {
  const next = clamp(Math.round(px));
  if (next === current) return false;
  current = next;
  apply();
  if (persist) {
    try { localStorage.setItem(KEY, String(current)); } catch (e) { /* 忽略 */ }
  }
  listeners.forEach((fn) => { try { fn(current); } catch (e) { /* 单个订阅者出错不影响其它 */ } });
  return true;
}

/** 订阅行高变化，返回取消订阅函数。 */
export function onRowScaleChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** 指针是否位于表格区之上（时间轴左轨/lane/属性面板/函数对象面板/效果面板）。 */
const TABLE_SELECTOR = '#tl-tree, .tl-main, #pane-props, #prop-panel, #pane-fx, #pane-effects, .tl-tree-resize';

export function inTableArea(target) {
  if (!target || !target.closest) return false;
  return !!target.closest(TABLE_SELECTOR);
}

/** 绑定 Ctrl+滚轮；在 initUI 中调用一次。 */
export function initRowScale() {
  apply();
  if (bound || typeof window === 'undefined') return;
  bound = true;
  window.addEventListener('wheel', (ev) => {
    if (!ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    // 取色器/下拉等浮层内的滚轮不参与缩放
    if (ev.target && ev.target.closest && ev.target.closest('.csel-list, #shared-color-picker, .cm-editor')) return;
    if (!inTableArea(ev.target)) return;
    ev.preventDefault();
    const step = ev.deltaY > 0 ? -2 : 2;
    setRowH(current + step, true);
  }, { passive: false, capture: true });
}
