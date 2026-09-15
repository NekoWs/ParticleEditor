// 工程结构树面板：按「粒子 / 组 / 函数对象 / 文字对象 / 音频资产 / 摄像机」列出整个工程，
// 支持选中（Ctrl 多选、Shift 连选）、拖拽粒子到组里或移出组、右键菜单与展开折叠。
// 底部时间轴的标签轨只列被菱形启用的属性轨道，这里只描述工程结构，两者职责不重叠。
//
// 展开状态：组与两个容器节点用 state.expandedParticles（键 'g:名'、'r:particles'、'r:texts'），
// 粒子用 state.expandedProps（与原树一致，随工程状态一起清空）。

import { t, tf, LANG } from '../core/i18n.js';
import {
  state, getParticle, getFunction, getCamera, isDerivedParticle, plainParticleCache,
} from '../core/constants.js';
import { rebuildPoints } from '../core/animation.js';
import {
  moveParticlesToGroup, removeParticlesFromGroups, renameGroup, renameParticle,
  removeGroupAndTracks,
} from '../core/edit.js';
import { deleteFunctionObject } from '../core/generators.js';
import { getTextObject, textMemberIds } from '../core/text-objects.js';
import { objectsInHierarchyOrder, objectDisplayName, getObject } from '../core/objects.js';
import { getObjectType } from '../core/object-registry.js';
import { objectStats } from '../core/object-eval.js';
import { showAddObjectMenu, showObjectMenu, objectTypeLabel, renameObjectUI } from './object-actions.js';
import { pushUndo } from '../state/undo.js';
import { applyCommand, cmdRemoveObject, cmdRenameObject } from '../state/commands.js';
import { setDragIds } from '../interaction/input-state.js';
import { refreshTimelineTree, syncSelectionClasses } from './timeline-tree.js';
import { showContextMenu, startRename, deleteGroup } from './tree.js';
import { refreshPropPanel, refreshFunctionPanel } from './panels.js';
import { renameTextObjectDirect, renameTextObject, deleteTextObjectUI } from './text-tool.js';
import { renameAudioAssetDirect, renameAudioAsset, deleteAudioAssetUI } from './audio-tool.js';
import { modalAlert, modalConfirm } from './ui.js';
import { updateGizmo } from '../interaction/gizmo.js';
import { onSelectionChanged } from '../core/modes.js';

const ROOT_PARTICLES = 'r:particles';
const ROOT_TEXTS = 'r:texts';
const ROOT_OBJECTS = 'r:objects';
const DRAG_CLASS = 'ot-drop';  // 拖动时目标行的高亮类
const DRAG_MIN_PX = 5;         // 超过该位移才判定为拖动，避免与点击冲突

let bound = false;
let lastSig = null;
let anchor = null;      // Shift 连选的锚点粒子 id
let drag = null;        // 拖动状态 { pid, ids, x, y, active, targetKey }
let textIds = new Set(); // 最近一次渲染时的文字成员粒子 id（拖拽/删除路径复用，避免重复遍历）

// —— 展开状态 ——

function isExpanded(key, store) {
  return (store === 'props' ? state.expandedProps : state.expandedParticles).has(key);
}

function toggleExpanded(key, kind) {
  const set = kind === 'particle' ? state.expandedProps : state.expandedParticles;
  if (set.has(key)) set.delete(key);
  else set.add(key);
}

// 重命名时迁移展开键（'g:旧名' → 'g:新名'，含 '|' 结尾的派生键）
function migrateExpanded(oldKey, newKey) {
  const next = new Set();
  for (const k of state.expandedParticles) {
    if (k === oldKey) next.add(newKey);
    else if (k.startsWith(oldKey + '|')) next.add(newKey + k.slice(oldKey.length));
    else next.add(k);
  }
  state.expandedParticles = next;
}

// —— 小工具 ——

const el = (tag, cls) => { const n = document.createElement(tag); if (cls) n.className = cls; return n; };

// 字符串哈希：结构签名用，避免把超大成员列表拼成巨型字符串
function hashStr(s, h) {
  h = h | 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return h;
}

// 文字对象的成员粒子 id 集合（文字粒子归文字对象，不参与拖拽与「独立粒子」）
function textOwnedIds() {
  const ids = new Set();
  for (const tx of state.texts) {
    for (const id of textMemberIds(tx)) ids.add(id);
  }
  return ids;
}

// 未成组、非文字成员的独立粒子（只遍历非派生粒子缓存）
function looseParticles(textIds) {
  const grouped = new Set();
  for (const members of Object.values(state.groups)) {
    for (const id of members) grouped.add(id);
  }
  const out = [];
  for (const p of plainParticleCache) {
    if (grouped.has(p.id) || textIds.has(p.id)) continue;
    out.push(p);
  }
  return out;
}

// 可拖拽的普通粒子：[...候选] 去掉文字成员与派生粒子
function draggableIds(ids, textIds) {
  const out = [];
  for (const id of ids) {
    if (textIds.has(id)) continue;
    const p = getParticle(id);
    if (!p || isDerivedParticle(p)) continue;
    out.push(id);
  }
  return out;
}

// 结构签名：树里所有参与渲染的数据都要进签名（对象集合、名称、计数、行右侧信息、展开状态、语言），
// refreshObjectTree 的非强制调用靠它决定是否重建 DOM —— 漏掉哪一项，那一项的变化就不会反映到界面上。
// 名字同时进哈希与长度，避免带分隔符的名字把 parts 拼出同一串。
function structureSig(loose) {
  const parts = ['L:' + LANG];

  // 独立粒子：数量 + id 列表（行文本、行顺序都由它决定）
  let ph = loose.length;
  for (const p of loose) ph = hashStr(p.id, ph);
  parts.push('P:' + loose.length + ':' + ph);
  parts.push('PE:' + (isExpanded(ROOT_PARTICLES) ? 1 : 0));

  // 组：名字 + 成员数 + 展开状态；展开时成员 id 也参与（成员行按 id 渲染）
  for (const [name, members] of Object.entries(state.groups)) {
    const open = isExpanded('g:' + name);
    let h = members.length;
    if (open) for (const id of members) h = hashStr(id, h);
    parts.push('G:' + hashStr(name, 0) + ':' + name.length + ':' + h + ':' + (open ? 1 : 0));
  }

  // 函数对象：id + 名 + 变量数
  for (const fx of state.functions) {
    parts.push('F:' + fx.id + ':' + hashStr(fx.name || '', 0) + ':' + Object.keys(fx.vars || {}).length);
  }

  // 文字对象：id + 名 + 字符数；文本内容进行 title，也参与
  for (const tx of state.texts) {
    parts.push('T:' + tx.id + ':' + hashStr((tx.name || '') + '|' + (tx.text || ''), 0) + ':' + (tx.chars || []).length);
  }
  // 文字对象容器：为空时整行不渲染，所以数量与展开状态都要进签名
  parts.push('TC:' + state.texts.length + ':' + (isExpanded(ROOT_TEXTS) ? 1 : 0));

  // 音频资产：id + 名 + 时长 + BPM（后两者是行右侧信息）
  for (const a of state.audios) {
    parts.push('A:' + a.id + ':' + hashStr(a.name || '', 0) + ':' + Math.round(a.durMs || 0) + ':' + Math.round(a.bpm || 0));
  }
  parts.push('AC:' + state.audios.length);

  // 摄像机：id + 名 + FOV（FOV 是行右侧信息）
  for (const cam of state.cameras) {
    parts.push('C:' + cam.id + ':' + hashStr(cam.name || '', 0) + ':' + Math.round(cam.fov || 0));
  }
  parts.push('CC:' + state.cameras.length);

  // v18 物体：id + 类型 + 名 + 父级 + 粒子数（计数是行右侧信息；参数改动会改计数）
  for (const o of objectsInHierarchyOrder()) {
    const st = objectStats(o);
    parts.push('O:' + o.id + ':' + o.type + ':' + hashStr(o.name || '', 0) + ':' + (o.parent || '-')
      + ':' + (st.kind === 'ok' ? st.particles : -1));
  }
  parts.push('OC:' + state.objects.objects.length + ':' + (isExpanded(ROOT_OBJECTS) ? 1 : 0));

  // 展开状态：组与容器的展开键在 expandedParticles，粒子属性展开键在 expandedProps
  parts.push('E:' + [...state.expandedParticles].sort().join('|'));
  parts.push('EP:' + [...state.expandedProps].sort().join('|'));
  return parts.join(';');
}

// —— 扁平行模型 ——

function pushParticleRow(rows, p, depth, textIds) {
  rows.push({
    kind: 'particle', key: 'p:' + p.id, id: p.id, depth, name: p.id,
    derived: isDerivedParticle(p), locked: textIds.has(p.id),
  });
}

function buildRows() {
  const rows = [];
  const loose = looseParticles(textIds);
  const objectCount = (state.objects && state.objects.objects) ? state.objects.objects.length : 0;
  const hasAny = loose.length > 0 || Object.keys(state.groups).length > 0
    || state.functions.length > 0 || state.texts.length > 0
    || state.audios.length > 0 || state.cameras.length > 0
    || objectCount > 0;

  // 「粒子」是拖拽移出组的落点，任何情况下都保留
  rows.push({ kind: 'container', key: ROOT_PARTICLES, depth: 0, name: t('objectTree.root.particles'), count: loose.length });
  if (isExpanded(ROOT_PARTICLES)) {
    for (const p of loose) pushParticleRow(rows, p, 1, textIds);
  }

  for (const name of Object.keys(state.groups)) {
    const members = state.groups[name] || [];
    rows.push({ kind: 'group', key: 'g:' + name, depth: 0, name, count: members.length });
    if (!isExpanded('g:' + name)) continue;
    for (const id of members) {
      const p = getParticle(id);
      if (p) pushParticleRow(rows, p, 1, textIds);
    }
  }

  for (const fx of state.functions) {
    rows.push({
      kind: 'fx', key: 'f:' + fx.id, id: fx.id, depth: 0, name: fx.name,
      varCount: Object.keys(fx.vars || {}).length,
    });
  }

  // 文字对象容器：没有文字对象时不占行（无对象可展开，也不参与拖拽）
  if (state.texts.length > 0) {
    rows.push({ kind: 'container', key: ROOT_TEXTS, depth: 0, name: t('objectTree.root.texts'), count: state.texts.length });
    if (isExpanded(ROOT_TEXTS)) {
      for (const tx of state.texts) {
        rows.push({
          kind: 'text', key: 't:' + tx.id, id: tx.id, depth: 1, name: tx.name,
          charCount: (tx.chars || []).length,
        });
      }
    }
  }

  for (const a of state.audios) {
    rows.push({
      kind: 'audio', key: 'a:' + a.id, id: a.id, depth: 0, name: a.name,
      info: tf('audioObj.rowInfo', ((a.durMs || 0) / 1000).toFixed(1), a.bpm || 0),
    });
  }

  for (const cam of state.cameras) {
    rows.push({
      kind: 'camera', key: 'c:' + cam.id, id: cam.id, depth: 0, name: cam.name,
      info: tf('objectTree.camInfo', Math.round(cam.fov)),
    });
  }

  // v18 物体：顶层容器 + 按层级展开的物体行（组可展开列成员）
  const all = objectsInHierarchyOrder();
  rows.push({ kind: 'container', key: ROOT_OBJECTS, depth: 0, name: t('objectTree.root.objects'), count: all.length });
  if (isExpanded(ROOT_OBJECTS)) {
    const depthOf = new Map();
    for (const o of all) depthOf.set(o.id, o.parent == null ? 1 : (depthOf.get(o.parent) || 1) + 1);
    for (const o of all) {
      // 折叠的父级下的后代不显示
      let hidden = false;
      for (let p = o.parent; p != null; p = (getObject(p) || {}).parent) {
        if (!isExpanded('o:' + p)) { hidden = true; break; }
      }
      if (hidden) continue;
      const st = objectStats(o);
      rows.push({
        kind: 'object', key: 'o:' + o.id, id: o.id, depth: depthOf.get(o.id) || 1,
        name: objectDisplayName(o, (k, n) => tf(k, n)),
        typeLabel: objectTypeLabel(o.type),
        info: st.kind === 'ok' ? tf('obj.count', st.particles) : (st.kind === 'error' ? t('obj.genErrorShort') : ''),
      });
    }
  }

  return { rows, hasAny, loose };
}

// —— DOM ——

function makeArrow(key, isOpen) {
  const a = el('span', 'ot-arrow');
  a.textContent = isOpen ? '▾' : '▸';
  a.dataset.key = key;
  return a;
}

function makeDot(owner) {
  const d = el('span', 'ot-dot');
  d.dataset.owner = owner;
  return d;
}

function makeLabel(text, cls, title) {
  const s = el('span', cls || 'ot-label');
  s.textContent = text;
  if (title) s.title = title;
  return s;
}

function makeCount(text) {
  const s = el('span', 'ot-count');
  s.textContent = text;
  return s;
}

// 层级缩进：14px/层由 padding-left 表达，缩进参考线用自己的背景渐变层画，
// 避免 CSS 里堆 .ot-row[data-depth] 选择器。
const INDENT_PX = 14;
const INDENT_BASE = 4;
function applyIndent(node, depth) {
  node.style.paddingLeft = (INDENT_BASE + depth * INDENT_PX) + 'px';
  if (!depth) return;
  const imgs = [];
  const size = [];
  const pos = [];
  for (let i = 0; i < depth; i++) {
    imgs.push('linear-gradient(var(--border-soft), var(--border-soft))');
    size.push('1px 100%');
    pos.push((INDENT_BASE + i * INDENT_PX + 8) + 'px 0');
  }
  node.style.backgroundImage = imgs.join(',');
  node.style.backgroundSize = size.join(',');
  node.style.backgroundPosition = pos.join(',');
}

function renderRow(row) {
  const div = el('div', 'ot-row');
  div.dataset.kind = row.kind;
  div.dataset.key = row.key;
  applyIndent(div, row.depth);
  const open = isExpanded(row.key, row.kind === 'particle' ? 'props' : 'particles');

  switch (row.kind) {
    case 'container': {
      div.dataset.selkind = 'container';
      div.classList.add('ot-container');
      if (row.key === ROOT_PARTICLES) div.dataset.dropRoot = '1';
      div.appendChild(makeArrow(row.key, open));
      div.appendChild(makeDot(row.key === ROOT_PARTICLES ? 'particle' : 'text'));
      div.appendChild(makeLabel(row.name, 'ot-label ot-root-label'));
      div.appendChild(makeCount(String(row.count)));
      break;
    }
    case 'group': {
      div.dataset.selkind = 'group';
      div.dataset.gname = row.name;
      if (state.selectedGroup === row.name) div.classList.add('selected');
      div.appendChild(makeArrow(row.key, open));
      div.appendChild(makeDot('group'));
      div.appendChild(makeLabel(row.name, 'ot-label', row.name));
      div.appendChild(makeCount(tf('tree.memberCount', row.count)));
      break;
    }
    case 'particle': {
      div.dataset.selkind = 'particle';
      div.dataset.pid = row.id;
      if (state.selected.has(row.id)) div.classList.add('selected');
      if (row.locked || row.derived) div.classList.add('locked');
      if (row.locked) div.dataset.locked = '1';
      div.appendChild(el('span', 'ot-arrow ot-arrow-spacer'));
      div.appendChild(makeDot('particle'));
      div.appendChild(makeLabel(row.name, 'ot-label', row.name));
      break;
    }
    case 'fx': {
      div.dataset.selkind = 'fx';
      div.dataset.fxid = row.id;
      if (state.selectedFunction === row.id) div.classList.add('selected');
      div.appendChild(el('span', 'ot-arrow ot-arrow-spacer'));
      div.appendChild(makeDot('fx'));
      div.appendChild(makeLabel(row.name, 'ot-label', row.name));
      div.appendChild(makeCount(tf('objectTree.varCount', row.varCount)));
      break;
    }
    case 'text': {
      div.dataset.selkind = 'text';
      div.dataset.txtid = row.id;
      if (state.selectedText === row.id) div.classList.add('selected');
      div.classList.add('locked');
      div.dataset.locked = '1';
      div.appendChild(el('span', 'ot-arrow ot-arrow-spacer'));
      div.appendChild(makeDot('text'));
      const tx = getTextObject(row.id);
      // 名字会被省略号截断，文本内容按多行附在后面
      div.appendChild(makeLabel(row.name, 'ot-label',
        (tx && tx.text) ? row.name + '\n' + tx.text : row.name));
      div.appendChild(makeCount(tf('tree.charCount', row.charCount)));
      break;
    }
    case 'audio': {
      div.dataset.selkind = 'audio';
      div.dataset.audid = row.id;
      if (state.selectedAudio === row.id) div.classList.add('selected');
      div.appendChild(el('span', 'ot-arrow ot-arrow-spacer'));
      div.appendChild(makeDot('audio'));
      div.appendChild(makeLabel(row.name, 'ot-label', row.name));
      div.appendChild(makeCount(row.info));
      break;
    }
    case 'camera': {
      div.dataset.selkind = 'camera';
      div.dataset.camid = row.id;
      if (state.selectedCamera === row.id) div.classList.add('selected');
      div.appendChild(el('span', 'ot-arrow ot-arrow-spacer'));
      div.appendChild(makeDot('camera'));
      div.appendChild(makeLabel(row.name, 'ot-label', row.name));
      div.appendChild(makeCount(row.info));
      break;
    }
    case 'object': {
      div.dataset.selkind = 'object';
      div.dataset.objid = row.id;
      if (state.selectedObject === row.id) div.classList.add('selected');
      div.appendChild(makeArrow(row.key, open));
      div.appendChild(makeDot('object'));
      div.appendChild(makeLabel(row.name, 'ot-label', row.name + ' · ' + row.typeLabel));
      if (row.info) div.appendChild(makeCount(row.info));
      break;
    }
  }
  return div;
}

// —— 刷新 / 初始化 ——

export function refreshObjectTree(force = false) {
  const root = document.getElementById('object-tree');
  if (!root) return;
  textIds = textOwnedIds();
  const { rows, hasAny, loose } = buildRows();
  const sig = structureSig(loose);
  if (!force && sig === lastSig) return;
  lastSig = sig;
  const prevScroll = root.scrollTop || 0;
  root.innerHTML = '';
  // 空状态：工程里一个对象都没有时给提示，而不是孤零零留一行「粒子 0」（根容器此时也没有可拖的内容）
  if (!hasAny) {
    const hint = el('div', 'ot-empty');
    hint.textContent = t('objectTree.empty');
    root.appendChild(hint);
    return;
  }
  for (const row of rows) root.appendChild(renderRow(row));
  root.scrollTop = prevScroll;
}

export function initObjectTree() {
  const root = document.getElementById('object-tree');
  if (!root || bound) return;
  bound = true;

  root.addEventListener('click', onClick);
  root.addEventListener('dblclick', onDblClick);
  root.addEventListener('contextmenu', onContextMenu);
  root.addEventListener('pointerdown', onPointerDown);

  // 触屏没有可靠的 dblclick：手动识别双击，复用同一处理逻辑
  let lastTap = null;
  root.addEventListener('pointerup', (ev) => {
    if (ev.pointerType !== 'touch' || drag) return;
    const now = Date.now();
    if (lastTap && now - lastTap.t <= 360 && Math.hypot(ev.clientX - lastTap.x, ev.clientY - lastTap.y) <= 14) {
      lastTap = null;
      onDblClick(ev);
    } else {
      lastTap = { t: now, x: ev.clientX, y: ev.clientY };
    }
  });

  refreshObjectTree(true);
}

// —— 选中 ——

function selectParticle(pid, ev) {
  const order = [];
  document.querySelectorAll('#object-tree .ot-row[data-kind="particle"]').forEach((n) => {
    if (!n.dataset.locked) order.push(n.dataset.pid);
  });
  if (ev.shiftKey && anchor) {
    const a = order.indexOf(anchor);
    const b = order.indexOf(pid);
    if (a >= 0 && b >= 0) {
      const lo = Math.min(a, b), hi = Math.max(a, b);
      state.selected.clear();
      for (let i = lo; i <= hi; i++) state.selected.add(order[i]);
    }
  } else if (ev.ctrlKey || ev.metaKey) {
    if (state.selected.has(pid)) state.selected.delete(pid);
    else state.selected.add(pid);
  } else {
    state.selected.clear();
    state.selected.add(pid);
  }
  state.selectedGroup = null;
  state.selectedFunction = null;
  state.selectedCamera = null;
  state.selectedText = null;
  state.selectedAudio = null;
  anchor = pid;
}

function clearObjects() {
  state.selected.clear();
  state.selectedGroup = null;
  state.selectedFunction = null;
  state.selectedCamera = null;
  state.selectedText = null;
  state.selectedAudio = null;
  state.selectedObject = null;
  anchor = null;
}

function selectCamera(id) {
  clearObjects();
  state.selectedCamera = id;
}

// 选中变化后重建选中缓冲并同步两棵树的高亮；与底部时间轴同样的刷新次序
function afterSelect(reloadFx) {
  rebuildPoints();
  syncTreeSelection();
  if (reloadFx) refreshFunctionPanel();
  refreshPropPanel();
  refreshTimelineTree();
  syncSelectionClasses();
  updateGizmo();
}

function syncTreeSelection() {
  const root = document.getElementById('object-tree');
  if (!root) return;
  root.querySelectorAll('.ot-row').forEach((r) => {
    const kind = r.dataset.kind;
    if (kind === 'particle') r.classList.toggle('selected', state.selected.has(r.dataset.pid));
    else if (kind === 'group') r.classList.toggle('selected', state.selectedGroup === r.dataset.gname);
    else if (kind === 'fx') r.classList.toggle('selected', state.selectedFunction === r.dataset.fxid);
    else if (kind === 'text') r.classList.toggle('selected', state.selectedText === r.dataset.txtid);
    else if (kind === 'audio') r.classList.toggle('selected', state.selectedAudio === r.dataset.audid);
    else if (kind === 'camera') r.classList.toggle('selected', state.selectedCamera === r.dataset.camid);
    else if (kind === 'object') r.classList.toggle('selected', state.selectedObject === r.dataset.objid);
  });
}

// —— 交互 ——

function toggleRow(key, kind) {
  toggleExpanded(key, kind);
  refreshObjectTree(true);
}

function onClick(ev) {
  const rowEl = ev.target.closest('.ot-row');
  if (!rowEl) return;
  const arrow = ev.target.closest('.ot-arrow');
  if (arrow && arrow.dataset.key && !arrow.classList.contains('ot-arrow-spacer')) {
    ev.stopPropagation();
    toggleRow(arrow.dataset.key, rowEl.dataset.kind);
    return;
  }
  const kind = rowEl.dataset.selkind;
  if (!kind || kind === 'container') return;
  if (kind === 'particle') {
    selectParticle(rowEl.dataset.pid, ev);
    afterSelect(false);
    return;
  }
  if (kind === 'group') {
    clearObjects();
    state.selectedGroup = rowEl.dataset.gname;
    afterSelect(false);
    return;
  }
  if (kind === 'fx') {
    clearObjects();
    state.selectedFunction = rowEl.dataset.fxid;
    afterSelect(true);
    return;
  }
  if (kind === 'text') {
    const tx = getTextObject(rowEl.dataset.txtid);
    if (!tx) return;
    clearObjects();
    state.selectedText = tx.id;
    afterSelect(false);
    return;
  }
  if (kind === 'audio') {
    clearObjects();
    state.selectedAudio = rowEl.dataset.audid;
    afterSelect(false);
    return;
  }
  if (kind === 'camera') {
    // 与底部时间轴一致：点摄像机行只选中（不切视角，切视角走右键菜单或顶部选项卡）
    selectCamera(rowEl.dataset.camid);
    syncTreeSelection();
    refreshPropPanel();
    refreshTimelineTree();
    syncSelectionClasses();
    updateGizmo();
    return;
  }
  if (kind === 'object') {
    clearObjects();
    state.selectedObject = rowEl.dataset.objid;
    // 编辑模式下换了物体 = 先退出再锁定到新物体（§7.1），规则在 modes.js 里
    onSelectionChanged();
    syncTreeSelection();
    refreshPropPanel();
    refreshTimelineTree();
    syncSelectionClasses();
    updateGizmo();
  }
}

function onDblClick(ev) {
  const rowEl = ev.target.closest('.ot-row');
  if (!rowEl) return;
  if (ev.target.closest('input') || ev.target.closest('button') || ev.target.closest('.ot-arrow')) return;
  // 物体行双击 = 行内重命名（与组/粒子一致）
  if (rowEl.dataset.kind === 'object') {
    const label = ev.target.closest('.ot-label');
    if (label) startRenameObjectInline(rowEl.dataset.objid, label);
    return;
  }
  const label = ev.target.closest('.ot-label');
  if (label && beginRename(rowEl, label)) return;
  if (rowEl.dataset.key) toggleRow(rowEl.dataset.key, rowEl.dataset.kind);
}

// 物体行的行内重命名：写完立刻走命令（可撤销）
function startRenameObjectInline(id, label) {
  const obj = getObject(id);
  if (!obj) return;
  startRename(label, (v) => {
    const nn = (v || '').trim();
    if (nn !== (obj.name || '')) renameObjectUI(id, nn);
    refreshObjectTree(true);
  }, () => refreshObjectTree(true));
}

// 双击名字进入行内重命名；返回 true 表示已接管
function beginRename(rowEl, label) {
  const kind = rowEl.dataset.selkind;
  const done = () => refreshObjectTree(true);
  if (kind === 'group') {
    const old = rowEl.dataset.gname;
    startRename(label, (v) => {
      const nn = (v || '').trim();
      if (!nn || nn === old) { done(); return; }
      if (nn in state.groups) { void modalAlert(t('tree.hint'), tf('alert.nameTaken', nn)); done(); return; }
      if (!renameGroup(old, nn)) { void modalAlert(t('alert.renameFailed'), t('alert.nameEmpty')); done(); return; }
      migrateExpanded('g:' + old, 'g:' + nn);
      if (state.selectedGroup === nn) refreshPropPanel();
      done();
    }, done);
    return true;
  }
  if (kind === 'particle') {
    const p = getParticle(rowEl.dataset.pid);
    if (!p || isDerivedParticle(p) || rowEl.dataset.locked) return false;
    startRename(label, (v) => {
      const nn = (v || '').trim();
      if (!nn || nn === p.id) { done(); return; }
      if (getParticle(nn)) { void modalAlert(t('tree.hint'), tf('alert.nameTaken', nn)); done(); return; }
      if (!renameParticle(p.id, nn)) { void modalAlert(t('alert.renameFailed'), t('alert.nameEmpty')); done(); return; }
      if (anchor === p.id) anchor = nn;
      done();
    }, done);
    return true;
  }
  if (kind === 'fx') {
    const fx = getFunction(rowEl.dataset.fxid);
    if (!fx) return false;
    startRename(label, (v) => {
      const nn = (v || '').trim();
      if (nn && nn !== fx.name) {
        pushUndo();
        fx.name = nn;
        refreshFunctionPanel();
      }
      done();
    }, done);
    return true;
  }
  if (kind === 'text') {
    const tx = getTextObject(rowEl.dataset.txtid);
    if (!tx) return false;
    startRename(label, (v) => { renameTextObjectDirect(tx, v); done(); }, done);
    return true;
  }
  if (kind === 'audio') {
    const a = state.audios.find(x => x.id === rowEl.dataset.audid);
    if (!a) return false;
    startRename(label, (v) => { renameAudioAssetDirect(a, v); done(); }, done);
    return true;
  }
  if (kind === 'camera') {
    const cam = getCamera(rowEl.dataset.camid);
    if (!cam) return false;
    startRename(label, (v) => {
      const nn = (v || '').trim();
      if (nn && nn !== cam.name) {
        pushUndo();
        cam.name = nn;
      }
      done();
    }, done);
    return true;
  }
  return false;
}

// —— 拖拽分组 ——

function dragIdsFor(pid) {
  const candidate = state.selected.has(pid) ? [...state.selected] : [pid];
  return draggableIds(candidate, textIds);
}

function onPointerDown(ev) {
  if (ev.button !== 0) return;
  const rowEl = ev.target.closest('.ot-row');
  if (!rowEl || rowEl.dataset.kind !== 'particle' || rowEl.dataset.locked) return;
  const pid = rowEl.dataset.pid;
  const p = getParticle(pid);
  if (!p || isDerivedParticle(p)) return;
  drag = { pid, ids: dragIdsFor(pid), x: ev.clientX, y: ev.clientY, active: false, targetKey: null };
  // 拖动期间在 document 上监听：指针移出面板或离开窗口也能收到 move/up，
  // 松手必定清空 setDragIds 与高亮状态。
  document.addEventListener('pointermove', onPointerMove);
  document.addEventListener('pointerup', onPointerUp);
  document.addEventListener('pointercancel', endDrag);
}

function onPointerMove(ev) {
  if (!drag) return;
  if (!drag.active) {
    if (Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < DRAG_MIN_PX) return;
    if (drag.ids.length === 0) { endDrag(); return; }
    drag.active = true;
    setDragIds(drag.ids);
    document.body.classList.add('ot-dragging');
  }
  const hit = dropTargetAt(ev.clientX, ev.clientY);
  const key = hit ? hit.key : null;
  if (key === drag.targetKey) return;
  clearDropHighlight();
  drag.targetKey = key;
  if (hit) hit.node.classList.add(DRAG_CLASS);
}

function onPointerUp(ev) {
  if (!drag) return;
  const active = drag.active;
  const ids = drag.ids.slice();
  const hit = active ? dropTargetAt(ev.clientX, ev.clientY) : null;
  endDrag();
  if (!active || !hit) return;
  suppressNextClick(); // 拖动过的这一下不再当成点击
  if (hit.kind === 'group') moveParticlesToGroup(ids, hit.name);
  else removeParticlesFromGroups(ids);
  refreshObjectTree(true);
  refreshPropPanel();
  refreshTimelineTree();
}

function endDrag() {
  document.removeEventListener('pointermove', onPointerMove);
  document.removeEventListener('pointerup', onPointerUp);
  document.removeEventListener('pointercancel', endDrag);
  if (!drag) return;
  drag = null;
  clearDropHighlight();
  setDragIds(null);
  document.body.classList.remove('ot-dragging');
}

function clearDropHighlight() {
  document.querySelectorAll('#object-tree .' + DRAG_CLASS).forEach(n => n.classList.remove(DRAG_CLASS));
}

// 命中拖放目标：组行 → 加入该组；「粒子」容器行 → 移出组
function dropTargetAt(x, y) {
  const node = document.elementFromPoint(x, y);
  const rowEl = node && node.closest ? node.closest('#object-tree .ot-row') : null;
  if (!rowEl) return null;
  if (rowEl.dataset.kind === 'group') {
    return { kind: 'group', name: rowEl.dataset.gname, key: rowEl.dataset.key, node: rowEl };
  }
  if (rowEl.dataset.kind === 'container' && rowEl.dataset.dropRoot) {
    return { kind: 'root', key: rowEl.dataset.key, node: rowEl };
  }
  return null;
}

function suppressNextClick() {
  const stop = (ev) => { ev.stopPropagation(); };
  document.addEventListener('click', stop, { capture: true, once: true });
  setTimeout(() => document.removeEventListener('click', stop, { capture: true }), 0);
}

// —— 右键菜单 ——

function onContextMenu(ev) {
  const rowEl = ev.target.closest('.ot-row');
  if (!rowEl) return;
  const kind = rowEl.dataset.selkind;
  if (!kind || kind === 'container') return;
  ev.preventDefault();
  const x = ev.clientX, y = ev.clientY;
  if (kind === 'group') return groupMenu(x, y, rowEl.dataset.gname);
  if (kind === 'particle') return particleMenu(x, y, rowEl.dataset.pid);
  if (kind === 'fx') return fxMenu(x, y, rowEl.dataset.fxid);
  if (kind === 'text') {
    const tx = getTextObject(rowEl.dataset.txtid);
    if (tx) textMenu(x, y, tx);
    return;
  }
  if (kind === 'audio') {
    const a = state.audios.find(v => v.id === rowEl.dataset.audid);
    if (a) audioMenu(x, y, a);
    return;
  }
  if (kind === 'camera') return cameraMenu(x, y, rowEl.dataset.camid);
  if (kind === 'object') return showObjectMenu(x, y, rowEl.dataset.objid);
}

// 文字 / 音频的菜单与底部时间轴一致，动作复用 text-tool / audio-tool 的实现
function textMenu(x, y, tx) {
  showContextMenu(x, y, [
    {
      label: t('textObj.editStyle'),
      action: () => {
        // 与底部时间轴一致：选中文字对象并切到属性页编辑样式
        selectText(tx.id);
        afterSelect(false);
        import('./workspace.js').then(({ ensurePanelOpen }) => ensurePanelOpen('props')).catch(() => {});
      },
    },
    {
      label: t('common.rename'),
      action: () => {
        void renameTextObject(tx).then(() => { refreshObjectTree(true); refreshTimelineTree(); });
      },
    },
    null,
    {
      label: t('common.delete'),
      danger: true,
      action: () => {
        // 删除后文字粒子被移除，需要重建渲染缓冲
        void deleteTextObjectUI(tx).then(() => { rebuildPoints(); refreshObjectTree(true); });
      },
    },
  ]);
}

function audioMenu(x, y, a) {
  showContextMenu(x, y, [
    {
      label: t('common.rename'),
      action: () => { void renameAudioAsset(a).then(() => { refreshObjectTree(true); refreshTimelineTree(); }); },
    },
    null,
    {
      label: t('common.delete'),
      danger: true,
      action: () => { void deleteAudioAssetUI(a).then(() => { refreshObjectTree(true); refreshTimelineTree(); }); },
    },
  ]);
}

// 删除组：deleteGroup 只改数据（含 rebuildPoints），界面刷新由这里补
function deleteGroupFromTree(name) {
  deleteGroup(name);
  refreshObjectTree(true);
  refreshTimelineTree();
  refreshPropPanel();
}

function groupMenu(x, y, name) {
  const members = (state.groups[name] || []).slice();
  showContextMenu(x, y, [
    { label: t('common.rename'), action: () => startRenameByKey('g:' + name) },
    { label: t('objectTree.selectMembers'), action: () => selectMembers(name, members) },
    null,
    { label: t('tree.deleteGroup'), danger: true, action: () => confirmed(t('tree.deleteGroup'), tf('objectTree.confirmDelete', name), () => deleteGroupFromTree(name)) },
  ]);
}

function particleMenu(x, y, pid) {
  const p = getParticle(pid);
  if (!p) return;
  const items = [];
  if (!isDerivedParticle(p)) items.push({ label: t('common.rename'), action: () => startRenameByKey('p:' + pid) });
  items.push({
    label: t('objectTree.removeFromGroup'),
    action: () => {
      const ids = state.selected.has(pid) ? [...state.selected] : [pid];
      removeParticlesFromGroups(ids);
      refreshObjectTree(true);
      refreshPropPanel();
      refreshTimelineTree();
    },
  });
  items.push(null);
  items.push({
    label: t('tree.deleteParticle'),
    danger: true,
    action: () => confirmed(t('tree.deleteParticle'), tf('objectTree.confirmDelete', pid), () => {
      clearObjects();
      state.selected = new Set([pid]);
      deleteParticles([pid]);
    }),
  });
  showContextMenu(x, y, items);
}

// 删除普通粒子及其自身轨道与组内引用（派生粒子由函数对象管理，不在删除范围）
function deleteParticles(ids) {
  const idSet = new Set(ids.filter((id) => {
    const p = getParticle(id);
    return p && !isDerivedParticle(p) && !textIds.has(id);
  }));
  if (idSet.size === 0) return;
  pushUndo();
  state.particles = state.particles.filter(p => !idSet.has(p.id));
  state.tracks = state.tracks.filter(tr => !tr.ids.some(id => idSet.has(id)));
  for (const g in state.groups) {
    state.groups[g] = state.groups[g].filter(id => !idSet.has(id));
    if (state.groups[g].length === 0) removeGroupAndTracks(g);
  }
  for (const id of idSet) state.selected.delete(id);
  rebuildPoints();
  refreshObjectTree(true);
  refreshTimelineTree();
  refreshPropPanel();
}

// 删除函数对象：deleteFunctionObject 只改数据（含 rebuildPoints），界面刷新由这里补
function deleteFunctionFromTree(fxid) {
  deleteFunctionObject(fxid);
  refreshObjectTree(true);
  refreshTimelineTree();
  refreshPropPanel();
}

function fxMenu(x, y, fxid) {
  if (!getFunction(fxid)) return;
  showContextMenu(x, y, [
    { label: t('common.rename'), action: () => startRenameByKey('f:' + fxid) },
    null,
    { label: t('tree.deleteFx'), danger: true, action: () => confirmed(t('tree.deleteFx'), tf('objectTree.confirmDelete', (getFunction(fxid) || {}).name || fxid), () => deleteFunctionFromTree(fxid)) },
  ]);
}

function cameraMenu(x, y, id) {
  const cam = getCamera(id);
  if (!cam) return;
  showContextMenu(x, y, [
    { label: t('objectTree.activateCamera'), action: () => activateCamera(id) },
    { label: t('common.rename'), action: () => startRenameByKey('c:' + id) },
    null,
    { label: t('common.delete'), danger: true, action: () => deleteCameraUI(id) },
  ]);
}

// 组行「选中成员」：把组内普通粒子设为当前选区（派生粒子不可单独选中）
function selectMembers(name, members) {
  const ids = draggableIds(members, textIds);
  state.selected = new Set(ids);
  state.selectedGroup = name;
  state.selectedFunction = null;
  state.selectedCamera = null;
  state.selectedText = null;
  state.selectedAudio = null;
  anchor = null;
  afterSelect(false);
  refreshObjectTree(true);
}

// 切到该摄像机视角（等价顶部选项卡点击：只改相机姿态，不动选中状态）。
// main.js 与 cameras.js 都用动态 import：本模块被 main.js 顶层引入，静态回引会形成求值环。
function activateCamera(id) {
  Promise.all([import('../core/cameras.js'), import('../main.js')])
    .then(([cams, main]) => { cams.lockCamera(id); main.refreshCameraTabs(); })
    .catch(() => {});
}

// 删除摄像机：与顶部选项卡的删除一致（连带删除其轨道，删的是当前锁定的才解锁）
function deleteCameraUI(id) {
  const cam = getCamera(id);
  if (!cam) return;
  confirmed(t('common.delete'), tf('objectTree.confirmDelete', cam.name), () => {
    pushUndo();
    state.cameras = state.cameras.filter(c => c.id !== id);
    state.tracks = state.tracks.filter(tr => !(tr.ids && tr.ids.includes('c:' + id)));
    if (state.selectedCamera === id) state.selectedCamera = null;
    if (state.activeCamera === id) {
      import('../core/cameras.js').then((m) => m.unlockCamera()).catch(() => {});
    }
    import('../main.js').then((m) => m.refreshCameraTabs()).catch(() => {});
    rebuildPoints();
    refreshObjectTree(true);
    refreshTimelineTree();
    refreshPropPanel();
  });
}

// 通过行 key 找到名字标签，触发与双击一致的行内重命名
function startRenameByKey(key) {
  const rowEl = document.querySelector('#object-tree .ot-row[data-key="' + key.replace(/"/g, '\\"') + '"]');
  if (!rowEl) return;
  const label = rowEl.querySelector('.ot-label');
  if (label) beginRename(rowEl, label);
}

// 删除类菜单项统一先确认（函数对象 / 摄像机的删除由各自实现自己推撤销）
function confirmed(title, message, action) {
  void modalConfirm(title, message).then((ok) => { if (ok) action(); });
}
