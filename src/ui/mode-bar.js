// 操作模式的选择器与状态提示（设计依据 docs/editor-v18-design.md §7.1）。
//
// 视口工具条下方一条 `模式 ▾` + 状态文字。编辑模式已从界面摘除
// （`core/modes.js` 的模式清单里没有它了），这里只负责把下拉项翻成 `modes.js` 的调用，
// 并订阅 `onModeChanged` 把当前模式画出来。规则一条都不放在这里——
// 能不能进某个模式由 `modes.js` 决定，这样「为什么切不过去」只有一个答案来源。
//
// 刻意不做的事：模式**不写进 `.pdraw`**，也不在这里碰物体数据。

import { t } from '../core/i18n.js';
import {
  MODES, getMode, setMode, isEditableMode, modeLabel,
  refusalText, onModeChanged,
} from '../core/modes.js';

let host = null;
let nameEl = null;
let statusEl = null;

/**
 * 当前模式的一行状态文字（视口下方提示用）。
 * 编辑模式摘掉后没有模式相关的状态可报；保留出口是因为状态行还有别的用途（拒绝提示）。
 */
export function modeStatusText() {
  return '';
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
    // 点不动时用一行提示说明原因。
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

// 拒绝时的提示：短暂显示在状态行上（不弹窗——切模式是很轻的动作，
// 弹窗会打断节奏）。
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
 * 切换模式并给出提示。UI（下拉项）都走这里。
 *
 * @returns {boolean} 是否真的切了
 */
export function requestMode(mode) {
  const r = setMode(mode);
  if (!r.ok) { flashHint(refusalText(r)); return false; }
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
    // 无障碍名 + 悬停提示
    btn.setAttribute('aria-label', t('mode.label'));
    btn.title = t('mode.switchTitle');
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
