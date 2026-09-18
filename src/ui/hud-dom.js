// 模态操作 HUD 的 DOM 层：视口抬头读数 + 枢轴旁数值徽标；吸附/角度/读数计算在 ../viewport/hud-math.js。
// 角度盘不在此（场景里的 3D 对象 ../viewport/angle-dial.js）；所有元素 pointer-events:none，绝不抢鼠标事件。

import { t, tf } from '../i18n/i18n.js';

let root = null;      // .modal-hud 容器（fixed，跟枢轴的 client 坐标）
let head = null;
let valueEl = null;
let mainEl = null;
let hintEl = null;
let shownKind = null; // 当前 HUD 类型（'move'|'rotate'|'scale'|null）

function el(tag, cls, parent) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (parent) parent.appendChild(e);
  return e;
}

/** 建 DOM。重复调用只补缺失的节点。 */
export function initModalHud() {
  if (root) return root;
  head = document.getElementById('modal-readout');
  if (head) {
    mainEl = el('span', 'mr-main', head);
    hintEl = el('span', 'mr-hints', head);
  }
  const host = document.getElementById('viewport');
  if (!host) return null;
  root = el('div', 'modal-hud', host);
  root.id = 'modal-hud';
  root.hidden = true;
  valueEl = el('div', 'mh-value', root);
  return root;
}

/**
 * 开始一次模态操作，显示 HUD。
 * @param {'move'|'rotate'|'scale'} kind
 */
export function showModalHud(kind) {
  initModalHud();
  if (!root) return;
  shownKind = kind;
  root.hidden = false;
  if (head) head.hidden = false;
  if (hintEl) hintEl.textContent = hintText();
}

function hintText() {
  return [t('hud.hintAxis'), t('hud.hintSnap'), t('hud.hintType'), t('hud.hintConfirm'), t('hud.hintCancel')].join(' · ');
}

/**
 * 刷新一次 HUD。
 * @param {{x:number,y:number}|null} screen 枢轴的**客户端坐标**（client 坐标系，与 fixed 定位一致）
 * @param {object} spec `hudSpec()` 的返回值
 */
export function updateModalHud(screen, spec) {
  if (!spec) return;
  initModalHud();
  if (!root) return;
  if (spec.kind !== shownKind) showModalHud(spec.kind);
  if (screen) {
    root.style.left = screen.x + 'px';
    root.style.top = screen.y + 'px';
  }
  if (mainEl) mainEl.textContent = tf(spec.textKey, ...(spec.textArgs || []));
  if (valueEl) {
    // 空值不显示单位（'' + null 会渲染出 "null"）
    valueEl.textContent = spec.valueText ? spec.valueText + t(spec.unitKey) : '';
    valueEl.classList.toggle('snapped', !!spec.snapped);
  }
  root.classList.toggle('snapped', !!spec.snapped);
  // 键盘直接输入数字时给「现在是键盘输入」信号
  root.classList.toggle('typing', !!spec.typing);
}

export function hideModalHud() {
  shownKind = null;
  if (root) { root.hidden = true; root.classList.remove('snapped', 'typing'); }
  if (head) head.hidden = true;
}

/** HUD 是否显示（测试用）。 */
export function modalHudVisible() { return !!(root && !root.hidden); }
export function modalHudKind() { return shownKind; }
export function modalHudText() {
  return ((mainEl && mainEl.textContent) || '') + ' ' + ((valueEl && valueEl.textContent) || '');
}
/** 纯测试用：丢掉 DOM 引用（下次调用会重建） */
export function _resetModalHud() {
  root = null; head = null; valueEl = null; mainEl = null; hintEl = null; shownKind = null;
}
