// 工具列表：**一个按钮**，长按展开成一列，按住拖到目标工具上松手即选中（设计见 §7.2）。
//
// ## 为什么要收起来
//
// 工具条平铺时，「选择/移动/旋转/文字/摄像机/添加物体」这些用法完全不同的东西
// 占着同一行视觉重量，用户每次都要在一排图标里重新找。Blender 的做法是
// **一个按钮代表一组**：按钮显示当前工具，长按（或点击）展开整组，
// 展开后按住移动、松手落在哪个上就选哪个——整个过程不用第二次点击。
//
// ## 交互细节（都是「不按住就不会误触」的那一类）
//
// - **长按展开**（默认 220ms）：短按只是「确认当前工具」，不会弹出东西，
//   所以在视口上快速连点不会打断操作。
// - **展开后按住不放、移到目标上松手**：`pointerdown` 时的指针位置即锚点，
//   展开后指针可能已经在列表上，所以展开的瞬间就按当前位置高亮一项，
//   用户即使不移动也能通过松开选中它（Blender 也是这个「拖出去放手」的手感）。
// - **移出列表再松手 = 取消**：不改变当前工具（比「选中最近的一项」更不容易误操作）。
// - `Esc` / 右键取消；点列表外的任何地方也取消。
// - 触摸与鼠标共用一套 pointer 事件，不写两份。

import { t } from '../core/i18n.js';

// 工具注册表：id → { labelKey, icon, onPick? }
// 图标与 index.html 里原来那排按钮同源（同一个 SVG 串），所以删掉平铺按钮不会丢图标。
//
// ## 为什么是这五项（对齐 Blender 的视口工具，§13.1.3）
//
// `select`（框选）/`move`/`rotate`/`scale`/`transform` 是**同一层的五种视口工具**：
// 前四个各自只显示一件控制器，`transform` 是三件一起显示（Blender 里把 Move/Rotate/Scale
// 三个 gizmo 同时打开的形态）。左键点选在五个工具下都有效——Blender 也是这样，
// 工具体现的是「拖空白处/gizmo 时发生什么」，不是「能不能选中」。
//
// 「新建摄像机」「放置文字」**不是工具**：它们属于「添加物体」（Shift+A），
// 与 Blender 一致。所以这里不再有 camera/text 两项。
const TOOLS = [
  {
    id: 'select',
    labelKey: 'tool.select',
    icon: '<rect x="3.25" y="3.25" width="11.5" height="11.5" rx="1.5" stroke-dasharray="3 2"/>',
  },
  {
    id: 'move',
    labelKey: 'tool.move',
    icon: '<path d="M9 2.5v13M2.5 9h13"/><path d="M6.6 4.9L9 2.5l2.4 2.4M6.6 13.1L9 15.5l2.4-2.4M4.9 6.6L2.5 9l2.4 2.4M13.1 6.6L15.5 9l-2.4 2.4"/>',
  },
  {
    id: 'rotate',
    labelKey: 'tool.rotate',
    icon: '<path d="M14.5 9a5.5 5.5 0 1 1-1.7-3.9"/><path d="M13.6 1.6v3.6H10"/>',
  },
  {
    // 缩放：中心的方块 + 两对外扩箭头（与「拖动小方块沿轴缩放」同一形状）
    id: 'scale',
    labelKey: 'tool.scale',
    icon: '<rect x="6.4" y="6.4" width="5.2" height="5.2" rx="1"/><path d="M14.5 3.5v3M14.5 3.5h-3M14.5 3.5l-3.9 3.9M3.5 14.5v-3M3.5 14.5h3M3.5 14.5l3.9-3.9"/>',
  },
  {
    // 变换：十字箭头 + 中心方块（三件控制器合一的简写）
    id: 'transform',
    labelKey: 'tool.transform',
    icon: '<path d="M9 2.5v13M2.5 9h13"/><rect x="6.4" y="6.4" width="5.2" height="5.2" rx="1"/>',
  },
];

export const TOOL_IDS = TOOLS.map(x => x.id);
export function toolDef(id) { return TOOLS.find(x => x.id === id) || null; }

const HOLD_MS = 220;

let host = null;
let curBtn = null;
let listEl = null;
let holdTimer = 0;
let open = false;
let highlighting = false;   // 展开期间是否处于「按住选工具」状态
let onChange = null;        // 选中工具后的回调（由 interaction 注入）
let getCurrent = () => 'select';

function svg(inner) {
  return '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" ' +
    'stroke-linecap="round" stroke-linejoin="round">' + inner + '</svg>';
}

/** 用当前工具刷新按钮图标与提示 */
export function refreshToolButton() {
  if (!curBtn) return;
  const id = getCurrent();
  const def = toolDef(id);
  curBtn.innerHTML = svg(def ? def.icon : '');
  const name = t(def ? def.labelKey : id);
  curBtn.title = t('tool.switch') + ' · ' + name;
  curBtn.dataset.tool = id;
  curBtn.classList.toggle('active', id !== 'select');
}

function buildList() {
  if (!listEl) return;
  listEl.innerHTML = '';
  const cur = getCurrent();
  for (const def of TOOLS) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'tool-item' + (def.id === cur ? ' active' : '');
    item.dataset.tool = def.id;
    item.innerHTML = svg(def.icon);
    const lab = document.createElement('span');
    lab.textContent = t(def.labelKey);
    item.appendChild(lab);
    listEl.appendChild(item);
  }
}

/** 列表项的屏幕矩形（命中判定用） */
function itemRects() {
  if (!listEl) return [];
  return [...listEl.querySelectorAll('.tool-item')].map(el => {
    const r = el.getBoundingClientRect();
    return { el, id: el.dataset.tool, x0: r.left, y0: r.top, x1: r.right, y1: r.bottom };
  });
}

function itemAt(x, y) {
  for (const r of itemRects()) {
    if (x >= r.x0 - 6 && x <= r.x1 + 6 && y >= r.y0 - 4 && y <= r.y1 + 4) return r;
  }
  return null;
}

function highlight(id) {
  if (!listEl) return;
  for (const el of listEl.querySelectorAll('.tool-item')) {
    el.classList.toggle('hover', el.dataset.tool === id);
  }
}

export function isToolListOpen() { return open; }
export function toolListHighlight() {
  if (!listEl) return null;
  const el = listEl.querySelector('.tool-item.hover');
  return el ? el.dataset.tool : null;
}
export function toolListItems() { return listEl ? [...listEl.querySelectorAll('.tool-item')].map(e => e.dataset.tool) : []; }

/** 展开列表（锚点 = 当前指针位置，用来在展开瞬间就高亮一项） */
export function openToolList(x, y) {
  if (open) return;
  open = true;
  highlighting = true;
  buildList();
  // **fixed 定位**：工具条自己有 `overflow-y: hidden`（它要能横向滚动），
  // 绝对定位的子元素会被裁掉——列表在 DOM 里、`hidden` 也是 false，
  // 断言全过但屏幕上看不见（走查截图抓到的）。改成按按钮的矩形算固定坐标，
  // 顺便也不会被侧栏/分窗的 overflow 裁。
  if (curBtn) {
    const r = curBtn.getBoundingClientRect();
    listEl.style.left = Math.round(r.left) + 'px';
    listEl.style.top = Math.round(r.bottom + 4) + 'px';
  }
  listEl.hidden = false;
  const hit = itemAt(x, y);
  highlight(hit ? hit.id : null);
}

export function closeToolList() {
  if (!open) return;
  open = false;
  highlighting = false;
  if (listEl) { listEl.hidden = true; highlight(null); }
}

function pick(id) {
  closeToolList();
  if (!id || id === getCurrent()) { refreshToolButton(); return; }
  if (typeof onChange === 'function') onChange(id);
  refreshToolButton();
}

/**
 * 装配工具按钮。
 * @param {{getCurrentTool:()=>string, onPickTool:(id:string)=>void}} opts
 */
export function initToolList(opts = {}) {
  host = document.getElementById('tool-menu');
  if (!host) return;
  curBtn = document.getElementById('btn-tool-current');
  listEl = document.getElementById('tool-list');
  if (opts.getCurrentTool) getCurrent = opts.getCurrentTool;
  if (opts.onPickTool) onChange = opts.onPickTool;
  if (curBtn.dataset.toolBound) { refreshToolButton(); return; }
  curBtn.dataset.toolBound = '1';

  curBtn.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    const x = ev.clientX, y = ev.clientY;
    // 长按展开；短按（< HOLD_MS）不弹东西，只做一次图标刷新
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => openToolList(x, y), HOLD_MS);
  });
  curBtn.addEventListener('pointerup', () => { clearTimeout(holdTimer); });
  curBtn.addEventListener('pointerleave', () => { if (!open) clearTimeout(holdTimer); });

  // 展开后：按住移动 → 高亮移到的项；松手 → 选中它（移出列表则取消）
  window.addEventListener('pointermove', (ev) => {
    if (!open || !highlighting) return;
    const r = itemAt(ev.clientX, ev.clientY);
    highlight(r ? r.id : null);
  });
  window.addEventListener('pointerup', (ev) => {
    clearTimeout(holdTimer);
    if (!open) return;
    const r = itemAt(ev.clientX, ev.clientY);
    // 松手时指针不在列表上，但展开期间也没移动过（“按住不动再松手”）：
    // 用高亮项兜底，让「长按 → 直接松手」也能选中锚点处的那个工具。
    const id = r ? r.id : toolListHighlight();
    pick(id);
  });
  window.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeToolList(); });
  window.addEventListener('pointerdown', (ev) => {
    if (!open) return;
    if (host.contains(ev.target)) return;
    closeToolList();
  }, true);

  refreshToolButton();
}
