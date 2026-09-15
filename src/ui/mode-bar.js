// 操作模式的选择器与状态提示（设计依据 docs/editor-v18-design.md §7.1）。
//
// Blender 里模式在视口标题栏最左边，`Tab` 是它的快捷键。这里照做：
// 视口工具条下方一条 `模式 ▾` + 状态文字，`Tab` 切物体/编辑。
//
// 这一层只做两件事：
//   1. 把用户动作（点下拉项 / 按 Tab）翻成 `modes.js` 的调用；
//   2. 订阅 `onModeChanged` 把当前模式画出来。
// 规则一条都不放在这里——能不能进某个模式由 `modes.js` 决定，
// 这样「为什么按 Tab 没反应」只有一个答案来源。
//
// 刻意不做的事：模式**不写进 `.pdraw`**，也不在这里碰物体数据。

import { t, tf } from '../core/i18n.js';
import {
  MODES, getMode, setMode, toggleEditMode, isEditableMode, modeTarget, modeLabel,
  refusalText, onModeChanged, selectedPointCount, selectedElementCount, getElementMode,
} from '../core/modes.js';
import { objectDisplayName } from '../core/objects.js';
import { state } from '../core/constants.js';
import { ensureEditableMesh } from '../core/edit-mesh-ops.js';

let host = null;
let nameEl = null;
let statusEl = null;

/** 当前模式的一行状态文字（视口下方提示用） */
export function modeStatusText() {
  const target = modeTarget();
  // 「待建图元」优先于模式提示：这时还没有物体，状态行是唯一告诉用户
  // 「下一步在视口里拖一下」的地方（否则点完菜单屏幕上什么都没发生）。
  if (!isEditableMode() && state.createPrimitive) {
    return tf('tool.createHint', t('obj.primitive.' + state.createPrimitive));
  }
  if (!isEditableMode()) return '';
  if (!target) return '';
  const base = tf('mode.editing', objectDisplayName(target));
  // 编辑模式下两种「选中」都要报：网格元素（顶点/边/面）与点云控制点。
  // 报错一个都会让用户以为选择没生效（它们是两套下标，见 modes.js 的注释）。
  const el = selectedElementCount();
  if (el > 0) return base + ' · ' + tf('mode.elements', el, t('mode.el.' + getElementMode()));
  const n = selectedPointCount();
  return n > 0 ? base + ' · ' + tf('mode.points', n) : base;
}

/** 重建下拉项（模式清单固定，但语言切换后要重取标签） */
function buildDropdown() {
  if (!host) return;
  const dd = host.querySelector('.dropdown');
  if (!dd) return;
  dd.innerHTML = '';
  const cur = getMode();
  for (const m of MODES) {
    const b = document.createElement('button');
    b.className = 'dd-item mode-item' + (m === cur ? ' active' : '');
    b.dataset.mode = m;
    const sp = document.createElement('span');
    sp.textContent = modeLabel(m);
    b.appendChild(sp);
    // 勾号只标当前项。不用 disabled 表示「进不去」——那会让人以为模式不存在；
    // 点不动时用一行提示说明原因（与 Tab 的行为一致）。
    const chk = document.createElement('span');
    chk.className = 'dd-check';
    chk.textContent = m === cur ? '✓' : '';
    b.appendChild(chk);
    dd.appendChild(b);
  }
}

/** 刷新标题栏按钮与状态提示 */
export function refreshModeBar() {
  if (!host) return;
  if (nameEl) nameEl.textContent = modeLabel();
  host.classList.toggle('edit-mode', isEditableMode());
  buildDropdown();
  if (statusEl) {
    const txt = modeStatusText();
    statusEl.textContent = txt;
    statusEl.hidden = !txt;
  }
}

// 拒绝时的提示：短暂显示在状态行上（不弹窗——按 Tab 是很轻的动作，
// 弹窗会打断节奏，Blender 也是只在标题栏给一行灰色提示）。
let hintTimer = 0;
function flashHint(text) {
  if (!statusEl) return;
  statusEl.textContent = text;
  statusEl.hidden = false;
  statusEl.classList.add('warn');
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => {
    statusEl.classList.remove('warn');
    refreshModeBar();
  }, 2200);
}

/**
 * 切换模式并给出提示。UI（Tab 键、下拉项）都走这里。
 *
 * 进入「编辑模式」时会**把这时的几何烘成可编辑网格**（`ensureEditableMesh`，一步可撤销）：
 * 编辑模式要有「顶点」可点，而参数化的图元没有持久顶点。烘的是当前真正画出来的几何，
 * 所以进编辑模式不会悄悄换掉用户看到的东西；没有几何产物的物体（点云/摄像机）明确拒绝。
 *
 * @returns {boolean} 是否真的切了
 */
export function requestMode(mode) {
  const r = setMode(mode);
  if (!r.ok) { flashHint(refusalText(r)); return false; }
  if (mode === 'edit') bakeForEditing();
  refreshModeBar();
  return true;
}

/** 进编辑模式前的烘盘。失败时只提示一行——不把用户留在「进得去但什么都不能点」的状态里。 */
function bakeForEditing() {
  const target = modeTarget();
  if (!target) return false;
  const r = ensureEditableMesh(target.id);
  if (!r.ok) {
    flashHint(t(r.reason === 'no-geometry' ? 'mode.noGeometryToEdit' : 'mode.bakeFailed'));
    return false;
  }
  return true;
}

/** `Tab`：物体模式 ↔ 编辑模式；无选中时什么都不做，只给一行提示 */
export function requestToggleEditMode() {
  const willEdit = getMode() !== 'edit';
  const r = toggleEditMode();
  if (!r.ok) { flashHint(refusalText(r)); return false; }
  if (willEdit) bakeForEditing();
  refreshModeBar();
  return true;
}

/**
 * 初始化模式条。调用一次即可（重复调用只重挂监听）。
 * @param {HTMLElement} statusHost 显示模式状态文字的元素（可为 null）
 */
export function initModeBar(statusHost = null) {
  host = document.getElementById('mode-menu');
  if (!host) return;
  nameEl = host.querySelector('#mode-name');
  statusEl = statusHost || document.getElementById('mode-status');
  const btn = host.querySelector('.menu-btn');
  if (btn) {
    // 无障碍名 + 悬停提示：光写「切换模式」看不出 Tab 也能切
    btn.setAttribute('aria-label', t('mode.label'));
    btn.title = t('mode.switchTitle') + ' · ' + t('mode.toggleHint');
  }
  const dd = host.querySelector('.dropdown');
  if (dd && !dd.dataset.modeBound) {
    dd.dataset.modeBound = '1';
    dd.addEventListener('click', (ev) => {
      const item = ev.target.closest('[data-mode]');
      if (!item) return;
      // 选中后收起下拉（桌面是悬停展开的，不收会一直挡着视口）
      host.classList.remove('open');
      requestMode(item.dataset.mode);
    });
  }
  onModeChanged(() => refreshModeBar());
  refreshModeBar();
}

/** 纯测试用：清掉缓存的 DOM 引用 */
export function _resetModeBar() {
  host = null; nameEl = null; statusEl = null;
  clearTimeout(hintTimer);
}
