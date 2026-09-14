// 工作区系统 v3：
// - 左右竖向图标栏（各分上/下半区），图标点击展开/收起面板；
// - 侧边区域（左/右）与底部坞都由「面板组」构成：一个组内多个面板用 tab 切换，组与组之间拖分隔条调整比例；
// - 图标/标签页/面板头/浮动窗标题栏都可拖动：同栏重排、拖到标签条并入该组成为 tab、拖到区域空白处新建叠放组、
//   拖出视口浮动、拖到左右图标栏半区改归属；
// - 面板头有统一的 最大化/浮动/关闭 按钮，双击面板头最大化，底部坞顶边把手调高度；
// - 自定义工作区保存/管理/自动布局/重置保留，自动记住上一次布局。

import { t, applyI18nDom } from '../core/i18n.js';
import { modalPrompt, modalConfirm } from './ui.js';
import { GUIDE_ENABLED } from '../core/features.js';

const LS_ACTIVE = 'pdraw-workspace-active-v3';
const LS_ACTIVE_LEGACY = 'pdraw-workspace-active-v2';
const LS_CUSTOM = 'pdraw-workspace-custom-v2';
const LS_CUSTOM_LEGACY = 'pdraw-workspace-custom';

// 面板注册表：图标栏、停靠归属、工作区存档的合法性都以它为准。
// 引导停用时把 guide 摘掉，旧存档里的 guide 会被 normalize() 自动过滤，不会留下点不开的图标。
const PANELS = ['tree', 'props', 'fx', 'texEditor', 'uv', 'preset', 'timeline', 'guide']
  .filter((id) => id !== 'guide' || GUIDE_ENABLED);
const SECTIONS = ['left', 'right', 'bottom'];
const PANE_EL_ID = {
  tree: 'pane-tree', props: 'pane-props', fx: 'pane-fx', texEditor: 'pane-tex-editor',
  uv: 'pane-uv', preset: 'pane-preset', timeline: 'pane-timeline', guide: 'pane-guide',
};
const FLOAT_SIZES = {
  tree: { w: 300, h: 520 }, props: { w: 340, h: 480 }, fx: { w: 340, h: 480 },
  texEditor: { w: 560, h: 460 }, uv: { w: 380, h: 460 }, preset: { w: 360, h: 520 },
  timeline: { w: 780, h: 420 }, guide: { w: 620, h: 520 },
};

const ICONS = {
  tree: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3.25 4.25h3M3.25 9h3M3.25 13.75h3"/><rect x="10.75" y="2.75" width="4" height="3" rx="0.8"/><rect x="10.75" y="7.5" width="4" height="3" rx="0.8"/><rect x="10.75" y="12.25" width="4" height="3" rx="0.8"/></svg>',
  props: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2.75 5.5h12.5M2.75 12.5h12.5"/><circle cx="6.5" cy="5.5" r="1.75"/><circle cx="11.5" cy="12.5" r="1.75"/></svg>',
  fx: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 15c0-6 .5-9 2-9s2 3.5 3.5 3.5S11.5 6 13.5 6"/><path d="M11.25 3.25h4.5"/></svg>',
  texEditor: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><rect x="2.75" y="3.75" width="12.5" height="10.5" rx="1.25"/><circle cx="6.5" cy="7.5" r="1.1"/><path d="M3.25 12.25l3.5-3 3 2.5 2.25-2 3 3"/></svg>',
  uv: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><rect x="2.75" y="2.75" width="12.5" height="12.5" rx="1.25"/><path d="M2.75 9h12.5M9 2.75v12.5"/></svg>',
  preset: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 2.5l1.6 3.4 3.4 1.6-3.4 1.6L9 12.5 7.4 9.1 4 7.5l3.4-1.6z"/><path d="M13.75 11.75l.7 1.5 1.5.7-1.5.7-.7 1.5-.7-1.5-1.5-.7 1.5-.7z"/></svg>',
  timeline: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.75" y="3.75" width="12.5" height="10.5" rx="1.25"/><path d="M5.75 3.75v10.5M9.75 3.75v10.5"/><circle cx="7.75" cy="9" r="1.35" fill="currentColor" stroke="none"/></svg>',
  guide: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3.25c-2.9 0-5.25 2.1-5.25 4.7 0 1.5.8 2.85 2.05 3.7v2.1l2.1-1.05c.35.05.7.1 1.1.1 2.9 0 5.25-2.1 5.25-4.85S11.9 3.25 9 3.25z"/><path d="M7.4 7.95a1.6 1.6 0 1 1 2.1 1.5c-.4.15-.6.45-.6.85"/><circle cx="9" cy="12.1" r=".8" fill="currentColor" stroke="none"/></svg>',
};

const ACT_ICONS = {
  minimize: '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3.4 5.6L7 9.2l3.6-3.6"/><path d="M3.4 11.2h7.2"/></svg>',
  float: '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2.4" y="2.4" width="9.2" height="9.2" rx="1"/><path d="M2.4 5.4h9.2M5.4 2.4v9.2"/></svg>',
  dock: '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><rect x="2.4" y="2.4" width="9.2" height="9.2" rx="1"/><path d="M2.4 5.4h9.2"/></svg>',
  close: '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M3.6 3.6l6.8 6.8M10.4 3.6l-6.8 6.8"/></svg>',
};

const EMPTY_MAX = { left: -1, right: -1, bottom: -1 };

// 右栏图标默认顺序（左栏/底部已放 tree 与 timeline）
const RIGHT_STRIP = ['props', 'fx', 'texEditor', 'uv', 'preset', 'guide'].filter((id) => PANELS.includes(id));

function defaultState() {
  return {
    v: 3,
    strips: {
      left: { top: ['tree'], bottom: ['timeline'] },
      right: { top: RIGHT_STRIP.slice(), bottom: [] },
    },
    dock: {
      tree: 'left', props: 'right', fx: 'right', texEditor: 'right', uv: 'right',
      preset: 'right', timeline: 'bottom', guide: 'right',
    },
    open: {
      left: [{ tabs: ['tree'], active: 'tree' }],
      right: [{ tabs: ['props'], active: 'props' }],
      bottom: [{ tabs: ['timeline'], active: 'timeline' }],
    },
    maximized: Object.assign({}, EMPTY_MAX),
    bottomDir: 'horiz',
    sizes: { left: [100], right: [100], bottom: [100] },
    areaLeftW: null, areaRightW: null, bottomH: null,
    sidebarVisible: true, timelineVisible: true,
    floats: {},
  };
}

let _state = defaultState();
let initialized = false;
let suppressClick = false;
let insertionSlot = null;
let tabSlot = null;
const zones = {};

const el = (id) => document.getElementById(id);
const layoutEl = () => document.querySelector('.layout');

/* —— 工具 —— */

function rectOf(node) { const r = node.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; }
function inRect(x, y, r) { return x >= r.left && x <= r.left + r.width && y >= r.top && y <= r.top + r.height; }
function numOr(v, fallback) { return (typeof v === 'number' && isFinite(v)) ? v : fallback; }

function stripOf(id, st) {
  const s = st || _state;
  for (const strip of ['left', 'right']) for (const half of ['top', 'bottom']) {
    if (s.strips[strip][half].includes(id)) return strip;
  }
  return 'right';
}

// 图标位于下半区的面板只能在底部坞显示。
function isBottomHalfPanel(id, st) {
  const s = st || _state;
  return s.strips.left.bottom.includes(id) || s.strips.right.bottom.includes(id);
}

function defaultDockFor(id, st) {
  if (isBottomHalfPanel(id, st)) return 'bottom';
  return stripOf(id, st);
}

function normalizeSizes(arr, n) {
  const a = Array.isArray(arr) ? arr.map((x) => +x || 0) : [];
  while (a.length < n) a.push(0);
  const used = a.slice(0, n);
  const sum = used.reduce((x, y) => x + y, 0);
  if (sum > 0) return used.map((x) => Math.round((x / sum) * 100));
  return used.map(() => Math.round(100 / n));
}

/** 把一份组数据（v3 对象或 v2 的面板 id 字符串）归一成合法组；非法返回 null。 */
function normalizeGroup(raw, seen) {
  const ids = [];
  let active = null;
  if (typeof raw === 'string') {
    if (PANELS.includes(raw)) ids.push(raw);
  } else if (raw && typeof raw === 'object' && Array.isArray(raw.tabs)) {
    for (const id of raw.tabs) if (PANELS.includes(id) && !ids.includes(id)) ids.push(id);
    if (typeof raw.active === 'string' && ids.includes(raw.active)) active = raw.active;
  }
  const tabs = ids.filter((id) => !seen.has(id));
  if (!tabs.length) return null;
  tabs.forEach((id) => seen.add(id));
  return { tabs, active: active && tabs.includes(active) ? active : tabs[0] };
}

function normalize(s) {
  const out = defaultState();
  if (!s || typeof s !== 'object') return out;
  // 旧版(v3 之前)工作区状态没有图标栏结构，直接退回默认，避免旧字段被误读成错误分布。
  if (!s.strips || typeof s.strips !== 'object') return out;

  // 图标布局：每个面板恰好在四个半区之一出现一次。
  const seenIcon = new Set();
  for (const strip of ['left', 'right']) {
    for (const half of ['top', 'bottom']) {
      const arr = (s.strips[strip] && Array.isArray(s.strips[strip][half])) ? s.strips[strip][half] : [];
      out.strips[strip][half] = [];
      for (const id of arr) {
        if (PANELS.includes(id) && !seenIcon.has(id)) { out.strips[strip][half].push(id); seenIcon.add(id); }
      }
    }
  }
  for (const id of PANELS) if (!seenIcon.has(id)) out.strips.right.top.push(id);

  // 停靠归属
  for (const id of PANELS) {
    const d = s.dock && s.dock[id];
    out.dock[id] = (d === 'left' || d === 'right' || d === 'bottom' || d === 'float') ? d : defaultDockFor(id, out);
  }

  // 浮动窗口（单面板）
  out.floats = {};
  if (s.floats && typeof s.floats === 'object') {
    for (const id of PANELS) {
      if (s.floats[id]) {
        const f = s.floats[id];
        out.floats[id] = {
          x: Math.round(f.x || 60), y: Math.round(f.y || 80),
          w: Math.round(f.w || FLOAT_SIZE_W(id)), h: Math.round(f.h || FLOAT_SIZE_H(id)),
        };
        out.dock[id] = 'float';
      }
    }
  }

  // 下半区面板只能在底部坞显示：收回侧边与浮动停靠。
  for (const id of PANELS) {
    if (out.strips.left.bottom.includes(id) || out.strips.right.bottom.includes(id)) {
      out.dock[id] = 'bottom';
      delete out.floats[id];
    }
  }
  for (const id of PANELS) {
    if (out.dock[id] === 'float' && !out.floats[id]) out.dock[id] = defaultDockFor(id, out);
  }

  // 展开状态：每个面板至多出现在一个组里；组归属必须与 dock 一致。
  const seenTab = new Set();
  const sanitize = (section, raw) => {
    const list = Array.isArray(raw) ? raw : [];
    const groups = [];
    for (const item of list) {
      const g = normalizeGroup(item, seenTab);
      if (!g) continue;
      const tabs = g.tabs.filter((id) => out.dock[id] === section);
      if (!tabs.length) continue;
      tabs.forEach((id) => seenTab.add(id));
      groups.push({ tabs, active: tabs.includes(g.active) ? g.active : tabs[0] });
    }
    // 每个区域最多两组上下（左右）叠放。
    return groups.slice(-2);
  };
  out.open.left = sanitize('left', s.open && s.open.left);
  out.open.right = sanitize('right', s.open && s.open.right);
  out.open.bottom = sanitize('bottom', s.open && s.open.bottom);

  // 精灵面板原本在侧边/浮动展开、但归属必须是底部坞时，补进底部坞，避免「面板被打开却看不到」。
  for (const id of PANELS) {
    if (out.dock[id] !== 'bottom' || seenTab.has(id)) continue;
    if (out.open.bottom.length >= 2) break;
    out.open.bottom.push({ tabs: [id], active: id });
    seenTab.add(id);
  }

  out.bottomDir = 'horiz';
  out.sizes.left = normalizeSizes(s.sizes && s.sizes.left, out.open.left.length || 1);
  out.sizes.right = normalizeSizes(s.sizes && s.sizes.right, out.open.right.length || 1);
  out.sizes.bottom = normalizeSizes(s.sizes && s.sizes.bottom, out.open.bottom.length || 1);

  const max = s.maximized && typeof s.maximized === 'object' ? s.maximized : {};
  for (const sec of SECTIONS) {
    const i = Math.round(+max[sec]);
    out.maximized[sec] = (isFinite(i) && i >= 0 && i < out.open[sec].length) ? i : -1;
  }

  out.areaLeftW = numOr(s.areaLeftW, null);
  out.areaRightW = numOr(s.areaRightW, null);
  out.bottomH = numOr(s.bottomH, null);
  out.sidebarVisible = s.sidebarVisible !== false;
  out.timelineVisible = s.timelineVisible !== false;

  return out;
}

function FLOAT_SIZE_W(id) { return (FLOAT_SIZES[id] || { w: 340 }).w; }
function FLOAT_SIZE_H(id) { return (FLOAT_SIZES[id] || { h: 420 }).h; }

function currentState() {
  return {
    v: 3,
    strips: JSON.parse(JSON.stringify(_state.strips)),
    dock: Object.assign({}, _state.dock),
    open: JSON.parse(JSON.stringify(_state.open)),
    maximized: Object.assign({}, _state.maximized),
    bottomDir: _state.bottomDir,
    sizes: { left: _state.sizes.left.slice(), right: _state.sizes.right.slice(), bottom: _state.sizes.bottom.slice() },
    areaLeftW: _state.areaLeftW, areaRightW: _state.areaRightW, bottomH: _state.bottomH,
    sidebarVisible: _state.sidebarVisible, timelineVisible: _state.timelineVisible,
    floats: JSON.parse(JSON.stringify(_state.floats)),
  };
}

function persistActive() { try { localStorage.setItem(LS_ACTIVE, JSON.stringify(currentState())); } catch (e) { /* 忽略 */ } }
function readJson(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } }
function customMap() {
  const m = readJson(LS_CUSTOM);
  if (m && typeof m === 'object') return m;
  const legacy = readJson(LS_CUSTOM_LEGACY);
  return (legacy && typeof legacy === 'object') ? legacy : {};
}
function saveCustomMap(m) { try { localStorage.setItem(LS_CUSTOM, JSON.stringify(m)); } catch (e) { /* 忽略 */ } }

/* —— 组查询 —— */

function groupOf(section, id) {
  const arr = _state.open[section] || [];
  for (let i = 0; i < arr.length; i++) if (arr[i].tabs.includes(id)) return { group: arr[i], index: i };
  return null;
}

// 把面板从所有组里摘掉：只摘这一个成员，组空了才消失（组内其它 tab 必须留下）。
function removeFromGroups(id) {
  for (const sec of SECTIONS) {
    const arr = _state.open[sec];
    for (let i = arr.length - 1; i >= 0; i--) {
      const g = arr[i];
      const at = g.tabs.indexOf(id);
      if (at < 0) continue;
      g.tabs.splice(at, 1);
      if (!g.tabs.length) arr.splice(i, 1);
      else if (!g.tabs.includes(g.active)) g.active = g.tabs[Math.min(at, g.tabs.length - 1)];
    }
  }
  delete _state.floats[id];
}

function insertTab(section, index, id, tabIndex) {
  const g = _state.open[section][index];
  if (!g) { insertGroupAt(section, _state.open[section].length, id); return; }
  removeFromGroups(id);
  const at = Math.max(0, Math.min(tabIndex == null ? g.tabs.length : tabIndex, g.tabs.length));
  g.tabs.splice(at, 0, id);
  g.active = id;
  _state.dock[id] = section;
  delete _state.floats[id];
}

/* —— 渲染 —— */

function capturePanes() {
  const map = {};
  for (const id of PANELS) map[id] = el(PANE_EL_ID[id]);
  return map;
}

function isOpen(id) {
  if (_state.floats[id]) return true;
  const d = _state.dock[id];
  if (d === 'left' || d === 'right' || d === 'bottom') return !!groupOf(d, id);
  return false;
}

function sectionEl(section) { return section === 'bottom' ? el('dock-bottom') : el('area-' + section); }

function buildActionBtn(act, title, icon, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'ws-pane-btn';
  b.dataset.act = act;
  b.innerHTML = icon;
  b.dataset.i18nTitle = title;
  b.title = t(title);
  b.addEventListener('click', (ev) => { ev.stopPropagation(); onClick(); });
  return b;
}

/**
 * 构建一个面板组：标签条 + 当前激活面板的容器。
 * 组内只挂载激活的那个面板，其余面板留在 #panes 仓库里，切 tab 时再交换。
 */
function buildGroup(section, index, group, panes) {
  const wrap = document.createElement('div');
  wrap.className = 'ws-group';
  wrap.dataset.section = section;
  wrap.dataset.index = String(index);
  wrap.dataset.active = group.active;

  const bar = document.createElement('div');
  bar.className = 'ws-tabs ws-pane-head';
  bar.dataset.section = section;
  bar.dataset.index = String(index);
  for (const id of group.tabs) {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'ws-tab' + (id === group.active ? ' active' : '');
    tab.dataset.panel = id;
    tab.dataset.section = section;
    tab.dataset.index = String(index);
    const label = document.createElement('span');
    label.className = 'ws-tab-label';
    label.dataset.i18n = 'tab.' + id;
    label.textContent = t('tab.' + id);
    tab.appendChild(label);
    tab.addEventListener('click', () => {
      if (suppressClick) return;
      activateTab(section, index, id);
    });
    bar.appendChild(tab);
  }
  const activeId = group.active;
  const spacer = document.createElement('span');
  spacer.className = 'ws-pane-spacer';
  // 面板头按钮对「当前激活的 tab」生效：最小化 = 收回图标栏（面板本身不会被删除），浮动 = 变成独立窗口。
  bar.append(
    spacer,
    buildActionBtn('min', 'ws.minimize', ACT_ICONS.minimize, () => collapsePanel(activeId)),
    buildActionBtn('float', 'ws.float', ACT_ICONS.float, () => floatPanel(activeId)),
  );
  bar.addEventListener('dblclick', (ev) => {
    if (ev.target.closest('button')) return;
    toggleMaximize(section, index);
  });

  wrap.appendChild(bar);
  const pane = panes[activeId];
  if (pane) {
    pane.classList.add('active');
    wrap.appendChild(pane);
  }
  return wrap;
}

function buildSplit(section, dir, index) {
  const sp = document.createElement('div');
  sp.className = 'ws-split ' + (dir === 'h' ? 'ws-split-h' : 'ws-split-v');
  sp.dataset.dock = section;
  sp.dataset.index = index;
  return sp;
}

function renderStrips() {
  for (const strip of ['left', 'right']) {
    for (const half of ['top', 'bottom']) {
      const box = el('strip-' + strip + '-' + half);
      if (!box) continue;
      box.innerHTML = '';
      for (const id of _state.strips[strip][half]) {
        const btn = document.createElement('button');
        btn.className = 'ws-icon';
        btn.type = 'button';
        btn.dataset.panel = id;
        btn.innerHTML = ICONS[id] || '';
        btn.dataset.i18nTitle = 'tab.' + id;
        btn.title = t('tab.' + id);
        btn.classList.toggle('active', isOpen(id));
        btn.addEventListener('click', () => {
          if (suppressClick) return;
          togglePanel(id);
        });
        box.appendChild(btn);
      }
    }
  }
}

function renderDocks(panes) {
  const holder = el('panes');
  for (const id of PANELS) {
    const p = panes[id];
    if (!p) continue;
    p.classList.remove('active');
    if (p.parentElement !== holder) holder.appendChild(p);
  }
  renderSection('left', panes);
  renderSection('right', panes);
  renderSection('bottom', panes);
  syncFloats(panes);
}

function renderSection(section, panes) {
  const area = sectionEl(section);
  if (!area) return;
  const keepId = section === 'bottom' ? 'tl-module-resize' : null;
  [...area.children].forEach((c) => {
    if (keepId && c.id === keepId) return;
    if (c.classList.contains('resize-handle-l') || c.classList.contains('resize-handle-r')) return;
    c.remove();
  });

  // 渲染只读状态：真正的不变量收敛在 commit 里的 pruneOpen()，渲染期回写会把瞬时不一致固化。
  const groups = _state.open[section]
    .map((g) => ({ tabs: g.tabs.filter((id) => panes[id] && _state.dock[id] === section), active: g.active }))
    .filter((g) => g.tabs.length);
  if (!groups.length) return;

  const maxIdx = _state.maximized[section];
  const dir = section === 'bottom' ? 'v' : 'h';
  if (section === 'bottom') area.dataset.dir = 'horiz';

  groups.forEach((g, i) => {
    const wrap = buildGroup(section, i, g, panes);
    if (maxIdx >= 0 && i !== maxIdx) wrap.style.display = 'none';
    else if (maxIdx < 0) wrap.style.flex = '0 0 ' + (_state.sizes[section][i] != null ? _state.sizes[section][i] : 100) + '%';
    else wrap.style.flex = '1 1 auto';
    area.appendChild(wrap);
    if (maxIdx < 0 && i < groups.length - 1) area.appendChild(buildSplit(section, dir, i));
  });
}

function createFloat(id, pane) {
  const win = document.createElement('div');
  win.className = 'ws-float';
  win.dataset.pane = id;
  win.style.width = FLOAT_SIZE_W(id) + 'px';
  win.style.height = FLOAT_SIZE_H(id) + 'px';

  const bar = document.createElement('div');
  bar.className = 'ws-float-titlebar';
  const title = document.createElement('span');
  title.className = 'ws-float-title';
  title.dataset.i18n = 'tab.' + id;
  title.textContent = t('tab.' + id);

  const floatClose = document.createElement('button');
  floatClose.type = 'button';
  floatClose.className = 'ws-pane-btn';
  floatClose.innerHTML = ACT_ICONS.minimize;
  floatClose.dataset.i18nTitle = 'ws.minimize';
  floatClose.title = t('ws.minimize');
  floatClose.addEventListener('click', () => collapsePanel(id));

  const dockBtn = document.createElement('button');
  dockBtn.className = 'ws-float-dock';
  // 图标与文字分开：data-i18n 只能挂在文字 span 上，否则切语言会连图标一起清掉
  dockBtn.innerHTML = ACT_ICONS.dock + '<span data-i18n="ws.dockBack">' + t('ws.dockBack') + '</span>';
  dockBtn.addEventListener('click', () => dockFloatBack(id));

  bar.append(title, dockBtn, floatClose);

  const body = document.createElement('div');
  body.className = 'ws-float-body';
  body.appendChild(pane);
  win.append(bar, body);
  document.body.appendChild(win);
  pane.classList.add('active');
  return win;
}

function syncFloats(panes) {
  for (const id of PANELS) {
    const f = _state.floats[id];
    let win = document.querySelector('.ws-float[data-pane="' + id + '"]');
    if (f) {
      if (!win) win = createFloat(id, panes[id]);
      const body = win.querySelector('.ws-float-body');
      const pane = panes[id];
      if (body && pane && pane.parentElement !== body) body.appendChild(pane);
      if (pane) pane.classList.add('active');
      win.style.left = f.x + 'px';
      win.style.top = f.y + 'px';
      win.style.width = f.w + 'px';
      win.style.height = f.h + 'px';
    } else if (win) {
      win.remove();
    }
  }
}

// 组数量变化时把对应比例重置为均分；数量不变则保留分隔条拖出的比例。
function ensureSizes() {
  for (const key of SECTIONS) {
    const n = _state.open[key].length || 1;
    const arr = _state.sizes[key];
    if (!arr || arr.length !== n) {
      _state.sizes[key] = Array.from({ length: n }, () => Math.round(100 / n));
    }
  }
}

// 结构收敛：每个面板全局只属于一个组、active 必须是本组成员、归属与停靠位置不符的成员移除；
// 组空了才消失（组内其它 tab 保留）。返回是否真的改动了结构。
function pruneOpen() {
  const seen = new Set();
  let changed = false;
  for (const sec of SECTIONS) {
    const out = [];
    for (const g of _state.open[sec]) {
      const tabs = [];
      for (const id of g.tabs) {
        if (seen.has(id) || _state.dock[id] !== sec || _state.floats[id]) { changed = true; continue; }
        seen.add(id);
        tabs.push(id);
      }
      if (!tabs.length) { changed = true; continue; }
      const active = tabs.includes(g.active) ? g.active : tabs[0];
      if (active !== g.active || tabs.length !== g.tabs.length) changed = true;
      out.push({ tabs, active });
    }
    if (out.length !== _state.open[sec].length) changed = true;
    _state.open[sec] = out;
    if (_state.maximized[sec] >= out.length) _state.maximized[sec] = -1;
  }
  return changed;
}

function commit(persist = true) {
  pruneOpen();
  ensureSizes();
  const panes = capturePanes();
  renderStrips();
  renderDocks(panes);

  const l = layoutEl();
  const showL = _state.sidebarVisible && _state.open.left.length > 0;
  const showR = _state.sidebarVisible && _state.open.right.length > 0;
  const showB = _state.timelineVisible && _state.open.bottom.length > 0;
  l.classList.toggle('area-left-open', showL);
  l.classList.toggle('area-right-open', showR);
  l.style.setProperty('--area-left-w', showL ? (_state.areaLeftW || 300) + 'px' : '0px');
  l.style.setProperty('--area-right-w', showR ? (_state.areaRightW || 320) + 'px' : '0px');
  // 底部坞：无面板时整体隐藏（连同顶部高度调整把手），不残留可拖控件。
  document.body.style.setProperty('--tl-h', showB ? (_state.bottomH || 360) + 'px' : '0px');
  const db = el('dock-bottom');
  if (db) db.style.display = showB ? '' : 'none';

  applyI18nDom();
  if (persist) persistActive();
  // 布局变化后按新尺寸重排 3D 视口/标尺并重绘 lane 画布。
  window.dispatchEvent(new Event('resize'));
  import('./timeline-layers.js').then((m) => m.drawTimelineLayers()).catch(() => {});
}

/* —— 面板开关 —— */

function collapsePanel(id) {
  removeFromGroups(id);
  if (_state.dock[id] === 'float') _state.dock[id] = defaultDockFor(id);
  commit(true);
}

function togglePanel(id) {
  const d = _state.dock[id];
  if (d === 'float') { dockFloatBack(id); return; }
  if (d !== 'left' && d !== 'right' && d !== 'bottom') return;
  const hit = groupOf(d, id);
  // 已经是该区域唯一可见的面板：再点一次图标收起；否则整个区域切到它
  // （面板开着但藏在别的 tab 后面时，点图标是「切过去」而不是「收起来」）
  const soleVisible = !!hit && _state.open[d].length === 1 && hit.group.tabs.length === 1;
  if (soleVisible) {
    removeFromGroups(id);
    _state.maximized[d] = -1;
  } else {
    setSectionSingle(d, id);
  }
  refreshPanelHook(id);
  commit(true);
}

// 图标点击的默认行为：整个区域切到这一个面板。上下叠放只在拖拽落点时产生，
// 否则点图标会悄悄把区域变成上下分隔视图。
function setSectionSingle(section, id) {
  removeFromGroups(id);
  _state.dock[id] = section;
  _state.open[section] = [{ tabs: [id], active: id }];
  _state.maximized[section] = -1;
}

function floatPanel(id) {
  if (_state.dock[id] === 'float') return;
  removeFromGroups(id);
  _state.dock[id] = 'float';
  _state.floats[id] = { x: 80, y: 90, w: FLOAT_SIZE_W(id), h: FLOAT_SIZE_H(id) };
  refreshPanelHook(id);
  commit(true);
}

function toggleMaximize(section, index) {
  const cur = _state.maximized[section];
  _state.maximized[section] = (cur === index) ? -1 : index;
  commit(true);
}

/** 切换组内激活面板：只交换挂载的面板与标签态，不重建整棵树，避免拖动/绘制被打断。 */
function activateTab(section, index, id) {
  const arr = _state.open[section];
  const g = arr[index];
  if (!g || !g.tabs.includes(id)) return;
  if (g.active === id) return;
  const wrap = sectionEl(section) && sectionEl(section).querySelector('.ws-group[data-index="' + index + '"]');
  const panes = capturePanes();
  const prev = g.active;
  g.active = id;
  if (!wrap) { commit(true); return; }
  const oldPane = panes[prev];
  const newPane = panes[id];
  if (oldPane && oldPane.parentElement === wrap) el('panes').appendChild(oldPane);
  if (oldPane) oldPane.classList.remove('active');
  if (newPane) {
    newPane.classList.add('active');
    wrap.appendChild(newPane);
  }
  wrap.dataset.active = id;
  wrap.querySelectorAll('.ws-tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.panel === id));
  const closeTab = wrap.querySelector('.ws-tab-close');
  if (closeTab) closeTab.dataset.panel = id;
  applyI18nDom();
  refreshPanelHook(id);
  persistActive();
  // 重新挂载的面板里若有 canvas（时间轴/贴图），需要按新尺寸重算 DPR 与尺寸。
  window.dispatchEvent(new Event('resize'));
  import('./timeline-layers.js').then((m) => m.drawTimelineLayers()).catch(() => {});
}

function refreshPanelHook(id) {
  if (!isOpen(id)) return;
  if (id === 'texEditor') import('./texture-editor.js').then((m) => m.refreshTexturePanel()).catch(() => {});
  else if (id === 'uv') import('./texture-editor.js').then((m) => { m.refreshUVPanel(); m.renderTexCanvas(); }).catch(() => {});
  else if (id === 'preset') import('./preset-panel.js').then((m) => m.refreshPresetPanel()).catch(() => {});
  else if (id === 'timeline') import('./timeline-layers.js').then((m) => m.drawTimelineLayers()).catch(() => {});
  else if (id === 'tree') import('./object-tree.js').then((m) => m.refreshObjectTree()).catch(() => {});
  else if (id === 'guide') import('./guide.js').then((m) => m.refreshGuidePanel()).catch(() => {});
}

// 确保某面板在停靠区打开（已在其他槽位打开则不动）；供「选中文字对象自动切到属性页」等路径使用。
export function ensurePanelOpen(id) {
  if (isOpen(id)) {
    // 已经在某个组里：把它切成该组的当前 tab，保证真的看得见
    for (const sec of SECTIONS) {
      const hit = groupOf(sec, id);
      if (hit) hit.group.active = id;
    }
    refreshPanelHook(id);
    commit(true);
    return;
  }
  const d = _state.dock[id];
  if (d === 'float') { dockFloatBack(id); return; }
  if (d === 'left' || d === 'right' || d === 'bottom') setSectionSingle(d, id);
  refreshPanelHook(id);
  commit(true);
}

function dockFloatBack(id) {
  delete _state.floats[id];
  _state.dock[id] = defaultDockFor(id);
  insertGroupAt(_state.dock[id], _state.open[_state.dock[id]].length, id);
  refreshPanelHook(id);
  commit(true);
}

/* —— 吸附区 —— */

function buildZones() {
  const keys = ['sl-top', 'sl-bottom', 'sr-top', 'sr-bottom', 'area-left', 'area-right', 'bottom', 'float'];
  for (const key of keys) {
    const z = document.createElement('div');
    z.className = 'ws-drop-zone';
    z.dataset.wsZone = key;
    z.style.cssText = 'position:fixed;z-index:500;pointer-events:none;';
    document.body.appendChild(z);
    zones[key] = z;
  }
}
function placeZone(key, r) {
  const z = zones[key];
  if (!z) return;
  z.style.left = r.left + 'px'; z.style.top = r.top + 'px';
  z.style.width = r.width + 'px'; z.style.height = r.height + 'px';
}
function showZones(keys) { Object.keys(zones).forEach((k) => zones[k].classList.toggle('visible', keys.includes(k))); }
function clearZones() { Object.keys(zones).forEach((k) => zones[k].classList.remove('visible', 'active', 'replace')); }

/** 命中某个组的标签条则返回该组坐标信息，用于「并入该组成为 tab」。 */
function hitTabBar(ev) {
  const bars = document.querySelectorAll('.ws-tabs[data-section]');
  for (const bar of bars) {
    if (!inRect(ev.clientX, ev.clientY, rectOf(bar))) continue;
    const wrap = bar.closest('.ws-group');
    const section = bar.dataset.section;
    const index = +bar.dataset.index;
    const tabs = [...bar.querySelectorAll('.ws-tab')];
    let tabIndex = tabs.length;
    for (let i = 0; i < tabs.length; i++) {
      const r = tabs[i].getBoundingClientRect();
      if (ev.clientX < r.left + r.width / 2) { tabIndex = i; break; }
    }
    return { kind: 'group', section, index, tabIndex, bar, wrap };
  }
  return null;
}

function resolveDrop(ev) {
  const x = ev.clientX, y = ev.clientY;
  const checks = [
    ['sl-top', el('strip-left-top'), { kind: 'strip', strip: 'left', half: 'top' }],
    ['sl-bottom', el('strip-left-bottom'), { kind: 'strip', strip: 'left', half: 'bottom' }],
    ['sr-top', el('strip-right-top'), { kind: 'strip', strip: 'right', half: 'top' }],
    ['sr-bottom', el('strip-right-bottom'), { kind: 'strip', strip: 'right', half: 'bottom' }],
    ['area-left', el('area-left'), { kind: 'side', side: 'left' }],
    ['area-right', el('area-right'), { kind: 'side', side: 'right' }],
    ['bottom', el('dock-bottom'), { kind: 'bottom' }],
    ['float', el('viewport'), { kind: 'float' }],
  ];
  for (const [key, node, data] of checks) {
    if (node && inRect(x, y, rectOf(node))) return Object.assign({ zoneKey: key }, data);
  }
  return null;
}

const ZONE_NODE = {
  'sl-top': 'strip-left-top', 'sl-bottom': 'strip-left-bottom',
  'sr-top': 'strip-right-top', 'sr-bottom': 'strip-right-bottom',
  'area-left': 'area-left', 'area-right': 'area-right',
  bottom: 'dock-bottom', float: 'viewport',
};

function hideInsertionSlot() {
  if (insertionSlot) { insertionSlot.remove(); insertionSlot = null; }
}

function hideTabSlot() {
  if (tabSlot) { tabSlot.remove(); tabSlot = null; }
}

function showInsertionSlot(id, strip, half, clientY) {
  hideInsertionSlot();
  const box = el('strip-' + strip + '-' + half);
  if (!box) return;
  const idx = insertionIndex(id, strip, half, clientY);
  const icons = [...box.querySelectorAll('.ws-icon')].filter((b) => b.dataset.panel !== id);
  const slot = document.createElement('div');
  slot.className = 'ws-insert-slot';
  box.insertBefore(slot, icons[idx] || null);
  insertionSlot = slot;
}

function showTabSlot(target, id) {
  hideTabSlot();
  const bar = target.bar;
  if (!bar) return;
  const tabs = [...bar.querySelectorAll('.ws-tab')].filter((tb) => tb.dataset.panel !== id);
  const slot = document.createElement('div');
  slot.className = 'ws-tab-insert';
  bar.insertBefore(slot, tabs[target.tabIndex] || bar.querySelector('.ws-pane-spacer'));
  tabSlot = slot;
}

function updateZones(id, ev) {
  clearZones();
  hideInsertionSlot();
  hideTabSlot();
  // 标签条优先级最高：落到标签之间表示并入该组成为 tab。
  const tabHit = hitTabBar(ev);
  if (tabHit) {
    showTabSlot(tabHit, id);
    if (tabHit.wrap) tabHit.wrap.classList.add('drop-target');
    return;
  }
  const target = resolveDrop(ev);
  if (!target) return;
  if (target.kind === 'strip') {
    showInsertionSlot(id, target.strip, target.half, ev.clientY);
    return;
  }
  const node = el(ZONE_NODE[target.zoneKey] || target.zoneKey);
  if (!node) return;
  let rect = rectOf(node);
  let replace = false;
  if (target.kind === 'side' || target.kind === 'bottom') {
    // 预览必须与落点结果一致：半区插入就框半个区域，已满两块就框住将被替换的那一块
    const info = sectionDropInfo(target.kind === 'side' ? target.side : 'bottom', ev);
    if (info) { rect = info.rect; replace = info.replace; }
  }
  placeZone(target.zoneKey, rect);
  showZones([target.zoneKey]);
  zones[target.zoneKey].classList.toggle('replace', replace);
  zones[target.zoneKey].classList.add('active');
}

/** 区域落点信息：新面板组会插到第几块之前（index），以及是插入还是替换已有的一块。 */
function sectionDropInfo(section, ev) {
  const area = sectionEl(section);
  if (!area) return null;
  const wraps = [...area.querySelectorAll(':scope > .ws-group')].filter((w) => w.style.display !== 'none');
  const n = wraps.length;
  const areaRect = rectOf(area);
  const vertical = section !== 'bottom'; // 侧栏上下排、底部坞左右排
  let index = n;
  for (let i = 0; i < n; i++) {
    const r = wraps[i].getBoundingClientRect();
    if (vertical ? ev.clientY < r.top + r.height / 2 : ev.clientX < r.left + r.width / 2) { index = i; break; }
  }
  let rect;
  if (n === 0) {
    rect = areaRect;
  } else if (n >= 2) {
    // 已满两块：替换指针所在的那一块，预览直接框住它
    let hit = wraps.findIndex((w) => inRect(ev.clientX, ev.clientY, rectOf(w)));
    if (hit < 0) hit = Math.min(index, n - 1);
    index = hit;
    rect = rectOf(wraps[hit]);
  } else if (vertical) {
    const mid = areaRect.top + areaRect.height / 2;
    rect = ev.clientY < mid
      ? { left: areaRect.left, top: areaRect.top, width: areaRect.width, height: areaRect.height / 2 }
      : { left: areaRect.left, top: mid, width: areaRect.width, height: areaRect.height / 2 };
  } else {
    const mid = areaRect.left + areaRect.width / 2;
    rect = ev.clientX < mid
      ? { left: areaRect.left, top: areaRect.top, width: areaRect.width / 2, height: areaRect.height }
      : { left: mid, top: areaRect.top, width: areaRect.width / 2, height: areaRect.height };
  }
  return { index, replace: n >= 2, count: n, rect };
}

// 在区域第 index 块之前插入一个新组；区域最多两块，超出时替换最后一块（不静默改别人的顺序）。
function insertGroupAt(section, index, id) {
  removeFromGroups(id);
  delete _state.floats[id];
  _state.dock[id] = section;
  const arr = _state.open[section];
  if (arr.length >= 2) {
    const at = Math.max(0, Math.min(index, arr.length - 1));
    arr[at] = { tabs: [id], active: id };
    return;
  }
  arr.splice(Math.max(0, Math.min(index, arr.length)), 0, { tabs: [id], active: id });
  _state.maximized[section] = -1;
}

// 按落点把面板落到侧栏/底部坞：半区插入或替换，与 sectionDropInfo 的预览一一对应。
function dropGroupInto(section, ev, id) {
  const info = sectionDropInfo(section, ev);
  const index = info ? info.index : _state.open[section].length;
  insertGroupAt(section, index, id);
}

function insertionIndex(id, strip, half, clientY) {
  const box = el('strip-' + strip + '-' + half);
  const icons = [...box.querySelectorAll('.ws-icon')].filter((b) => b.dataset.panel !== id);
  let idx = icons.length;
  for (let i = 0; i < icons.length; i++) {
    const r = icons[i].getBoundingClientRect();
    if (clientY < r.top + r.height / 2) { idx = i; break; }
  }
  return idx;
}

function movePanelIcon(id, strip, half, idx) {
  for (const st of ['left', 'right']) for (const hf of ['top', 'bottom']) {
    const arr = _state.strips[st][hf];
    const i = arr.indexOf(id);
    if (i >= 0) arr.splice(i, 1);
  }
  const target = _state.strips[strip][half];
  target.splice(Math.max(0, Math.min(idx, target.length)), 0, id);
}

function applyDrop(id, target, ev, tabHit) {
  const bottomOnly = isBottomHalfPanel(id);

  if (tabHit || (target && target.kind === 'group')) {
    const hit = tabHit || target;
    if (bottomOnly) {
      // 下半区面板只能进底部坞：落到侧栏标签条时按底部坞处理。
      _state.dock[id] = 'bottom';
      insertTab('bottom', _state.open.bottom.length - 1, id, null);
      movePanelIcon(id, ev.clientX < window.innerWidth / 2 ? 'left' : 'right', 'bottom', _state.strips.left.bottom.length);
    } else {
      _state.dock[id] = hit.section;
      movePanelIcon(id, hit.section === 'bottom'
        ? (ev.clientX < window.innerWidth / 2 ? 'left' : 'right')
        : hit.section, hit.section === 'bottom' ? 'bottom' : 'top', 999);
      insertTab(hit.section, hit.index, id, hit.tabIndex);
    }
    refreshPanelHook(id);
    commit(true);
    return;
  }

  if (target.kind === 'strip') {
    movePanelIcon(id, target.strip, target.half, insertionIndex(id, target.strip, target.half, ev.clientY));
    // 图标换到另一个半区后归属必须跟着走，否则重载时会被 normalize 按半区改回底部坞。
    const section = target.half === 'bottom' ? 'bottom' : target.strip;
    if (groupOf(section, id)) {
      _state.dock[id] = section;
      delete _state.floats[id];
    } else {
      insertGroupAt(section, _state.open[section].length, id);
    }
    refreshPanelHook(id);
    commit(true);
    return;
  }

  if (target.kind === 'side') {
    if (bottomOnly) return;
    dropGroupInto(target.side, ev, id);
    movePanelIcon(id, target.side, 'top', _state.strips[target.side].top.length);
  } else if (target.kind === 'bottom') {
    dropGroupInto('bottom', ev, id);
    // 图标跟随：按落点在底部坞的左/右半，移到左栏或右栏的下半区。
    const bb = rectOf(el('dock-bottom'));
    const strip = (ev.clientX < bb.left + bb.width / 2) ? 'left' : 'right';
    movePanelIcon(id, strip, 'bottom', _state.strips[strip].bottom.length);
  } else if (target.kind === 'float') {
    if (bottomOnly) return;
    _state.dock[id] = 'float';
    removeFromGroups(id);
    const sz = FLOAT_SIZES[id] || { w: 340, h: 420 };
    _state.floats[id] = {
      x: Math.round(ev.clientX - sz.w / 2), y: Math.round(ev.clientY - 24),
      w: sz.w, h: sz.h,
    };
  }
  refreshPanelHook(id);
  commit(true);
}

/* —— 拖动（图标 / 标签页 / 面板头 / 浮动窗标题栏） —— */

function setupDrag() {
  document.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    let id = null;
    const icon = ev.target.closest('.ws-icon');
    if (icon) id = icon.dataset.panel;
    else {
      const tab = ev.target.closest('.ws-tab');
      if (tab) id = tab.dataset.panel;
      else {
        const head = ev.target.closest('.ws-pane-head');
        if (head) {
          const wrap = head.closest('.ws-group');
          id = wrap ? wrap.dataset.active : null;
        } else {
          const fb = ev.target.closest('.ws-float-titlebar');
          if (fb) {
            const win = fb.closest('.ws-float');
            if (win) id = win.dataset.pane;
          }
        }
      }
    }
    if (!id) return;

    const startX = ev.clientX, startY = ev.clientY;
    const wasFloat = _state.dock[id] === 'float';
    const win = wasFloat ? document.querySelector('.ws-float[data-pane="' + id + '"]') : null;
    const origL = win ? (parseInt(win.style.left, 10) || 60) : 0;
    const origT = win ? (parseInt(win.style.top, 10) || 80) : 0;
    let started = false;
    let hiddenIcon = null;
    let hiddenTab = null;

    const move = (ev2) => {
      if (!started && Math.hypot(ev2.clientX - startX, ev2.clientY - startY) < 6) return;
      if (!started) {
        started = true;
        document.body.classList.add('ws-dragging');
        // 预览期间隐藏被拖动的图标与标签，让候选位正确挤出其余项。
        hiddenIcon = document.querySelector('.ws-icon[data-panel="' + id + '"]');
        if (hiddenIcon) hiddenIcon.style.display = 'none';
        hiddenTab = document.querySelector('.ws-tab[data-panel="' + id + '"]');
        if (hiddenTab) hiddenTab.style.display = 'none';
      }
      if (wasFloat && win) {
        win.style.left = (origL + ev2.clientX - startX) + 'px';
        win.style.top = (origT + ev2.clientY - startY) + 'px';
      }
      updateZones(id, ev2);
    };
    const up = (ev2) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('ws-dragging');
      clearZones();
      hideInsertionSlot();
      hideTabSlot();
      document.querySelectorAll('.ws-group.drop-target').forEach((g) => g.classList.remove('drop-target'));
      if (hiddenIcon) { hiddenIcon.style.display = ''; hiddenIcon = null; }
      if (hiddenTab) { hiddenTab.style.display = ''; hiddenTab = null; }
      if (!started) return;
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
      const tabHit = hitTabBar(ev2);
      const target = resolveDrop(ev2);
      if (wasFloat && win) {
        if (tabHit || (target && target.kind !== 'float')) {
          delete _state.floats[id];
          applyDrop(id, target, ev2, tabHit);
        } else {
          _state.floats[id] = { x: parseInt(win.style.left, 10) || 60, y: parseInt(win.style.top, 10) || 80, w: win.offsetWidth, h: win.offsetHeight };
          commit(true);
        }
      } else if (tabHit || target) {
        applyDrop(id, target, ev2, tabHit);
      } else {
        commit(false);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
}

/* —— 分隔条拖拽 —— */

function setupSplitDrag() {
  document.addEventListener('pointerdown', (ev) => {
    const sp = ev.target.closest('.ws-split');
    if (!sp || ev.button !== 0) return;
    const dock = sp.dataset.dock;
    const index = +sp.dataset.index;
    const horizontal = sp.classList.contains('ws-split-h');
    const container = sp.parentElement;
    const wraps = [...container.querySelectorAll(':scope > .ws-group')];
    const a = wraps[index], b = wraps[index + 1];
    if (!a || !b) return;
    const sizes = _state.sizes[dock];
    const total = horizontal ? container.getBoundingClientRect().height : container.getBoundingClientRect().width;
    const start = horizontal ? ev.clientY : ev.clientX;
    const startA = sizes[index] != null ? sizes[index] : 50;
    const startB = sizes[index + 1] != null ? sizes[index + 1] : 50;

    const move = (ev2) => {
      const delta = ((horizontal ? ev2.clientY : ev2.clientX) - start) / total * 100;
      const na = Math.max(8, Math.min(startA + startB - 8, startA + delta));
      const nb = startA + startB - na;
      sizes[index] = Math.round(na);
      sizes[index + 1] = Math.round(nb);
      a.style.flexBasis = sizes[index] + '%';
      b.style.flexBasis = sizes[index + 1] + '%';
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      persistActive();
      window.dispatchEvent(new Event('resize'));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
}

/* —— 侧边区域宽度 / 底部坞高度 —— */

function setupResize() {
  const bind = (handleId, isLeft) => {
    const handle = el(handleId);
    if (!handle) return;
    let resizing = false, startX = 0, startW = 0;
    handle.addEventListener('pointerdown', (e) => {
      resizing = true; startX = e.clientX;
      startW = isLeft ? (_state.areaLeftW || 300) : (_state.areaRightW || 320);
      handle.setPointerCapture(e.pointerId);
      handle.classList.add('dragging');
      e.preventDefault();
    });
    handle.addEventListener('pointermove', (e) => {
      if (!resizing) return;
      const dx = e.clientX - startX;
      let w = isLeft ? startW + dx : startW - dx;
      w = Math.max(220, Math.min(720, w));
      if (isLeft) _state.areaLeftW = w; else _state.areaRightW = w;
      layoutEl().style.setProperty(isLeft ? '--area-left-w' : '--area-right-w', w + 'px');
      window.dispatchEvent(new Event('resize'));
    });
    const stop = () => {
      if (!resizing) return;
      resizing = false;
      handle.classList.remove('dragging');
      persistActive();
    };
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  };
  bind('resize-handle-l', true);
  bind('resize-handle-r', false);

  // 底部坞高度（顶边把手）
  const grip = el('tl-module-resize');
  if (grip) {
    let resizing = false, lastY = 0;
    grip.addEventListener('pointerdown', (e) => {
      resizing = true; lastY = e.clientY;
      grip.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    grip.addEventListener('pointermove', (e) => {
      if (!resizing) return;
      const dy = e.clientY - lastY;
      lastY = e.clientY;
      const cur = _state.bottomH || 360;
      const nh = Math.min(window.innerHeight * 0.78, Math.max(140, cur - dy));
      _state.bottomH = nh;
      document.body.style.setProperty('--tl-h', nh + 'px');
      window.dispatchEvent(new Event('resize'));
      import('./timeline-layers.js').then((m) => m.drawTimelineLayers()).catch(() => {});
    });
    const stop = () => {
      if (!resizing) return;
      resizing = false;
      persistActive();
    };
    grip.addEventListener('pointerup', stop);
    grip.addEventListener('pointercancel', stop);
  }
}

/* —— 菜单与自定义工作区 —— */

function injectMenu() {
  const menubar = document.querySelector('.menubar');
  if (!menubar) return;
  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.innerHTML = `
    <button class="menu-btn" data-menu="window" data-i18n="menu.window">窗口</button>
    <div class="dropdown" id="menu-window">
      <button class="dd-item" id="ws-auto"><span data-i18n="ws.autoLayout">自动布局</span></button>
      <button class="dd-item" id="ws-toggle-sidebar"><span data-i18n="ws.toggleSidebar">显示/隐藏侧栏</span></button>
      <button class="dd-item" id="ws-toggle-timeline"><span data-i18n="ws.toggleTimeline">显示/隐藏时间轴</span></button>
      <div class="dd-sep"></div>
      <div class="dd-text" data-i18n="ws.custom">自定义工作区</div>
      <div id="ws-custom-list"></div>
      <button class="dd-item" id="ws-save"><span data-i18n="ws.save">保存工作区…</span></button>
      <button class="dd-item" id="ws-manage"><span data-i18n="ws.manage">管理工作区…</span></button>
      <div class="dd-sep"></div>
      <button class="dd-item" id="ws-reset"><span data-i18n="ws.reset">重置工作区</span></button>
    </div>`;
  menubar.appendChild(menu);
}

function closeMenuWindow() {
  const dd = el('menu-window');
  if (dd) dd.closest('.menu').classList.remove('open');
}

function renderCustomList() {
  const box = el('ws-custom-list');
  if (!box) return;
  box.innerHTML = '';
  const m = customMap();
  const names = Object.keys(m);
  if (!names.length) {
    const p = document.createElement('div');
    p.className = 'dd-text';
    p.textContent = t('ws.noCustom');
    box.appendChild(p);
    return;
  }
  for (const name of names) {
    const b = document.createElement('button');
    b.className = 'dd-item ws-custom';
    b.dataset.wsName = name;
    const span = document.createElement('span');
    span.textContent = name;
    b.appendChild(span);
    box.appendChild(b);
  }
}

async function saveCustomFlow() {
  const name = await modalPrompt(t('ws.saveTitle'), t('ws.defaultName'), t('ws.saveMsg'));
  if (!name || !name.trim()) return;
  const n = name.trim();
  const m = customMap();
  if (m[n]) {
    const ok = await modalConfirm(t('ws.saveTitle'), t('ws.overwriteMsg'));
    if (!ok) return;
  }
  m[n] = currentState();
  saveCustomMap(m);
  renderCustomList();
}

function onManageDocPointerDown(ev) {
  if (!ev.target.closest('.ws-manage-pop')) closeManage();
}

function closeManage() {
  document.removeEventListener('pointerdown', onManageDocPointerDown);
  document.querySelectorAll('.ws-manage-pop').forEach((p) => p.remove());
}

function openManage() {
  closeManage();
  const pop = document.createElement('div');
  pop.className = 'ws-manage-pop';
  const head = document.createElement('div');
  head.className = 'ws-manage-title';
  const title = document.createElement('span');
  title.textContent = t('ws.manage');
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'ws-manage-close';
  closeBtn.innerHTML = ACT_ICONS.close;
  closeBtn.dataset.i18nTitle = 'common.close';
  closeBtn.title = t('common.close');
  closeBtn.addEventListener('click', closeManage);
  head.append(title, closeBtn);
  pop.appendChild(head);

  const list = document.createElement('div');
  list.className = 'ws-manage-list';
  const m = customMap();
  const names = Object.keys(m);
  if (!names.length) {
    const p = document.createElement('div');
    p.className = 'ws-manage-empty';
    p.textContent = t('ws.noCustom');
    list.appendChild(p);
  }
  for (const name of names) {
    const row = document.createElement('div');
    row.className = 'ws-manage-row';
    const nameBtn = document.createElement('button');
    nameBtn.className = 'ws-manage-name';
    nameBtn.textContent = name;
    nameBtn.addEventListener('click', () => { applyWorkspaceState(m[name], true); closeManage(); });
    const ren = document.createElement('button');
    ren.className = 'mini';
    ren.textContent = t('common.rename');
    ren.addEventListener('click', async () => {
      const nn = await modalPrompt(t('ws.renameTitle'), name, t('ws.renameMsg'));
      if (!nn || !nn.trim() || nn.trim() === name) return;
      const m2 = customMap();
      m2[nn.trim()] = m2[name];
      delete m2[name];
      saveCustomMap(m2);
      renderCustomList();
      openManage();
    });
    const del = document.createElement('button');
    del.className = 'mini';
    del.textContent = t('common.delete');
    del.addEventListener('click', async () => {
      const ok = await modalConfirm(t('ws.deleteTitle'), t('ws.deleteMsg'));
      if (!ok) return;
      const m2 = customMap();
      delete m2[name];
      saveCustomMap(m2);
      renderCustomList();
      openManage();
    });
    row.append(nameBtn, ren, del);
    list.appendChild(row);
  }
  pop.appendChild(list);
  document.body.appendChild(pop);
  document.addEventListener('pointerdown', onManageDocPointerDown);
}

function autoLayout() { applyWorkspaceState(defaultState(), true); }

function bindMenu() {
  const win = el('menu-window');
  if (!win) return;
  win.addEventListener('click', (ev) => {
    const custom = ev.target.closest('.ws-custom');
    if (custom) {
      const m = customMap();
      const name = custom.dataset.wsName;
      if (m[name]) { closeMenuWindow(); applyWorkspaceState(m[name], true); }
      return;
    }
    const btn = ev.target.closest('button');
    if (!btn) return;
    const id = btn.id;
    if (id === 'ws-auto') { closeMenuWindow(); autoLayout(); }
    else if (id === 'ws-toggle-sidebar') {
      _state.sidebarVisible = !_state.sidebarVisible;
      commit(true);
    } else if (id === 'ws-toggle-timeline') {
      _state.timelineVisible = !_state.timelineVisible;
      commit(true);
    } else if (id === 'ws-save') { closeMenuWindow(); void saveCustomFlow(); }
    else if (id === 'ws-manage') { closeMenuWindow(); openManage(); }
    else if (id === 'ws-reset') { closeMenuWindow(); autoLayout(); }
  });
}

/* —— 对外 —— */

export function applyWorkspaceState(state, persist = true) {
  _state = normalize(state);
  commit(persist);
}

export function initWorkspace() {
  if (initialized) return;
  initialized = true;

  injectMenu();
  buildZones();
  bindMenu();
  setupDrag();
  setupSplitDrag();
  setupResize();

  const saved = readJson(LS_ACTIVE) || readJson(LS_ACTIVE_LEGACY);
  applyWorkspaceState(saved && typeof saved === 'object' ? saved : defaultState(), false);
  renderCustomList();
  applyI18nDom();
}
