// 模态操作的 HUD（绘制层）：视口上方的读数 + 枢轴旁的数值徽标。
// 设计依据 docs/editor-v18-design.md §13.1.1。
//
// 分工：`core/modal-hud.js` 算（吸附、角度归一化、读数规格），这里只负责把结果塞进 DOM。
// **角度盘不在这里**——它是场景里的 3D 对象（`scene/angle-dial.js`），因为它要立在
// 旋转轴所在的那个平面上；一个正对摄像机的屏幕浮层做不到这件事（绕任何轴都长一样）。
//
// 两层呈现：
//   1. 视口抬头一行句子（`#modal-readout`）：操作名 + 轴向 + 数值 + 可用按键提示；
//   2. 枢轴旁的数值徽标（`.mh-value`）：`45°` / `1.20×` / `4 格`——离光标最近的那个数字。
//
// 所有元素都是 `pointer-events: none`：HUD 绝不能抢走视口的鼠标事件，否则拖动会中断。

import { t, tf } from '../core/i18n.js';

let root = null;      // .modal-hud 容器（fixed 定位，跟着枢轴的 client 坐标）
let head = null;      // 抬头读数元素
let valueEl = null;   // 数值徽标
let mainEl = null;    // 抬头主句
let hintEl = null;    // 抬头按键提示
let shownKind = null; // 当前 HUD 类型（'move'|'rotate'|'scale'|null）

function el(tag, cls, parent) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (parent) parent.appendChild(e);
  return e;
}

/** 建 DOM。幂等——重复调用只补缺失的节点。 */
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
    // 值为空（引导句那种「还没有数值」的状态）时不显示单位——`'' + null` 会渲染出 "null"
    valueEl.textContent = spec.valueText ? spec.valueText + t(spec.unitKey) : '';
    valueEl.classList.toggle('snapped', !!spec.snapped);
  }
  root.classList.toggle('snapped', !!spec.snapped);
  // 直接输入数字时给个明显的「现在是键盘输入」信号（Blender 是读数旁一个光标）
  root.classList.toggle('typing', !!spec.typing);
}

/** 结束模态操作，收起 HUD。 */
export function hideModalHud() {
  shownKind = null;
  if (root) { root.hidden = true; root.classList.remove('snapped', 'typing'); }
  if (head) head.hidden = true;
}

/** 当前是否显示着 HUD（走查脚本与测试用） */
export function modalHudVisible() { return !!(root && !root.hidden); }
export function modalHudKind() { return shownKind; }
export function modalHudText() {
  return ((mainEl && mainEl.textContent) || '') + ' ' + ((valueEl && valueEl.textContent) || '');
}
/** 纯测试用：丢掉 DOM 引用（下次调用会重建） */
export function _resetModalHud() {
  root = null; head = null; valueEl = null; mainEl = null; hintEl = null; shownKind = null;
}
