// 组操作 / 右键菜单 / 重命名 / 关键帧编辑弹窗 / 数据查询。
// 左侧粒子树 UI 与 .comp-timeline 分量时间轴已移除（由 timeline-layers.js 承担）。

import { t, tf } from '../i18n/i18n.js';
import { state, COMP_LABELS, compPr, splitCompPr, getParticle, isDerivedParticle, nextGroupName } from '../state/constants.js';
import { modalAlert } from './ui.js';
import { baseValue, componentValueAt, particleValueAt, trackValueAt, findTrackByPr, zeroArray, rebuildPoints } from '../objects/animation.js';
import { removeGroupAndTracks, baseValueFor } from '../objects/edit.js';
import { cameraValueAt } from '../objects/cameras.js';
import { pushUndo, popUndo } from '../state/undo.js';
import { makeEasingBtn, easingCurveSVG } from './easing-editor.js';
import { r3 } from '../project/io.js';
import { TL_PX_PER_MS, compTimelineViewStart, commitFunctionRebuild } from './fx-panel.js';
import { effTrackLabel } from '../effects/effect-kf.js';
import { quantizePreviewTime } from '../script/emitter-preview.js';

// —— 组操作 ——

export function createGroup() {
  if (state.selected.size < 1) { void modalAlert(t('tree.hint'), t('tree.selectParticlesFirst')); return; }
  pushUndo();
  const name = nextGroupName();
  const idSet = new Set([...state.selected].filter(id => !isDerivedParticle(getParticle(id))));
  if (idSet.size < 1) { popUndo(); void modalAlert(t('tree.hint'), t('tree.derivedNoGroup')); return; }
  for (const g in state.groups) {
    state.groups[g] = state.groups[g].filter(id => !idSet.has(id));
    if (state.groups[g].length === 0) delete state.groups[g];
  }
  state.groups[name] = [...idSet];
  state.selectedGroup = name;
  state.selectedCamera = null; // 建组后选中组，取消摄像机选中
}

export function deleteGroup(name) {
  pushUndo();
  removeGroupAndTracks(name);
  rebuildPoints();
}

// —— 右键菜单 ——

function closeContextMenu() {
  const m = document.getElementById('context-menu');
  if (!m || m.classList.contains('closing')) return;
  m.classList.add('closing');
  setTimeout(() => m.remove(), 130); // 等收起动画（左上→右下展开的逆过程）播完再移除
}

// 关掉某一层菜单里的浮出子菜单（同一个父菜单同时只开一个，Blender 也是这样）
function closeSubmenus(level) {
  level.querySelectorAll(':scope > .cm-sub').forEach(e => e.remove());
  level.querySelectorAll(':scope > .cm-item.has-sub.open').forEach(e => e.classList.remove('open'));
}

function placeMenu(menu, x, y) {
  const w = menu.offsetWidth || 180;
  const h = menu.offsetHeight || 0;
  let left = x, top = y;
  if (left + w > window.innerWidth - 8) left = Math.max(8, window.innerWidth - w - 8);
  if (top + h > window.innerHeight - 8) top = Math.max(8, window.innerHeight - h - 8);
  menu.style.left = Math.round(left) + 'px';
  menu.style.top = Math.round(top) + 'px';
}

/**
 * 摆一层浮出的子菜单：坐标是父菜单盒内的偏移（子菜单绝对定位，见 .context-menu.cm-sub）。
 * 起点用条目的 offsetLeft/offsetTop（布局坐标，不受菜单缩放动画影响），
 * 贴边判断换算到视口里做，与 placeMenu 同一套边界。
 */
function placeSubmenu(level, subMenu, btn) {
  const w = subMenu.offsetWidth || 150;
  const h = subMenu.offsetHeight || 0;
  // 父菜单 padding 盒左上角的视口坐标（clientLeft/clientTop 是边框宽，绝对定位的零点在这里）
  const lr = level.getBoundingClientRect();
  const boxLeft = lr.left + level.clientLeft;
  const boxTop = lr.top + level.clientTop;
  let left = btn.offsetLeft + btn.offsetWidth + 2;
  let top = btn.offsetTop - 4;
  if (boxLeft + left + w > window.innerWidth - 8) left = Math.max(8, window.innerWidth - w - 8) - boxLeft;
  if (boxTop + top + h > window.innerHeight - 8) top = Math.max(8, window.innerHeight - h - 8) - boxTop;
  subMenu.style.left = Math.round(left) + 'px';
  subMenu.style.top = Math.round(top) + 'px';
}

/**
 * 往一层菜单里填条目。支持的形状（`null` 的写法是历史用法，保留）：
 *   null / undefined        → 分隔线
 *   { header: '网格' }       → 不可点的小标题（分组用）
 *   { label, action, danger?, disabled? }
 *   { label, submenu: [...] } → 右侧浮出子菜单（Blender 的「网格 ▸」）
 */
function fillMenu(menu, items) {
  for (const item of items) {
    if (item === null || item === undefined) { const sep = document.createElement('div'); sep.className = 'cm-sep'; menu.appendChild(sep); continue; }
    if (item.header) {
      const hd = document.createElement('div');
      hd.className = 'cm-head';
      hd.textContent = item.header;
      menu.appendChild(hd);
      continue;
    }
    const sub = Array.isArray(item.submenu) ? item.submenu : null;
    const btn = document.createElement('button');
    btn.className = 'cm-item' + (item.danger ? ' danger' : '') + (sub ? ' has-sub' : '');
    btn.disabled = !!item.disabled;
    btn.textContent = item.label;
    if (sub) {
      const open = () => {
        if (btn.classList.contains('open')) return;
        closeSubmenus(menu);
        const subMenu = document.createElement('div');
        subMenu.className = 'context-menu cm-sub';
        fillMenu(subMenu, sub);
        menu.appendChild(subMenu);
        placeSubmenu(menu, subMenu, btn);
        btn.classList.add('open');
      };
      btn.addEventListener('pointerenter', open);
      btn.addEventListener('click', (e) => { e.stopPropagation(); if (btn.classList.contains('open')) closeSubmenus(menu); else open(); });
      // 悬停到同层的普通项上时收起子菜单（否则两个浮层会同时挂着）
      btn.addEventListener('pointerleave', () => { /* 交给下一项的 pointerenter 收起 */ });
    } else {
      btn.addEventListener('pointerenter', () => closeSubmenus(menu));
      btn.onclick = () => { closeContextMenu(); item.action(); };
    }
    menu.appendChild(btn);
  }
}

export function showContextMenu(x, y, items) {
  closeContextMenu();
  // 新菜单即将出现：立即清掉仍在播放收起动画的旧菜单，避免重叠
  document.querySelectorAll('#context-menu.closing').forEach(e => e.remove());
  const menu = document.createElement('div');
  menu.id = 'context-menu';
  menu.className = 'context-menu';
  fillMenu(menu, items);
  document.body.appendChild(menu);
  placeMenu(menu, x, y);
}

// 点菜单外关闭：放行 .cm-sub 子菜单（其 id 挂在父层上，closest('#context-menu') 找不到它）
window.addEventListener('pointerdown', (e) => {
  const t = e.target;
  if (t instanceof Element && (t.closest('#context-menu') || t.closest('.cm-sub') || t.closest('.kf-editor'))) return;
  closeContextMenu();
});

// —— 重命名 ——

export function startRename(el, onCommit, onCancel) {
  const input = document.createElement('input');
  input.type = 'text';
  input.value = el.textContent;
  input.className = 'rename-input';
  el.replaceWith(input);
  syncRenameWidth(input);
  input.addEventListener('input', () => syncRenameWidth(input));
  input.focus();
  input.select();
  let done = false;
  const commit = () => { if (done) return; done = true; onCommit(input.value); };
  const cancel = () => { if (done) return; done = true; onCancel(); };
  input.addEventListener('blur', commit);
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') commit();
    else if (e.key === 'Escape') cancel();
  });
}

// 让重命名输入框宽度随内容变化（保留左右各 5px padding + 各 1px border）
let renameMeasureCtx = null;
function syncRenameWidth(input) {
  if (!renameMeasureCtx) renameMeasureCtx = document.createElement('canvas').getContext('2d');
  renameMeasureCtx.font = getComputedStyle(input).font;
  const text = input.value || 'M';
  const contentW = Math.max(1, renameMeasureCtx.measureText(text).width);
  input.style.width = Math.ceil(contentW + 12) + 'px';   // 12 = 5*2 padding + 1*2 border
}

// —— 数据查询 ——

// 目标分量值（id 可为 'p0' | 'g:g0' | 't:txt1' | 'f:fx0' | 'c:cam1' | 'a:aud1'）
export function targetComponentValue(id, prop, comp, T) {
  const pr = compPr(prop, comp);
  if (id.startsWith('g:') || id.startsWith('t:') || id.startsWith('f:') || id.startsWith('a:')) {
    const base = baseValueFor(id, prop, comp);
    const tr = findTrackByPr(pr, id);
    if (!tr || tr.kf.length === 0) return base;
    return tr.m === 'op' ? base + trackValueAt(tr, T, 0) : trackValueAt(tr, T, base);
  }
  if (id.startsWith('c:')) {
    return cameraValueAt(id.slice(2), prop, comp, T);
  }
  const p = getParticle(id);
  return p ? componentValueAt(p, prop, comp, T) : 0;
}

// owner 键（'g:名' | 't:id'）的成员 id 列表
function ownerMembers(okey) {
  if (okey.startsWith('g:')) return (state.groups[okey.slice(2)] || []).slice();
  if (okey.startsWith('t:')) {
    const tx = state.texts.find(x => x.id === okey.slice(2));
    const ids = [];
    if (tx) for (const c of tx.chars || []) for (const id of c.particles || []) ids.push(id);
    return ids;
  }
  return [];
}

// owner 键的基础值（质心）：组与文字共用（rot/spin/center=0、scl=1、其余取成员平均）
export function ownerCentroidValue(okey, prop) {
  if (prop === 'rot' || prop === 'spin' || prop === 'center') return [0, 0, 0];
  if (prop === 'scl') return [1, 1, 1]; // owner 缩放基准为 1（整体位置缩放，与粒子大小无关）
  const members = ownerMembers(okey).map(getParticle).filter(Boolean);
  if (members.length === 0) return zeroArray(prop);
  const sum = zeroArray(prop);
  for (const m of members) {
    const v = baseValue(m, prop);
    for (let i = 0; i < sum.length; i++) sum[i] += v[i];
  }
  return sum.map(v => r3(v / members.length));
}

export function groupCentroidValue(name, prop) { return ownerCentroidValue('g:' + name, prop); }

// owner 键当前时刻质心（含轨道求值）
export function ownerCurrentCentroid(okey, prop) {
  const members = ownerMembers(okey).map(getParticle).filter(Boolean);
  if (members.length === 0) return zeroArray(prop);
  const sum = zeroArray(prop);
  for (const m of members) {
    const v = particleValueAt(m, prop, state.time);
    for (let i = 0; i < sum.length; i++) sum[i] += v[i];
  }
  return sum.map(v => r3(v / members.length));
}

export function groupCurrentCentroid(name, prop) { return ownerCurrentCentroid('g:' + name, prop); }

// —— 关键帧编辑弹窗（底部时间轴 lane 复用） ——

export function drawDiamond(ctx, x, y, r, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + r, y);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - r, y);
  ctx.closePath();
  ctx.fill();
}

let keyframeEditorBox = null;
let keyframeEditorInputs = null;

function closeKeyframeEditor(immediate) {
  keyframeEditorBox = null;
  keyframeEditorInputs = null;
  document.removeEventListener('pointerdown', onKfDocPointerDown);
  const b = document.getElementById('kf-editor-pop');
  if (!b) return;
  if (immediate || b.classList.contains('closing')) { b.remove(); return; }
  b.classList.add('closing');
  b.addEventListener('animationend', () => b.remove(), { once: true });
}

function onKfDocPointerDown(e) {
  if (keyframeEditorBox && !e.target.closest('#kf-editor-pop') && !e.target.closest('#easing-editor')) closeKeyframeEditor();
}

export function openKeyframeEditor(canvas, id, pr, ms, clientX, clientY) {
  const tr = findTrackByPr(pr, id);
  const kf = tr && tr.kf.find(k => k[0] === ms);
  if (!kf) return;
  const [prop, comp] = splitCompPr(pr);
  closeContextMenu();
  closeKeyframeEditor(true);
  openKeyframeEditorCommon({
    title: tf('tree.editKf', t('prop.' + prop), COMP_LABELS[comp]),
    kfArr: tr.kf, kf, clientX, clientY,
    onCommit: () => rebuildPoints(),
    onCancel: () => rebuildPoints(),
    positionFallback: (box) => {
      // 悬浮定位：水平对准关键帧菱形，垂直在其下方
      const rect = canvas.getBoundingClientRect();
      const kfX = rect.left + (ms - compTimelineViewStart) * TL_PX_PER_MS;
      box.style.left = Math.min(Math.max(8, kfX), window.innerWidth - box.offsetWidth - 8) + 'px';
      const top = rect.bottom + 6;
      box.style.top = (top + box.offsetHeight > window.innerHeight - 8 ? Math.max(8, rect.top - box.offsetHeight - 6) : top) + 'px';
    },
  });
}

/** 函数对象变量的关键帧编辑弹窗（变量关键帧存储在 fx.vars[name].kf，不走粒子轨道）。 */
export function openVarKeyframeEditor(canvas, fx, name, ms, clientX, clientY) {
  const v = fx && fx.vars && fx.vars[name];
  const kfArr = v && v.kf ? v.kf : [];
  const kf = kfArr.find(k => k[0] === ms);
  if (!kf) return;
  closeContextMenu();
  closeKeyframeEditor(true);
  openKeyframeEditorCommon({
    title: tf('tree.editVarKf', name),
    kfArr, kf, clientX, clientY,
    onCommit: () => commitFunctionRebuild(fx),
    onCancel: () => commitFunctionRebuild(fx),
  });
}

// 关键帧编辑弹窗的共用 DOM 构建（openKeyframeEditor / openVarKeyframeEditor 复用）。
// 差异点：标题、提交/取消后的动作、无 clientX/clientY 时的悬浮定位（positionFallback，可省略）。
function openKeyframeEditorCommon({ title, kfArr, kf, clientX, clientY, onCommit, onCancel, positionFallback }) {
  const orig = [kf[0], kf[1], kf[2]];

  const box = document.createElement('div');
  box.id = 'kf-editor-pop';
  box.className = 'kf-editor';
  const titleEl = document.createElement('div');
  titleEl.className = 'ke-title';
  titleEl.textContent = title;
  box.appendChild(titleEl);

  const mkLabel = (text) => { const s = document.createElement('span'); s.className = 'ke-label'; s.textContent = text; return s; };

  const tRow = document.createElement('div');
  tRow.className = 'row';
  tRow.appendChild(mkLabel(t('tree.time')));
  const tIn = document.createElement('input');
  tIn.type = 'number'; tIn.min = '0'; tIn.value = kf[0];
  tRow.appendChild(tIn);
  box.appendChild(tRow);

  const vRow = document.createElement('div');
  vRow.className = 'row';
  vRow.appendChild(mkLabel(t('tree.value')));
  const vIn = document.createElement('input');
  vIn.type = 'number'; vIn.step = '0.01'; vIn.value = r3(kf[1]);
  vRow.appendChild(vIn);
  box.appendChild(vRow);

  const eRow = document.createElement('div');
  eRow.className = 'row';
  eRow.appendChild(mkLabel(t('tree.easingLabel')));
  const easeBtn = makeEasingBtn(kf[2], (nv) => { kf[2] = nv; easeBtn.innerHTML = easingCurveSVG(nv); });
  eRow.appendChild(easeBtn);
  box.appendChild(eRow);

  const btnRow = document.createElement('div');
  btnRow.className = 'ke-btns';
  const okBtn = document.createElement('button');
  okBtn.textContent = t('common.ok');
  okBtn.onclick = () => {
    pushUndo();
    kf[0] = Math.max(0, parseInt(tIn.value) || 0);
    kf[1] = parseFloat(vIn.value) || 0;
    kfArr.sort((a, b) => a[0] - b[0]);
    closeKeyframeEditor();
    onCommit();
  };
  const cancelBtn = document.createElement('button');
  cancelBtn.textContent = t('common.cancel');
  cancelBtn.onclick = () => {
    kf[0] = orig[0]; kf[1] = orig[1]; kf[2] = orig[2];
    closeKeyframeEditor();
    onCancel();
  };
  btnRow.appendChild(okBtn); btnRow.appendChild(cancelBtn);
  box.appendChild(btnRow);

  document.body.appendChild(box);

  if (clientX != null && clientY != null) {
    // 在鼠标右下弹出，避免与关键帧/播放头重叠
    box.style.left = Math.min(Math.max(8, clientX + 8), window.innerWidth - box.offsetWidth - 8) + 'px';
    box.style.top = Math.min(Math.max(8, clientY + 8), window.innerHeight - box.offsetHeight - 8) + 'px';
  } else if (positionFallback) {
    positionFallback(box);
  }

  keyframeEditorInputs = { tIn, vIn, kf };
  keyframeEditorBox = box;
  setTimeout(() => document.addEventListener('pointerdown', onKfDocPointerDown), 0);
}

export function removeVarKeyframe(fx, name, ms) {
  const v = fx && fx.vars && fx.vars[name];
  if (!v || !Array.isArray(v.kf)) return;
  pushUndo();
  v.kf = v.kf.filter(k => k[0] !== ms);
  commitFunctionRebuild(fx);
}

// —— 效果属性关键帧编辑弹窗（时间轴菱形右键「编辑」）——
// 与普通轨道关键帧同款：时间 / 值 / 缓动曲线；emit.color 的 kf 值是 [r,g,b]，拆成三格。
// kf 元组第三位缓动缺省（undefined）= 线性，用户在弹窗里选曲线后写进 kf[2]。
export function openEffKeyframeEditor(canvas, row, ms, clientX, clientY, onCommit) {
  const owner = row && row.obj;
  const target = row && row.target;
  const tr = owner && owner.tracks && owner.tracks[target];
  const kf = tr && Array.isArray(tr.kf) && tr.kf.find(k => k[0] === ms);
  if (!kf) return;
  closeContextMenu();
  closeKeyframeEditor(true);
  // 缓动缺省保持 undefined（线性）；不要补 EASING_NONE：那会保持上一帧的值，整段插值停在左端点、
  // 到下一帧才跳变，且缓动弹窗以 none 打开时贝塞尔输入与画布拖拽全被禁用
  const orig = [kf[0], kf[1], kf[2]];
  const isColor = Array.isArray(kf[1]);
  const colorVal = isColor ? [kf[1][0], kf[1][1], kf[1][2]] : [0, 0, 0];

  const box = document.createElement('div');
  box.id = 'kf-editor-pop';
  box.className = 'kf-editor';
  const titleEl = document.createElement('div');
  titleEl.className = 'ke-title';
  titleEl.textContent = effTrackLabel(owner, target) || t('tree.edit');
  box.appendChild(titleEl);

  const mkLabel = (text) => { const s = document.createElement('span'); s.className = 'ke-label'; s.textContent = text; return s; };

  const tRow = document.createElement('div');
  tRow.className = 'row';
  tRow.appendChild(mkLabel(t('tree.time')));
  const tIn = document.createElement('input');
  tIn.type = 'number'; tIn.min = '0'; tIn.value = kf[0];
  tRow.appendChild(tIn);
  box.appendChild(tRow);

  const vIn = [];
  const vRow = document.createElement('div');
  vRow.className = 'row';
  vRow.appendChild(mkLabel(t('tree.value')));
  if (isColor) {
    const labels = ['R', 'G', 'B'];
    for (let i = 0; i < 3; i++) {
      const seg = document.createElement('div');
      seg.className = 'vec3-seg';
      const lab = document.createElement('span');
      lab.textContent = labels[i];
      seg.appendChild(lab);
      const inp = document.createElement('input');
      inp.type = 'number'; inp.step = '0.01'; inp.min = '0'; inp.max = '1';
      inp.value = r3(colorVal[i]);
      seg.appendChild(inp);
      vRow.appendChild(seg);
      vIn.push(inp);
    }
    vRow.classList.add('vec3');
  } else {
    const inp = document.createElement('input');
    inp.type = 'number'; inp.step = '0.01'; inp.value = r3(kf[1]);
    vRow.appendChild(inp);
    vIn.push(inp);
  }
  box.appendChild(vRow);

  const eRow = document.createElement('div');
  eRow.className = 'row';
  eRow.appendChild(mkLabel(t('tree.easingLabel')));
  const easeBtn = makeEasingBtn(kf[2], (nv) => { kf[2] = nv; easeBtn.innerHTML = easingCurveSVG(nv); });
  eRow.appendChild(easeBtn);
  box.appendChild(eRow);

  const btnRow = document.createElement('div');
  btnRow.className = 'ke-btns';
  const okBtn = document.createElement('button');
  okBtn.textContent = t('common.ok');
  okBtn.onclick = () => {
    pushUndo();
    // 时刻与面板/轨道写入同一套 50ms 取整：不取整会留下与拖拽/打帧相差 1–49ms 的帧
    kf[0] = quantizePreviewTime(parseInt(tIn.value) || 0);
    if (isColor) {
      kf[1] = vIn.map((inp) => Math.min(1, Math.max(0, parseFloat(inp.value) || 0)));
    } else {
      kf[1] = parseFloat(vIn[0].value) || 0;
    }
    tr.kf.sort((a, b) => a[0] - b[0]);
    closeKeyframeEditor();
    if (typeof onCommit === 'function') onCommit();
  };
  const cancelBtn = document.createElement('button');
  cancelBtn.textContent = t('common.cancel');
  cancelBtn.onclick = () => {
    kf[0] = orig[0]; kf[1] = orig[1]; kf[2] = orig[2];
    closeKeyframeEditor();
    if (typeof onCommit === 'function') onCommit();
  };
  btnRow.appendChild(okBtn); btnRow.appendChild(cancelBtn);
  box.appendChild(btnRow);

  document.body.appendChild(box);
  if (clientX != null && clientY != null) {
    box.style.left = Math.min(Math.max(8, clientX + 8), window.innerWidth - box.offsetWidth - 8) + 'px';
    box.style.top = Math.min(Math.max(8, clientY + 8), window.innerHeight - box.offsetHeight - 8) + 'px';
  }
  keyframeEditorInputs = { tIn, vIn, kf };
  keyframeEditorBox = box;
  setTimeout(() => document.addEventListener('pointerdown', onKfDocPointerDown), 0);
}
