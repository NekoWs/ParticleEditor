// 模态操作的 HUD（绘制层）：视口上方的读数 + 绕枢轴的角度盘。
// 设计依据 docs/editor-v18-design.md §13.1.1。
//
// 分工：`core/modal-hud.js` 算（吸附、刻度、指针、弧、读数规格），这里只负责把结果
// 塞进 DOM。这样「拽得对不对」与「画得对不对」分开查。
//
// 三层呈现，照 Blender 的层级来：
//   1. 视口抬头一行句子（`#modal-readout`）：操作名 + 轴向 + 数值 + 可用按键提示；
//   2. 枢轴旁边的角度盘（仅旋转）：主/次刻度、度数字标、当前角度弧、指针；
//   3. 盘心下方的数值徽标：`45°` / `1.20×` / `4 格`——离光标最近的那个数字。
//
// 所有元素都是 `pointer-events: none`：HUD 绝不能抢走视口的鼠标事件，否则拖动会中断。

import { t, tf } from '../core/i18n.js';
import { DIAL_RADIUS } from '../core/modal-hud.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

let root = null;      // .modal-hud 容器（fixed 定位，跟着枢轴的 client 坐标）
let head = null;      // 抬头读数元素
let dialSvg = null;   // 角度盘 svg
let tickG = null;
let labelG = null;
let arcEl = null;
let needleEl = null;
let valueEl = null;   // 盘心数值徽标
let mainEl = null;    // 抬头主句
let hintEl = null;    // 抬头按键提示
let shownKind = null; // 当前 HUD 类型（'move'|'rotate'|'scale'|null）

function el(tag, cls, parent) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (parent) parent.appendChild(e);
  return e;
}

function svgEl(tag, parent) {
  const e = document.createElementNS(SVG_NS, tag);
  if (parent) parent.appendChild(e);
  return e;
}

/** 建 DOM。幂等——重复调用只补缺失的节点。 */
export function initModalHud(dialRadius = DIAL_RADIUS) {
  if (!root) {
    head = document.getElementById('modal-readout');
    if (head) {
      mainEl = el('span', 'mr-main', head);
      hintEl = el('span', 'mr-hints', head);
    }
    const host = document.getElementById('viewport');
    if (!host) return;
    root = el('div', 'modal-hud', host);
    root.id = 'modal-hud';
    root.hidden = true;
    // viewBox 以圆心为原点，于是 core 里算出来的刻度/指针坐标可以直接用
    const R = dialRadius;
    dialSvg = svgEl('svg', root);
    dialSvg.setAttribute('class', 'mh-dial');
    dialSvg.setAttribute('viewBox', `${-R - 4} ${-R - 4} ${(R + 4) * 2} ${(R + 4) * 2}`);
    dialSvg.setAttribute('width', (R + 4) * 2);
    dialSvg.setAttribute('height', (R + 4) * 2);
    tickG = svgEl('g', dialSvg);
    tickG.setAttribute('class', 'mh-ticks');
    arcEl = svgEl('path', dialSvg);
    arcEl.setAttribute('class', 'mh-arc');
    labelG = svgEl('g', dialSvg);
    labelG.setAttribute('class', 'mh-labels');
    needleEl = svgEl('line', dialSvg);
    needleEl.setAttribute('class', 'mh-needle');
    const hub = svgEl('circle', dialSvg);
    hub.setAttribute('class', 'mh-hub');
    hub.setAttribute('r', '2.5');
    valueEl = el('div', 'mh-value', root);
    // 有盘时徽标挂在盘下沿：偏移量由圆盘半径算，避免 CSS 里再写一份半径
    valueEl.style.top = (R + 4 + 14) + 'px';
  }
  return root;
}

/** 刻度与度数字标不随拖动变化：进入旋转模态时建一次就够 */
function buildDialStatic(spec) {
  if (!tickG || !spec.dial) return;
  tickG.textContent = '';
  labelG.textContent = '';
  for (const tk of spec.dial.ticks) {
    const line = svgEl('line', tickG);
    line.setAttribute('x1', tk.x1); line.setAttribute('y1', tk.y1);
    line.setAttribute('x2', tk.x2); line.setAttribute('y2', tk.y2);
    line.setAttribute('class', tk.major ? 'mh-tick major' : 'mh-tick minor');
  }
  for (const lb of spec.dial.labels) {
    const txt = svgEl('text', labelG);
    txt.setAttribute('x', lb.x); txt.setAttribute('y', lb.y);
    txt.setAttribute('text-anchor', 'middle');
    txt.setAttribute('dominant-baseline', 'central');
    txt.setAttribute('class', 'mh-label');
    txt.textContent = lb.text;
  }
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
  // 表盘/徽标按类型取舍：只有旋转画盘
  root.classList.toggle('has-dial', kind === 'rotate');
  if (head) head.hidden = false;
  if (needleEl) needleEl.setAttribute('visibility', kind === 'rotate' ? 'visible' : 'hidden');
  if (hintEl) hintEl.textContent = hintText();
}

function hintText() {
  return [t('hud.hintAxis'), t('hud.hintSnap'), t('hud.hintConfirm'), t('hud.hintCancel')].join(' · ');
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
  if (mainEl) {
    mainEl.textContent = tf(spec.textKey, ...(spec.textArgs || []));
  }
  if (valueEl) {
    valueEl.textContent = spec.valueText + t(spec.unitKey);
    valueEl.classList.toggle('snapped', !!spec.snapped);
  }
  if (spec.dial && (!tickG || tickG.childNodes.length === 0)) buildDialStatic(spec);
  if (spec.dial) {
    if (arcEl) arcEl.setAttribute('d', spec.dial.arc);
    if (needleEl) {
      needleEl.setAttribute('x1', spec.dial.needle.x1);
      needleEl.setAttribute('y1', spec.dial.needle.y1);
      needleEl.setAttribute('x2', spec.dial.needle.x2);
      needleEl.setAttribute('y2', spec.dial.needle.y2);
    }
  }
  root.classList.toggle('snapped', !!spec.snapped);
  // 直接输入数字时给个明显的「现在是键盘输入」信号（Blender 是读数旁一个光标）
  root.classList.toggle('typing', !!spec.typing);
}

/** 结束模态操作，收起 HUD。 */
export function hideModalHud() {
  shownKind = null;
  if (root) { root.hidden = true; root.classList.remove('snapped', 'has-dial'); }
  if (head) head.hidden = true;
  if (tickG) tickG.textContent = '';
  if (labelG) labelG.textContent = '';
}

/** 当前是否显示着 HUD（走查脚本与测试用） */
export function modalHudVisible() { return !!(root && !root.hidden); }
export function modalHudKind() { return shownKind; }
export function modalHudText() {
  return ((mainEl && mainEl.textContent) || '') + ' ' + ((valueEl && valueEl.textContent) || '');
}
/** 纯测试用：丢掉 DOM 引用（下次调用会重建） */
export function _resetModalHud() {
  root = null; head = null; dialSvg = null; tickG = null; labelG = null;
  arcEl = null; needleEl = null; valueEl = null; mainEl = null; hintEl = null; shownKind = null;
}
