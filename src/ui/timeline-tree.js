// 底部时间轴左侧标签轨（与 #tl-layers-canvas 的 lane 行一一对应）。HTML 只渲染标签/三角形/输入/加帧按钮，
// 菱形/播放头/刻度由 timeline-layers.js 画在 canvas；tlTreeState.expanded 是展开状态唯一来源，tlTreeFlatRows() 给 canvas 输出一致的扁平行。

import '../../css/layer-commands.css';
import { clearKeyframeSelection, drawTimelineLayers, refreshAllPanelsLight } from './timeline-layers.js';
import { refreshUVPanel } from './texture-editor.js';
import { ensurePanelOpen } from './workspace.js';
import { exportEffectFile } from '../project/io.js';
import { t, tf, LANG } from '../i18n/i18n.js';
import { hasTouch, addLongPress } from '../app/device.js';
import {
  state, setDirty, propComps, COMP_LABELS, enabledPropsOf, setPropEnabled,
  getParticle, getCamera, plainParticleCache, trackInputValue, trackStoredValue,
} from '../state/constants.js';
import { getTextObject } from '../objects/text-objects.js';
import { renameTextObjectDirect, deleteTextObjectUI } from './text-tool.js';
import { reducedMotion } from './motion.js';
import { renameAudioAssetDirect, deleteAudioAssetUI } from './audio-tool.js';
import {
  editComponentValue, addComponentKeyframe, renameGroup, renameParticle,
  removeGroupAndTracks, removePropTracks, propHasKeyframes,
} from '../objects/edit.js';
import { targetComponentValue, startRename, showContextMenu, deleteGroup } from './object-tree.js';
import { showAddMenu } from './add-menu.js';
import { pushUndo, beginContinuous, endContinuous } from '../state/undo.js';
import { getSoloLayer, setSoloLayer } from '../state/solo-layer.js';
import { modalAlert, modalConfirm, modalPrompt } from './ui.js';
import { rebuildPoints } from '../objects/animation.js';
import { refreshPropPanel } from './fx-panel.js';
import { camTrackId, unlockCamera } from '../objects/cameras.js';
import { refreshCameraTabs, refreshEffectPreview, updateAnimationDuration } from '../main.js';
import { updateGizmo } from '../viewport/gizmo.js';
import { getRowH } from './row-scale.js';
import { selectEffect, renameEffect, duplicateEffect, removeEffect } from '../effects/effect-actions.js';
import { MAX_LAYERS } from '../effects/effect-model.js';
import { duplicateLayer, addEmitterLayer, addScriptLayer, removeLayer, moveLayer, toggleLayer } from '../effects/effect-layers.js';
import { effTrackRemove, layerTrackTargets, effectTrackTargets } from '../effects/effect-kf.js';
import { activeLightFields } from '../script/particle-light.js';
import { refreshEffectPanel } from './effect-panel.js';
import { audioOwnerId, audioPropDef, isAudioProp } from '../objects/audio-props.js';
import { audioBpmText } from '../objects/audio-assets.js';

// 行高由 ui/row-scale.js 统一管理（Ctrl+滚轮缩放；桌面默认 28，触屏默认 32），
// 标签轨与右侧 lane 画布共用同一个值，避免两边错位。
export let TL_TREE_ROW_H = getRowH();
export function updateTLTreeRowH() {
  TL_TREE_ROW_H = getRowH();
}
export const tlTreeState = { expanded: new Set() };
let tlTreeAnchor = null; // Shift 连续选择锚点（粒子 id 或组名/函数对象 key）
let lastLongPressAt = 0; // 触屏长按刚弹出菜单的时刻（用于忽略随后可能派发的 contextmenu）

let lastSig = null;
let eventsBound = false;

// —— 小工具 ——

function el(tag, cls) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  return node;
}

function fmtNum(v) {
  if (typeof v !== 'number' || !isFinite(v)) return '0';
  return String(Math.round(v * 100) / 100);
}

function makeArrow(key, expanded) {
  const arrow = el('span', 'tt-arrow');
  arrow.textContent = expanded ? '▾' : '▸';
  arrow.dataset.key = key;
  return arrow;
}

function makeSpacer() {
  return el('span', 'tt-arrow tt-arrow-spacer');
}

// 重命名后迁移展开状态键（'g:old'、'g:old|@members'、'p:old|pos|x' 等 → 新键）。
function migrateExpandedKeys(oldKey, newKey) {
  const next = new Set();
  for (const k of tlTreeState.expanded) {
    if (k === oldKey) next.add(newKey);
    else if (k.startsWith(oldKey + '|')) next.add(newKey + k.slice(oldKey.length));
    else next.add(k);
  }
  tlTreeState.expanded = next;
}

function toggleKey(key) {
  if (tlTreeState.expanded.has(key)) tlTreeState.expanded.delete(key);
  else tlTreeState.expanded.add(key);
  refreshTimelineTree();
  // 轨道与菱形共用同一张画布，一起过渡，保持命中坐标一致。
  const body = document.querySelector('#pane-timeline .tl-body');
  if (body && !reducedMotion()) {
    body.animate([{ opacity: 0.66 }, { opacity: 1 }], { duration: 120, easing: 'ease-out' });
  }
}

/** 保证某行展开（效果建轨后展开效果行，让新轨道行立刻可见） */
export function ensureExpanded(key) {
  if (!tlTreeState.expanded.has(key)) {
    tlTreeState.expanded.add(key);
    refreshTimelineTree(true);
  }
}

// 切换自转空间（world/local）。id 为 'g:组名'。
function toggleSpinSpace(id) {
  pushUndo();
  if (id.startsWith('g:')) {
    const gname = id.slice(2);
    state.groupSpinSpace[gname] = state.groupSpinSpace[gname] === 'world' ? 'local' : 'world';
  }
  rebuildPoints();
  refreshTimelineTree(true);
}

// 切换公转空间（world/local）。id 为 'g:组名' | 'c:camId'。
function toggleRotSpace(id) {
  pushUndo();
  if (id.startsWith('g:')) {
    const gname = id.slice(2);
    state.groupRotSpace[gname] = state.groupRotSpace[gname] === 'world' ? 'local' : 'world';
  } else if (id.startsWith('c:')) {
    const cam = getCamera(id.slice(2));
    if (cam) cam.rotSpace = cam.rotSpace === 'world' ? 'local' : 'world';
  }
  rebuildPoints();
  refreshTimelineTree(true);
}

// 字符串哈希（结构签名用，避免超大成员列表 join 成巨型字符串）
function hashStr(s, h) {
  h = h | 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return h;
}

function visibleLightTrack(layer, target) {
  return !target.startsWith('lightShape.') || activeLightFields(layer.emit?.lightShape).some(f => target === 'lightShape.' + f.key);
}

// 结构签名：对象/成员/变量/展开状态/语言变化时重建 HTML；数值与时间变化只走 drawTimelineTree。
function structureSignature() {
  const parts = [];
  parts.push('L:' + LANG);
  // 只跟踪会改变行结构的字段。移动同一轨道的帧或拖动效果块时保留行和输入焦点。
  for (const fx of state.effects || []) {
    let trH = 0;
    for (const target of Object.keys(fx.tracks || {})) {
      if (fx.tracks[target]?.kf?.length) trH = hashStr('effect:' + target + ':' + fx.tracks[target].kf.length, trH);
    }
    let layerH = 0;
    (fx.layers || []).forEach((ly, li) => {
      layerH = hashStr(li + ':' + (ly.name || '') + ':' + (ly.kind || ''), layerH);
      for (const target of Object.keys(ly.tracks || {})) {
        const tr = ly.tracks[target];
        if (!tr || !Array.isArray(tr.kf) || tr.kf.length === 0) continue;
        if (!visibleLightTrack(ly, target)) continue;
        trH = hashStr(li + ':' + target + ':' + tr.kf.length, trH);
      }
    });
    parts.push('E:' + fx.id + ':' + hashStr(fx.name || '', 0) + ':' + trH + ':' + layerH);
  }
  const groupedIds = new Set();
  for (const members of Object.values(state.groups)) for (const id of members) groupedIds.add(id);
  const loose = plainParticleCache.filter(p => !groupedIds.has(p.id));
  let looseH = loose.length;
  for (const p of loose) looseH = hashStr(p.id, looseH);
  parts.push('P:' + looseH);
  for (const [name, members] of Object.entries(state.groups)) {
    let h = members.length;
    if (tlTreeState.expanded.has('g:' + name + '|@members')) {
      for (const id of members) h = hashStr(id, h);
    }
    parts.push('G:' + name + ':' + h);
    parts.push('GS:' + name + ':' + ((state.groupSpinSpace && state.groupSpinSpace[name] === 'world') ? 'world' : 'local'));
    parts.push('GR:' + name + ':' + ((state.groupRotSpace && state.groupRotSpace[name] === 'world') ? 'world' : 'local'));
  }
  for (const cam of state.cameras) {
    parts.push('C:' + cam.id + ':' + hashStr(cam.name || '', 0));
    parts.push('CR:' + cam.id + ':' + (cam.rotSpace === 'world' ? 'world' : 'local'));
  }
  for (const tx of state.texts) {
    parts.push('T:' + tx.id + ':' + hashStr(tx.name || '', 0) + ':' + hashStr(tx.text || '', 0));
    parts.push('TE:' + tx.id + ':' + enabledPropsOf('t:' + tx.id).join(','));
  }
  for (const a of state.audios) {
    const akey = audioOwnerId(a.id);
    parts.push('A:' + a.id + ':' + hashStr(a.name || '', 0) + ':' + enabledPropsOf(akey).join(','));
  }
  // 下拉时间轴启用集参与结构签名（菱形开关/面板操作后重建）
  const enKeys = Object.keys(state.tlEnabled).sort();
  let enH = enKeys.length;
  for (const k of enKeys) enH = hashStr(k + ':' + state.tlEnabled[k].join(','), enH);
  parts.push('E:' + enH);
  parts.push('X:' + [...tlTreeState.expanded].sort().join('|'));
  return parts.join(';');
}

// —— 扁平行列表（HTML 与 canvas lane 的唯一行模型） ——

function pushPropRows(rows, id, prop, depth, readOnly) {
  const key = id + '|' + prop;
  const expanded = tlTreeState.expanded.has(key);
  rows.push({ key, kind: 'prop', id, prop, readOnly, expanded, depth });
  if (expanded) {
    for (const comp of propComps(id, prop)) {
      rows.push({ key: key + '|' + comp, kind: 'comp', id, prop, comp, readOnly, depth: depth + 1 });
    }
  }
}

export function tlTreeFlatRows() {
  const rows = [];

  // 效果行：每条效果一行，块画在 lane 画布对应行；展开显示效果级轨道，再按层显示各层及其轨道
  for (const fx of state.effects || []) {
    const ekey = 'eff:' + fx.id;
    const eexpanded = tlTreeState.expanded.has(ekey);
    rows.push({ key: ekey, kind: 'effect', fx, depth: 0, expanded: eexpanded });
    if (!eexpanded) continue;
    // 效果级轨道（中心点动画）
    for (const target of Object.keys(fx.tracks || {})) {
      const tr = fx.tracks[target];
      if (!tr || !Array.isArray(tr.kf) || tr.kf.length === 0) continue;
      rows.push({ key: 'effkf:' + fx.id + '::' + target, kind: 'effkf', fx, obj: fx, target, ownerKind: 'effect', depth: 1 });
    }
    // 层：上下级关系（效果 → 层 → 该层的轨道）
    (fx.layers || []).forEach((layer, li) => {
      const lkey = `eff:${fx.id}:layer:${li}`;
      const lexpanded = tlTreeState.expanded.has(lkey);
      rows.push({ key: lkey, kind: 'layer', fx, layer, layerIndex: li, depth: 1, expanded: lexpanded });
      if (!lexpanded) return;
      for (const target of Object.keys(layer.tracks || {})) {
        const tr = layer.tracks[target];
        if (!tr || !Array.isArray(tr.kf) || tr.kf.length === 0) continue;
        if (!visibleLightTrack(layer, target)) continue;
        rows.push({ key: 'effkf:' + fx.id + ':' + li + ':' + target, kind: 'effkf', fx, obj: layer, layerIndex: li, target, ownerKind: 'layer', depth: 2 });
      }
    });
  }

  // 未成组、非派生、不属于文字对象的独立粒子（左侧列表已移除，这里是它们唯一入口）
  const groupedIds = new Set();
  for (const members of Object.values(state.groups)) for (const id of members) groupedIds.add(id);
  const textIds = new Set();
  for (const tx of state.texts) for (const c of tx.chars || []) for (const id of c.particles || []) textIds.add(id);
  for (const p of plainParticleCache) {
    if (groupedIds.has(p.id) || textIds.has(p.id)) continue;
    const pkey = 'p:' + p.id;
    const pexpanded = tlTreeState.expanded.has(pkey);
    rows.push({ key: pkey, kind: 'particle', p, expanded: pexpanded, depth: 0 });
    if (pexpanded) {
      for (const prop of enabledPropsOf(p.id)) pushPropRows(rows, p.id, prop, 1, false);
    }
  }

  for (const name of Object.keys(state.groups)) {
    const members = state.groups[name] || [];
    const gkey = 'g:' + name;
    const gexpanded = tlTreeState.expanded.has(gkey);
    rows.push({ key: gkey, kind: 'group', name, members, expanded: gexpanded, depth: 0 });
    if (!gexpanded) continue;

    // 组的下拉只列被菱形启用的属性轨道（默认空）
    for (const prop of enabledPropsOf(gkey)) pushPropRows(rows, gkey, prop, 1, false);

    const mkey = gkey + '|@members';
    const mexpanded = tlTreeState.expanded.has(mkey);
    rows.push({ key: mkey, kind: 'members', name, count: members.length, expanded: mexpanded, depth: 1 });
    if (!mexpanded) continue;

    for (const id of members) {
      const p = getParticle(id);
      if (!p) continue;
      const pkey = 'p:' + p.id;
      const pexpanded = tlTreeState.expanded.has(pkey);
      rows.push({ key: pkey, kind: 'particle', p, expanded: pexpanded, depth: 2 });
      if (pexpanded) {
        for (const prop of enabledPropsOf(p.id)) pushPropRows(rows, p.id, prop, 3, false);
      }
    }
  }

  // 摄像机：顶层对象，展开后显示被启用的属性行
  for (const cam of state.cameras) {
    const cid = camTrackId(cam.id);
    const ckey = cid;
    const cexpanded = tlTreeState.expanded.has(ckey);
    rows.push({ key: ckey, kind: 'camera', cam, expanded: cexpanded, depth: 0 });
    if (!cexpanded) continue;
    for (const prop of enabledPropsOf(ckey)) pushPropRows(rows, cid, prop, 1, false);
  }

  // 文字对象：顶层资产行（粒子归文字对象管理，不单独列出）；展开显示被启用的属性轨道
  for (const tx of state.texts) {
    const tkey = 't:' + tx.id;
    const texpanded = tlTreeState.expanded.has(tkey);
    rows.push({ key: tkey, kind: 'text', txt: tx, expanded: texpanded, depth: 0 });
    if (texpanded) {
      for (const prop of enabledPropsOf(tkey)) pushPropRows(rows, tkey, prop, 1, false);
    }
  }

  // 音频对象：顶层行（波形在 lane 画布上）；展开显示被启用的播放属性轨道（音量/倍速/声像/淡入淡出）
  for (const a of state.audios) {
    const akey = audioOwnerId(a.id);
    const aexpanded = tlTreeState.expanded.has(akey);
    rows.push({ key: akey, kind: 'audio', a, expanded: aexpanded, depth: 0 });
    if (!aexpanded) continue;
    for (const prop of enabledPropsOf(akey)) pushPropRows(rows, akey, prop, 1, false);
  }

  return rows;
}

// —— HTML 行渲染 ——

function layerCommand(name, label) {
  const button = el('button', 'tt-layer-command tt-layer-' + name);
  button.type = 'button';
  button.dataset.layerCommand = name;
  button.setAttribute('aria-label', label);
  return button;
}

function renderFlatRow(row) {
  const div = el('div', 'tt-row tt-' + row.kind);
  div.style.height = TL_TREE_ROW_H + 'px';
  div.style.paddingLeft = (4 + (row.depth || 0) * 12) + 'px';
  div.dataset.tlkey = row.key;
  const expanded = !!row.expanded;

  switch (row.kind) {
    case 'effect': {
      div.dataset.selkind = 'effect';
      div.dataset.effectId = row.fx.id;
      if (state.selectedEffectId === row.fx.id && state.selectedLayerIndex === -1) div.classList.add('selected');
      div.appendChild(makeArrow(row.key, expanded));
      const label = el('span', 'tt-label');
      label.textContent = row.fx.name;
      label.title = row.fx.name;
      div.appendChild(label);
      break;
    }
    case 'layer': {
      div.dataset.selkind = 'layer';
      div.dataset.effectId = row.fx.id;
      div.dataset.layerIndex = String(row.layerIndex);
      if (state.selectedEffectId === row.fx.id && state.selectedLayerIndex === row.layerIndex) div.classList.add('selected');
      div.appendChild(makeArrow(row.key, expanded));
      const script = row.layer.kind === 'script';
      const icon = el('span', 'tt-layer-kind');
      icon.textContent = script ? '</>' : '✦';
      icon.title = script ? t('eff.layer.addScript') : t('eff.layer.add');
      div.appendChild(icon);
      const label = el('span', 'tt-label');
      label.textContent = row.layer.name || (t('flow.inspectorLayer') + ' ' + (row.layerIndex + 1));
      label.title = row.layer.name || label.textContent;
      div.appendChild(label);
      const commands = el('div', 'tt-layer-commands');
      const visibility = layerCommand('visibility', t('eff.layer.enable'));
      const solo = layerCommand('solo', t('eff.layer.solo'));
      const mark = el('span');
      mark.textContent = '◎';
      mark.setAttribute('aria-hidden', 'true');
      solo.appendChild(mark);
      commands.append(visibility, solo);
      div.appendChild(commands);
      break;
    }
    case 'group': {
      div.dataset.selkind = 'group';
      div.dataset.gname = row.name;
      if (state.selectedGroup === row.name) div.classList.add('selected');
      div.appendChild(makeArrow(row.key, expanded));
      const label = el('span', 'tt-label');
      label.textContent = row.name;
      label.title = row.name;
      const count = el('span', 'tt-count');
      count.textContent = tf('tree.memberCount', row.members.length);
      div.appendChild(label);
      div.appendChild(count);
      break;
    }
    case 'particle': {
      div.dataset.selkind = 'particle';
      div.dataset.pid = row.p.id;
      if (state.selected.has(row.p.id)) div.classList.add('selected');
      div.appendChild(makeArrow(row.key, expanded));
      const label = el('span', 'tt-label');
      label.textContent = row.p.id;
      label.title = row.p.id;
      div.appendChild(label);
      break;
    }
    case 'members': {
      div.appendChild(makeArrow(row.key, expanded));
      const label = el('span', 'tt-sub-label');
      label.textContent = tf('tree.particleListCount', row.count);
      div.appendChild(label);
      break;
    }
    case 'camera': {
      div.dataset.selkind = 'camera';
      div.dataset.camid = row.cam.id;
      if (state.selectedCamera === row.cam.id) div.classList.add('selected');
      div.appendChild(makeArrow(row.key, expanded));
      const icon = el('span', 'tt-cam-icon');
      icon.textContent = '🎥';
      div.appendChild(icon);
      const label = el('span', 'tt-label');
      label.textContent = row.cam.name;
      label.title = row.cam.name;
      div.appendChild(label);
      break;
    }
    case 'text': {
      div.dataset.selkind = 'text';
      div.dataset.txtid = row.txt.id;
      if (state.selectedText === row.txt.id) div.classList.add('selected');
      div.appendChild(makeArrow(row.key, expanded));
      const icon = el('span', 'tt-text-icon');
      icon.textContent = 'T';
      div.appendChild(icon);
      const label = el('span', 'tt-label');
      label.textContent = row.txt.name;
      label.title = row.txt.text ? row.txt.name + '\n' + row.txt.text : row.txt.name;
      div.appendChild(label);
      const count = el('span', 'tt-count');
      count.textContent = tf('tree.charCount', (row.txt.chars || []).length);
      div.appendChild(count);
      break;
    }
    case 'audio': {
      div.dataset.selkind = 'audio';
      div.dataset.audid = row.a.id;
      if (state.selectedAudio === row.a.id) div.classList.add('selected');
      div.appendChild(makeArrow(row.key, expanded));
      const icon = el('span', 'tt-audio-icon');
      icon.textContent = '♪';
      div.appendChild(icon);
      const label = el('span', 'tt-label');
      label.textContent = row.a.name;
      label.title = row.a.name;
      div.appendChild(label);
      const count = el('span', 'tt-count');
      count.textContent = tf('audioObj.rowInfo', ((row.a.durMs || 0) / 1000).toFixed(1), audioBpmText(row.a));
      div.appendChild(count);
      break;
    }
    case 'prop': {
      // 右键菜单靠行上的 owner/prop 查找，不做逐行扫描
      div.dataset.owner = row.id;
      div.dataset.prop = row.prop;
      div.appendChild(makeArrow(row.key, expanded));
      const label = el('span', 'tt-plabel');
      // 摄像机的 rot 行表示「围绕看向目标点公转」，标签用「旋转」；其余对象沿用「公转」
      label.textContent = t((row.prop === 'rot' && row.id.startsWith('c:')) ? 'prop.rotCam' : 'prop.' + row.prop);
      div.appendChild(label);

      // 标量属性行（FOV、音频的音量/倍速/声像/淡入淡出）：单输入框 + 加帧按钮（无 XYZ 三段、无展开分量）
      const comps = propComps(row.id, row.prop);
      if (comps.length === 0) {
        const inp = el('input', 'tt-val tt-cval');
        inp.type = 'number';
        const adef = isAudioProp(row.prop) ? audioPropDef(row.prop) : null;
        if (adef) { inp.step = adef.step; inp.min = String(adef.min); inp.max = String(adef.max); }
        else { inp.step = '1'; inp.min = '1'; inp.max = '179'; }
        inp.dataset.id = row.id;
        inp.dataset.prop = row.prop;
        inp.dataset.comp = '';
        const add = el('button', 'tt-add-kf');
        add.textContent = '◇+';
        add.title = t('tree.addKfHint');
        add.dataset.id = row.id;
        add.dataset.prop = row.prop;
        add.dataset.comp = '';
        if (row.readOnly) { inp.disabled = true; add.disabled = true; }
        div.appendChild(inp);
        div.appendChild(add);
        break;
      }

      // XYZ 行：合并为组合输入框（不显示 XYZ 字样，靠分隔线区分三个属性）
      const vec = el('div', 'vec3');
      comps.forEach((comp) => {
        const seg = el('div', 'vec3-seg');
        const inp = el('input', 'tt-val vec3-input');
        inp.type = 'number';
        inp.step = '0.01';
        inp.dataset.id = row.id;
        inp.dataset.prop = row.prop;
        inp.dataset.comp = String(comp);
        inp.title = COMP_LABELS[comp];
        if (row.readOnly) inp.disabled = true;
        seg.appendChild(inp);
        vec.appendChild(seg);
      });
      div.appendChild(vec);

      // 空间切换按钮（W/L）放在 XYZ 之后：
      // 自转行 → 组；公转行 → 组 + 摄像机（旋转空间，默认 L=local）
      if (row.prop === 'spin' && row.id.startsWith('g:')) {
        const spaceBtn = el('button', 'tt-spin-space');
        spaceBtn.type = 'button';
        const cur = !(state.groupSpinSpace && state.groupSpinSpace[row.id.slice(2)] === 'world');
        spaceBtn.textContent = t(cur ? 'spinSpace.local' : 'spinSpace.world');
        spaceBtn.title = t('spinSpace.hint');
        spaceBtn.dataset.id = row.id;
        div.appendChild(spaceBtn);
      } else if (row.prop === 'rot' && row.id.startsWith('g:')) {
        const spaceBtn = el('button', 'tt-rot-space');
        spaceBtn.type = 'button';
        const cur = !(state.groupRotSpace && state.groupRotSpace[row.id.slice(2)] === 'world');
        spaceBtn.textContent = t(cur ? 'rotSpace.local' : 'rotSpace.world');
        spaceBtn.title = t('rotSpace.hint');
        spaceBtn.dataset.id = row.id;
        div.appendChild(spaceBtn);
      } else if (row.prop === 'rot' && row.id.startsWith('c:')) {
        const cam = getCamera(row.id.slice(2));
        const spaceBtn = el('button', 'tt-rot-space');
        spaceBtn.type = 'button';
        spaceBtn.textContent = t((cam && cam.rotSpace === 'world') ? 'rotSpace.world' : 'rotSpace.local');
        spaceBtn.title = t('rotSpace.hint');
        spaceBtn.dataset.id = row.id;
        div.appendChild(spaceBtn);
      }
      break;
    }
    case 'comp': {
      div.dataset.owner = row.id;
      div.dataset.prop = row.prop;
      div.appendChild(makeSpacer());
      const label = el('span', 'tt-clabel');
      label.textContent = COMP_LABELS[row.comp];
      const inp = el('input', 'tt-val tt-cval');
      inp.type = 'number';
      inp.step = '0.01';
      inp.dataset.id = row.id;
      inp.dataset.prop = row.prop;
      inp.dataset.comp = row.comp;
      if (row.readOnly) inp.disabled = true;
      const add = el('button', 'tt-add-kf');
      add.textContent = '◇+';
      add.title = t('tree.addKfHint');
      add.dataset.id = row.id;
      add.dataset.prop = row.prop;
      add.dataset.comp = row.comp;
      if (row.readOnly) add.disabled = true;
      div.appendChild(label);
      div.appendChild(inp);
      div.appendChild(add);
      break;
    }
    case 'effkf': {
      div.dataset.selkind = 'effkf';
      div.dataset.effectId = row.fx.id;
      div.dataset.ownerKind = row.ownerKind || 'layer';
      if (row.layerIndex != null) div.dataset.layerIndex = String(row.layerIndex);
      div.dataset.target = row.target;
      div.appendChild(makeSpacer());
      const icon = el('span', 'tt-kf-icon');
      icon.textContent = '◆';
      div.appendChild(icon);
      const label = el('span', 'tt-plabel');
      const owner = row.obj;
      const meta = (row.ownerKind === 'effect' ? effectTrackTargets() : layerTrackTargets(owner)).find(x => x.target === row.target);
      const ownerName = row.ownerKind === 'effect' ? (row.fx.name || row.fx.id) : (owner.name || '层');
      label.textContent = ownerName + ' · ' + (meta && meta.raw ? meta.labelKey : t(meta ? meta.labelKey : row.target)) + (meta && meta.paramKey ? '.' + meta.paramKey : '');
      label.title = row.target;
      div.appendChild(label);
      const cnt = el('span', 'tt-count');
      cnt.textContent = String(owner.tracks[row.target].kf.length);
      div.appendChild(cnt);
      break;
    }
  }
  return div;
}

// —— 刷新 / 初始化 ——

// 独显退出和层开关只同步按钮状态，保留焦点和正在改名的行。
export function syncLayerCommands() {
  const root = document.getElementById('tl-tree');
  if (!root) return;
  const soloLayer = getSoloLayer(state);
  const rows = root.querySelectorAll('.tt-layer');
  if (rows.length === 0) return;
  const effectsById = new Map(state.effects.map(fx => [fx.id, fx]));
  for (const row of rows) {
    const layer = effectsById.get(row.dataset.effectId)?.layers[Number(row.dataset.layerIndex)];
    if (!layer) continue;
    const visibility = row.querySelector('.tt-layer-visibility');
    const solo = row.querySelector('.tt-layer-solo');
    const enabled = layer.enabled !== false;
    const soloed = layer === soloLayer;
    row.classList.toggle('tt-layer-disabled', !enabled);
    visibility.setAttribute('aria-pressed', String(enabled));
    visibility.title = enabled ? t('eff.layer.disable') : t('eff.layer.enable');
    solo.setAttribute('aria-pressed', String(soloed));
    solo.title = soloed ? t('eff.layer.exitSolo') : t('eff.layer.solo');
    solo.disabled = !enabled;
  }
}

// 轻刷新：仅更新数值输入框（不重建 DOM、不画 canvas）
export function drawTimelineTree() {
  const root = document.getElementById('tl-tree');
  if (!root) return;
  root.querySelectorAll('input.tt-val').forEach(inp => {
    if (document.activeElement === inp) return; // 编辑中不覆盖
    const id = inp.dataset.id;
    const prop = inp.dataset.prop;
    const comp = inp.dataset.comp;
    const v = targetComponentValue(id, prop, comp, state.time);
    inp.value = prop === 'vel' ? String(trackInputValue(prop, v)) : fmtNum(v);
  });
}

// 结构刷新：仅在对象/展开状态/语言变化时重建 HTML，随后更新数值。
// force=true 时无条件重建（用于行内重命名等需要恢复原始 DOM 的场景）。
export function refreshTimelineTree(force = false) {
  const root = document.getElementById('tl-tree');
  if (!root) return;
  const sig = structureSignature();
  if (force || sig !== lastSig) {
    lastSig = sig;
    const prevScroll = root.scrollTop || 0;
    root.innerHTML = '';
    const rows = tlTreeFlatRows();
    if (rows.length === 0) {
      const hint = el('div', 'tt-empty');
      hint.textContent = t('tree.empty');
      root.appendChild(hint);
    } else {
      for (const row of rows) root.appendChild(renderFlatRow(row));
    }
    root.scrollTop = prevScroll;
  }
  syncLayerCommands();
  drawTimelineTree();
}

export function initTimelineTree() {
  const root = document.getElementById('tl-tree');
  if (!root) return;
  if (!eventsBound) {
    eventsBound = true;
    root.addEventListener('click', onTreeClick);
    root.addEventListener('dblclick', onTreeDblClick);
    root.addEventListener('keydown', (ev) => {
      // 按钮聚焦时，空格激活按钮，交给浏览器处理。
      if ((ev.key === ' ' || ev.key === 'Enter') && ev.target.closest('.tt-layer-command')) ev.stopPropagation();
    });
    root.addEventListener('change', onTreeChange);
    // 行内数值输入与属性面板保持一致：输入即时生效（连续编辑只产生一个撤销点），
    // 否则改完不按回车 / 不失焦就一直不生效，看起来像「改了没反应」。
    root.addEventListener('input', onTreeInput);
    root.addEventListener('contextmenu', onTreeContextMenu);

    // 触屏没有可靠的 dblclick：手动识别双击，复用同一处理逻辑（展开/折叠、双击重命名）。
    if (hasTouch()) {
      let lastTap = null;
      root.addEventListener('pointerup', (ev) => {
        if (ev.pointerType !== 'touch') return;
        if (ev.target.closest('.tt-layer-command')) { lastTap = null; return; }
        const now = Date.now();
        if (lastTap && now - lastTap.t <= 360 && Math.hypot(ev.clientX - lastTap.x, ev.clientY - lastTap.y) <= 14) {
          lastTap = null;
          onTreeDblClick(ev);
        } else {
          lastTap = { t: now, x: ev.clientX, y: ev.clientY };
        }
      });

      // 触屏长按行 = 右键菜单（与右侧 lane 画布同一套识别；鼠标按住左键不触发）；
      // 空白处长按 = 新建菜单，与桌面右键同一套判定
      addLongPress(root, (ev) => {
        if (ev.pointerType === 'mouse' || ev.target.closest('.tt-layer-command')) return;
        const rowEl = ev.target.closest && ev.target.closest('.tt-row');
        if (!rowEl || !openRowContextMenu(rowEl, ev.clientX, ev.clientY)) {
          showAddMenu(ev.clientX, ev.clientY);
        }
        lastLongPressAt = Date.now();
        ev.preventDefault();
      }, { delay: 480, tolerance: 12 });
    }
  }
  refreshTimelineTree();
}

// —— 交互 ——

// 左轨选中统一走这里：所有类型的行共用「单选」约定——任一类型被选中，其余类型的选中全部清空
function clearTreeSelection() {
  clearKeyframeSelection();
  selectEffect(state, null);
}

// 选中文字对象并切到属性页编辑样式（点击行与右键「编辑样式」共用）
function selectTextRow(txtid) {
  const tx = getTextObject(txtid);
  if (!tx) return;
  clearTreeSelection();
  state.selectedText = txtid;
  tlTreeAnchor = { kind: 'text', id: txtid };
  syncSelectionClasses();
  rebuildPoints();
  refreshPropPanel();
  ensurePanelOpen('props');
}

function onTreeClick(ev) {
  const layerCommandButton = ev.target.closest('.tt-layer-command');
  if (layerCommandButton) {
    ev.stopPropagation();
    const row = layerCommandButton.closest('.tt-layer');
    const fx = state.effects.find(effect => effect.id === row.dataset.effectId);
    const li = Number(row.dataset.layerIndex);
    const layer = fx?.layers[li];
    if (!layer) return;
    if (layerCommandButton.dataset.layerCommand === 'visibility') {
      flipLayerEnabled(fx, li);
    } else if (layer.enabled !== false) {
      setSoloLayer(getSoloLayer(state) === layer ? null : layer);
      syncLayerCommands();
      refreshEffectPreview();
    }
    return;
  }
  const arrow = ev.target.closest('.tt-arrow');
  if (arrow && arrow.dataset.key) {
    ev.stopPropagation();
    toggleKey(arrow.dataset.key);
    return;
  }
  const addKf = ev.target.closest('.tt-add-kf');
  if (addKf) {
    const id = addKf.dataset.id;
    const prop = addKf.dataset.prop;
    const comp = addKf.dataset.comp;
    addComponentKeyframe(id, prop, comp);   // 0t 同样可以建帧（过渡起点）
    refreshTimelineTree();
    return;
  }
  const spinSpaceBtn = ev.target.closest('.tt-spin-space');
  if (spinSpaceBtn) {
    ev.stopPropagation();
    toggleSpinSpace(spinSpaceBtn.dataset.id);
    return;
  }
  const rotSpaceBtn = ev.target.closest('.tt-rot-space');
  if (rotSpaceBtn) {
    ev.stopPropagation();
    toggleRotSpace(rotSpaceBtn.dataset.id);
    return;
  }

  // 选中底部列表中的组 / 粒子 / 函数对象；支持 Ctrl 多选与 Shift 连续选择。
  const rowEl = ev.target.closest('.tt-row');
  if (!rowEl) return;
  // 展开/折叠走双击；三角形点击仍即时切换
  const selkind = rowEl.dataset.selkind;
  if (!selkind) return;
  const multi = ev.ctrlKey || ev.metaKey;
  if (selkind === 'particle') {
    const pid = rowEl.dataset.pid;
    if (!pid) return;
    if (ev.shiftKey && tlTreeAnchor && tlTreeAnchor.kind === 'particle') {
      const flat = tlTreeFlatRows();
      const ids = flat.filter(r => r.kind === 'particle').map(r => r.p.id);
      const a = ids.indexOf(tlTreeAnchor.id);
      const b = ids.indexOf(pid);
      if (a >= 0 && b >= 0) {
        clearTreeSelection();
        const lo = Math.min(a, b), hi = Math.max(a, b);
        for (let i = lo; i <= hi; i++) state.selected.add(ids[i]);
      }
    } else if (multi) {
      const previous = new Set(state.selected);
      clearTreeSelection();
      state.selected = previous;
      state.selected.has(pid) ? state.selected.delete(pid) : state.selected.add(pid);
    } else {
      clearTreeSelection();
      state.selected.add(pid);
    }
    ensurePanelOpen('props');
    tlTreeAnchor = { kind: 'particle', id: pid };
    rebuildPoints();
    refreshPropPanel();
    syncSelectionClasses();
    return;
  }
  if (selkind === 'effect' || selkind === 'layer' || selkind === 'effkf') {
    const fx = state.effects.find(item => item.id === rowEl.dataset.effectId);
    if (!fx) return;
    const index = rowEl.dataset.layerIndex != null ? Number(rowEl.dataset.layerIndex) : -1;
    tlTreeAnchor = { kind: selkind, id: fx.id, index };
    focusEffect(fx, index);
    if (selkind === 'effkf' && /^(center|pos|rot)\./.test(rowEl.dataset.target)) ensurePanelOpen('props');
    return;
  }
  if (selkind === 'group') {
    const gname = rowEl.dataset.gname;
    if (!gname) return;
    clearTreeSelection();
    state.selectedGroup = gname;
    ensurePanelOpen('props');
    tlTreeAnchor = { kind: 'group', id: gname };
    rebuildPoints();
    refreshPropPanel();
    syncSelectionClasses();
    return;
  }
  if (selkind === 'camera') {
    const camid = rowEl.dataset.camid;
    if (!camid) return;
    // 点击摄像机行仅选中并展开属性，不切换视角（视角切换走顶部选项卡）
    clearTreeSelection();
    state.selectedCamera = camid;
    ensurePanelOpen('props');
    tlTreeAnchor = { kind: 'camera', id: camid };
    tlTreeState.expanded.add('c:' + camid);
    refreshTimelineTree();
    refreshPropPanel();
    syncSelectionClasses();
    // 选中摄像机后立即刷新 gizmo（旋转工具下在看向目标点显示旋转环）
    updateGizmo();
    return;
  }
  if (selkind === 'text') {
    const txtid = rowEl.dataset.txtid;
    if (!txtid) return;
    selectTextRow(txtid);
  }
  if (selkind === 'audio') {
    const audid = rowEl.dataset.audid;
    if (!audid) return;
    clearTreeSelection();
    state.selectedAudio = audid;
    ensurePanelOpen('props');
    tlTreeAnchor = { kind: 'audio', id: audid };
    tlTreeState.expanded.add(audioOwnerId(audid));   // 展开播放属性轨道
    syncSelectionClasses();
    rebuildPoints();
    refreshTimelineTree();
    refreshPropPanel();
  }
}

// 双击名字标签 → 行内重命名（输入框替换标签，回车确认 / Esc 取消 / 失焦提交）；
// 双击行的其余部分 → 展开/折叠整行（三角形点击仍即时切换）。输入框/按钮双击不触发。
function onTreeDblClick(ev) {
  const rowEl = ev.target.closest('.tt-row');
  if (!rowEl) return;
  // 名字标签双击重命名（事件委托：行 DOM 可能在两次点击之间被重建，委托不受影响）
  const nameLabel = ev.target.closest('.tt-label');
  if (nameLabel) {
    const selkind = rowEl.dataset.selkind;
    if (selkind === 'group' && rowEl.dataset.gname) {
      startRename(nameLabel, (v) => renameGroupUI(rowEl.dataset.gname, v), () => refreshTimelineTree(true));
      return;
    }
    if (selkind === 'particle' && rowEl.dataset.pid) {
      const p = getParticle(rowEl.dataset.pid);
      if (p) {
        startRename(nameLabel, (v) => renameParticleUI(p, v), () => refreshTimelineTree(true));
        return;
      }
    }
    if (selkind === 'layer') {
      const fx = state.effects.find(item => item.id === rowEl.dataset.effectId);
      const layer = fx?.layers[Number(rowEl.dataset.layerIndex)];
      if (layer) startRename(nameLabel, v => renameLayerUI(fx, layer, v), () => refreshTimelineTree(true));
      return;
    }
    if (selkind === 'effect' && rowEl.dataset.effectId) {
      const fx = state.effects.find(e => e && e.id === rowEl.dataset.effectId);
      if (fx) {
        startRename(nameLabel, (v) => renameEffectUI(fx, v), () => refreshTimelineTree(true));
        return;
      }
    }
    if (selkind === 'camera' && rowEl.dataset.camid) {
      const cam = getCamera(rowEl.dataset.camid);
      if (cam) {
        startRename(nameLabel, (v) => renameCameraUI(cam, v), () => refreshTimelineTree(true));
        return;
      }
    }
    if (selkind === 'text' && rowEl.dataset.txtid) {
      const txt = getTextObject(rowEl.dataset.txtid);
      if (txt) {
        startRename(nameLabel, (v) => renameTextObjectDirect(txt, v), () => refreshTimelineTree(true));
        return;
      }
    }
    if (selkind === 'audio' && rowEl.dataset.audid) {
      const a = state.audios.find(x => x.id === rowEl.dataset.audid);
      if (a) {
        startRename(nameLabel, (v) => renameAudioAssetDirect(a, v), () => refreshTimelineTree(true));
        return;
      }
    }
    // 双击没落在标签上时按普通行处理：继续走展开/折叠
  }
  const tlkey = rowEl.dataset.tlkey;
  if (!tlkey) return;
  if (ev.target.closest('input') || ev.target.closest('button') || ev.target.closest('.tt-arrow')) return;
  toggleKey(tlkey);
}

// 轻量同步树的选中高亮，给视口选区变化等跨模块路径调用。
export function syncSelectionClasses() {
  const root = document.getElementById('tl-tree');
  if (!root) return;
  root.querySelectorAll('.tt-particle').forEach(r => {
    r.classList.toggle('selected', state.selected.has(r.dataset.pid));
  });
  root.querySelectorAll('.tt-group').forEach(r => {
    r.classList.toggle('selected', state.selectedGroup === r.dataset.gname);
  });
  root.querySelectorAll('.tt-camera').forEach(r => {
    r.classList.toggle('selected', state.selectedCamera === r.dataset.camid);
  });
  root.querySelectorAll('.tt-text').forEach(r => {
    r.classList.toggle('selected', state.selectedText === r.dataset.txtid);
  });
  root.querySelectorAll('.tt-audio').forEach(r => {
    r.classList.toggle('selected', state.selectedAudio === r.dataset.audid);
  });
  root.querySelectorAll('.tt-effect').forEach(r => {
    r.classList.toggle('selected', state.selectedEffectId === r.dataset.effectId && state.selectedLayerIndex === -1);
  });
  root.querySelectorAll('.tt-layer').forEach(r => {
    r.classList.toggle('selected', state.selectedEffectId === r.dataset.effectId && state.selectedLayerIndex === Number(r.dataset.layerIndex));
  });
}

// —— 行右键菜单（桌面右键 / 触屏长按） ——

// 名称变化后刷新标签轨行 DOM（名称只在这里显示）
function refreshNameViews() {
  refreshTimelineTree(true);
}

// 删除对象后刷新：先重建渲染缓冲（扁平行模型读 plainParticleCache），再刷新标签轨、
// 属性面板与 lane 画布（总时长可能变化）
function refreshAfterDelete() {
  rebuildPoints();
  refreshTimelineTree(true);
  refreshPropPanel();
  refreshAllPanelsLight();
}

// 层增删/排序/开关后刷新：预览、时长、左轨、lane 与两个面板都要更新
function refreshAfterLayerChange(forceTreeRefresh = true) {
  setDirty(true);
  rebuildPoints();
  refreshTimelineTree(forceTreeRefresh);
  refreshEffectPanel();
  refreshPropPanel();
  refreshEffectPreview();
  updateAnimationDuration();
  drawTimelineLayers();
}

function flipLayerEnabled(effect, index) {
  const layer = effect.layers[index];
  if (!layer) return;
  pushUndo();
  toggleLayer(effect, index, layer.enabled === false);
  refreshAfterLayerChange(false);
}

// 删除类菜单项统一先确认（撤销由各自的删除实现或调用方记录）
function confirmed(title, message, action) {
  void modalConfirm(title, message).then((ok) => { if (ok) action(); });
}

// 面板和时间轴共用整轨删除入口，单个菱形由帧操作处理。
export function removeEffectTrackUI(fx, owner, target) {
  confirmed(t('propPanel.removeTrackTitle'), t('propPanel.removeTrackMsg'), () => {
    if (!state.effects.includes(fx) || (owner !== fx && !fx.layers.includes(owner)) || !owner.tracks?.[target]) return;
    pushUndo();
    clearKeyframeSelection();
    effTrackRemove(owner, target);
    refreshAfterLayerChange();
  });
}

// 行内重命名菜单项：与双击重命名同一条 startRename 路径
function renameItem(label, onCommit) {
  return {
    label: t('common.rename'),
    action: () => {
      if (!label) return;
      startRename(label, (v) => { onCommit(v); refreshNameViews(); }, () => refreshTimelineTree(true));
    },
  };
}

// 删除普通粒子及其轨道与组内引用（空组一并移除）
function deleteParticles(ids) {
  const idSet = new Set(ids.filter((id) => getParticle(id)));
  if (idSet.size === 0) return;
  pushUndo();
  state.particles = state.particles.filter(p => !idSet.has(p.id));
  state.tracks = state.tracks.filter(tr => !tr.ids.some(id => idSet.has(id)));
  for (const g in state.groups) {
    state.groups[g] = state.groups[g].filter(id => !idSet.has(id));
    if (state.groups[g].length === 0) removeGroupAndTracks(g);
  }
  for (const id of idSet) state.selected.delete(id);
  if (tlTreeAnchor && tlTreeAnchor.kind === 'particle' && idSet.has(tlTreeAnchor.id)) tlTreeAnchor = null;
  refreshAfterDelete();
}

// 删除摄像机（连带其轨道；删的是当前锁定的才解锁回默认视角）
function deleteCameraUI(cam) {
  if (!cam) return;
  confirmed(t('common.delete'), tf('objectTree.confirmDelete', cam.name), () => {
    pushUndo();
    state.cameras = state.cameras.filter(c => c.id !== cam.id);
    state.tracks = state.tracks.filter(tr => !(tr.ids && tr.ids.includes('c:' + cam.id)));
    if (state.selectedCamera === cam.id) state.selectedCamera = null;
    if (state.activeCamera === cam.id) unlockCamera();
    refreshCameraTabs();
    refreshAfterDelete();
  });
}

export function deleteSelectedMedia() {
  if (state.selectedCamera) deleteCameraUI(state.cameras.find(item => item.id === state.selectedCamera));
  else if (state.selectedAudio) {
    const audio = state.audios.find(item => item.id === state.selectedAudio);
    if (audio) void deleteAudioAssetUI(audio).then(refreshAfterDelete);
  } else return false;
  return true;
}

// 视口、时间轴和检查器共用同一个选择入口。选中不写历史，也不移动播放头。
export function syncEffectSelection() {
  clearKeyframeSelection();
  syncSelectionClasses();
  ensurePanelOpen('effects');
  refreshPropPanel();
  refreshUVPanel();
  updateGizmo();
  drawTimelineLayers();
}

export function focusEffect(fx, index = -1) {
  if (!fx || !state.effects.includes(fx)) return;
  selectEffect(state, fx.id);
  if (fx.layers[index]) {
    state.selectedLayerIndex = index;
    tlTreeState.expanded.add('eff:' + fx.id);
    refreshTimelineTree();
  }
  syncEffectSelection();
}

function renameLayerUI(fx, layer, raw) {
  const name = raw.trim().slice(0, 64);
  if (name && name !== layer.name && fx.layers.includes(layer)) {
    pushUndo();
    layer.name = name;
    setDirty(true);
    refreshEffectPanel();
  }
  refreshTimelineTree(true);
}

function modifyEffect(fx, index, action) {
  const layer = fx?.layers[index];
  if (!fx || !state.effects.includes(fx) || (index !== -1 && !layer)) return;
  const at = layer ? index + 1 : fx.layers.length;
  const full = fx.layers.length >= MAX_LAYERS;
  const finish = (effect, next) => {
    selectEffect(state, effect?.id);
    if (effect) {
      state.selectedLayerIndex = next;
      tlTreeState.expanded.add('eff:' + effect.id);
    }
    clearKeyframeSelection();
    refreshAfterLayerChange();
    if (effect) ensurePanelOpen('effects');
    document.querySelector('#tl-tree .tt-row.selected')?.scrollIntoView({ block: 'nearest' });
  };
  if (action === 'delete') {
    if (layer && fx.layers.length <= 1) return;
    const name = layer?.name ?? fx.name;
    confirmed(t(layer ? 'eff.layer.delete' : 'eff.menu.delete'), tf('objectTree.confirmDelete', name), () => {
      if (!state.effects.includes(fx) || (layer && (fx.layers[index] !== layer || fx.layers.length <= 1))) return;
      pushUndo();
      if (layer) {
        removeLayer(fx, index);
        finish(fx, Math.min(index, fx.layers.length - 1));
      } else {
        const position = state.effects.indexOf(fx);
        removeEffect(state.effects, fx.id);
        finish(state.effects[Math.min(position, state.effects.length - 1)], -1);
      }
    });
  } else if (action === 'duplicate') {
    if (layer && full) return;
    pushUndo();
    const suffix = t('eff.menu.copySuffix');
    if (layer) finish(fx, duplicateLayer(fx, index, suffix));
    else finish(duplicateEffect(state.effects, fx.id, { suffix }).effect, -1);
  } else if (action === 'up' || action === 'down') {
    const to = index + (action === 'up' ? -1 : 1);
    if (!layer || !fx.layers[to]) return;
    pushUndo();
    moveLayer(fx, index, to);
    finish(fx, to);
  } else if ((action === 'emitter' || action === 'script') && !full) {
    pushUndo();
    const add = action === 'script' ? addScriptLayer : addEmitterLayer;
    finish(fx, add(fx, { index: at }).index);
  }
}

function layerChoices(fx, index) {
  return [
    { label: t('eff.layer.add'), action: () => modifyEffect(fx, index, 'emitter') },
    { label: t('eff.layer.addScript'), action: () => modifyEffect(fx, index, 'script') },
  ];
}

export function effectCommand(action, anchor) {
  const fx = state.effects.find(item => item.id === state.selectedEffectId);
  if (!fx) return;
  const index = state.selectedLayerIndex;
  if (action === 'add') {
    const rect = anchor.getBoundingClientRect();
    showContextMenu(rect.left, rect.bottom, layerChoices(fx, index));
  } else if (action === 'rename') {
    const layer = fx.layers[index];
    const target = layer || fx;
    const commit = name => layer ? renameLayerUI(fx, layer, name) : renameEffectUI(fx, name);
    const label = document.querySelector('#tl-tree .tt-row.selected .tt-label');
    if (label?.getClientRects().length) {
      label.scrollIntoView({ block: 'nearest' });
      startRename(label, commit, () => refreshTimelineTree(true));
    } else {
      void modalPrompt(t('common.rename'), target.name).then(name => { if (name) commit(name); });
    }
  } else modifyEffect(fx, index, action);
}

// 按行类型构建菜单项；返回 null 表示该行不弹菜单（保留浏览器默认菜单）
function buildRowMenu(rowEl) {
  const kind = rowEl.dataset.selkind;
  const label = rowEl.querySelector('.tt-label') || rowEl.querySelector('.tt-vname');

  if (kind === 'group' && rowEl.dataset.gname) {
    const name = rowEl.dataset.gname;
    return [
      renameItem(label, (v) => renameGroupUI(name, v)),
      null,
      {
        label: t('tree.deleteGroup'),
        danger: true,
        action: () => confirmed(t('tree.deleteGroup'), tf('objectTree.confirmDelete', name), () => {
          deleteGroup(name); // 内部记录撤销并删除组内粒子与轨道
          refreshAfterDelete();
        }),
      },
    ];
  }

  if (kind === 'particle') {
    const p = getParticle(rowEl.dataset.pid);
    if (!p) return null;
    return [
      renameItem(label, (v) => renameParticleUI(p, v)),
      null,
      {
        label: t('tree.deleteParticle'),
        danger: true,
        action: () => confirmed(t('tree.deleteParticle'), tf('objectTree.confirmDelete', p.id), () => deleteParticles([p.id])),
      },
    ];
  }

  if ((kind === 'effect' || kind === 'layer') && rowEl.dataset.effectId) {
    const fx = state.effects.find(e => e.id === rowEl.dataset.effectId);
    const index = kind === 'layer' ? Number(rowEl.dataset.layerIndex) : -1;
    const layer = fx?.layers[index];
    if (!fx || (kind === 'layer' && !layer)) return null;
    const full = fx.layers.length >= MAX_LAYERS;
    const run = action => () => modifyEffect(fx, index, action);
    const items = [
      renameItem(label, v => layer ? renameLayerUI(fx, layer, v) : renameEffectUI(fx, v)),
      { label: t('flow.layer'), submenu: layerChoices(fx, index), disabled: full },
      { label: t(layer ? 'flow.dupLayer' : 'eff.menu.duplicate'), action: run('duplicate'), disabled: !!layer && full },
    ];
    if (layer) {
      items.push(null,
        { label: layer.enabled === false ? t('eff.layer.enable') : t('eff.layer.disable'), action: () => flipLayerEnabled(fx, index) },
        { label: t('eff.layer.up'), disabled: index === 0, action: run('up') },
        { label: t('eff.layer.down'), disabled: index === fx.layers.length - 1, action: run('down') });
    } else {
      items.push({ label: t('eff.export.button'), action: () => void exportEffectFile(fx.id) });
    }
    items.push(null, { label: t(layer ? 'eff.layer.delete' : 'eff.menu.delete'),
      danger: true, disabled: !!layer && fx.layers.length <= 1, action: run('delete') });
    return items;
  }

  if (kind === 'camera') {
    const cam = getCamera(rowEl.dataset.camid);
    if (!cam) return null;
    return [
      renameItem(label, (v) => renameCameraUI(cam, v)),
      null,
      { label: t('common.delete'), danger: true, action: () => deleteCameraUI(cam) },
    ];
  }

  if (kind === 'text') {
    const tx = getTextObject(rowEl.dataset.txtid);
    if (!tx) return null;
    return [
      { label: t('textObj.editStyle'), action: () => selectTextRow(tx.id) },
      renameItem(label, (v) => renameTextObjectDirect(tx, v)),
      null,
      { label: t('common.delete'), danger: true, action: () => { void deleteTextObjectUI(tx).then(refreshAfterDelete); } },
    ];
  }

  if (kind === 'audio') {
    const a = state.audios.find(x => x.id === rowEl.dataset.audid);
    if (!a) return null;
    return [
      renameItem(label, (v) => renameAudioAssetDirect(a, v)),
      null,
      { label: t('common.delete'), danger: true, action: () => { void deleteAudioAssetUI(a).then(refreshAfterDelete); } },
    ];
  }

  // 属性行 / 分量行：移除该轨道（与属性面板菱形熄灭同一条路径）
  if (rowEl.dataset.owner && rowEl.dataset.prop) {
    const owner = rowEl.dataset.owner;
    const prop = rowEl.dataset.prop;
    const hasKf = propHasKeyframes(owner, prop);
    return [
      {
        label: t('propPanel.removeTrackTitle'),
        danger: hasKf,
        action: () => {
          const remove = () => {
            pushUndo();
            clearKeyframeSelection();
            removePropTracks(owner, prop); // 内部重建渲染缓冲
            setPropEnabled(owner, prop, false);
            refreshTimelineTree(true);
            refreshPropPanel();
            drawTimelineLayers();
          };
          if (hasKf) void modalConfirm(t('propPanel.removeTrackTitle'), t('propPanel.removeTrackMsg')).then((ok) => { if (ok) remove(); });
          else remove();
        },
      },
    ];
  }

  // 效果中心或图层参数的整条轨道。
  if (kind === 'effkf' && rowEl.dataset.target) {
    const fx = state.effects.find(e => e.id === rowEl.dataset.effectId);
    const owner = fx && rowEl.dataset.ownerKind === 'effect'
      ? fx
      : fx && (fx.layers || [])[Number(rowEl.dataset.layerIndex)];
    if (!owner) return null;
    return [
      {
        label: t('eff.kf.remove'),
        danger: true,
        action: () => removeEffectTrackUI(fx, owner, rowEl.dataset.target),
      },
    ];
  }

  return null;
}

// 打开行菜单（右键与触屏长按共用）；返回 false 表示该行没有菜单项
function openRowContextMenu(rowEl, x, y) {
  const items = buildRowMenu(rowEl);
  if (!items) return false;
  showContextMenu(x, y, items);
  return true;
}

/** 效果块的右键/长按菜单走标签轨同一套行菜单（lane 画布没有行 DOM，按效果 id 找行） */
export function showEffectRowMenu(effectId, x, y) {
  const rowEl = document.querySelector('.tt-row.tt-effect[data-effect-id="' + effectId + '"]');
  if (!rowEl) return false;
  return openRowContextMenu(rowEl, x, y);
}

function onTreeContextMenu(ev) {
  // 触屏长按已经弹过菜单时，忽略随后可能发来的 contextmenu，避免重复
  if (Date.now() - lastLongPressAt < 900) return;
  ev.preventDefault();
  // 行的菜单优先；空白处（或该行没有菜单项）右键 = 新建菜单
  const rowEl = ev.target.closest('.tt-row');
  if (rowEl && openRowContextMenu(rowEl, ev.clientX, ev.clientY)) return;
  showAddMenu(ev.clientX, ev.clientY);
}

// 行内数值输入写入：播放头恰在该分量关键帧刻度上时改那一帧，否则改基础值（见 ../objects/edit.js）
function commitTreeValue(target) {
  const id = target.dataset.id;
  const prop = target.dataset.prop;
  const comp = target.dataset.comp;
  const v = parseFloat(target.value);
  if (!isFinite(v)) return false;
  editComponentValue(id, prop, comp, Math.round(state.time), trackStoredValue(prop, v));
  return true;
}

function onTreeInput(ev) {
  const target = ev.target;
  if (!target.classList || !target.classList.contains('tt-val')) return;
  const v = parseFloat(target.value);
  if (!isFinite(v)) return;
  // 先开会话再写入：整段连续输入合并成一步撤销（会话内 pushUndo 不逐键推栈）
  target._contTok = beginContinuous(target._contTok);
  commitTreeValue(target);
  target._lastInputVal = v;
  drawTimelineTree();
}

function onTreeChange(ev) {
  const target = ev.target;
  if (target.classList && target.classList.contains('tt-val')) {
    endContinuous(target._contTok);
    // input 已把当前值写进模型；change 再提交一次会产生重复撤销点，只在没走过 input 时补提交
    if (target._lastInputVal !== parseFloat(target.value)) commitTreeValue(target);
    target._lastInputVal = undefined;
    refreshTimelineTree();
    return;
  }
}

// 重命名组（名字即组键，需同步轨道/选中/展开状态/组级贴图与空间设置）
function renameGroupUI(oldName, raw) {
  const nn = (raw || '').trim();
  if (!nn || nn === oldName) { refreshTimelineTree(true); return; }
  if (nn in state.groups) {
    void modalAlert(t('tree.hint'), tf('alert.nameTaken', nn));
    refreshTimelineTree(true);
    return;
  }
  if (!renameGroup(oldName, nn)) {
    void modalAlert(t('alert.renameFailed'), t('alert.nameEmpty'));
    refreshTimelineTree(true);
    return;
  }
  migrateExpandedKeys('g:' + oldName, 'g:' + nn);
  refreshTimelineTree(true);
}

// 重命名普通粒子
function renameParticleUI(p, raw) {
  const nn = (raw || '').trim();
  if (!nn || nn === p.id) { refreshTimelineTree(true); return; }
  if (getParticle(nn)) {
    void modalAlert(t('tree.hint'), tf('alert.nameTaken', nn));
    refreshTimelineTree(true);
    return;
  }
  if (!renameParticle(p.id, nn)) {
    void modalAlert(t('alert.renameFailed'), t('alert.nameEmpty'));
    refreshTimelineTree(true);
    return;
  }
  if (tlTreeAnchor && tlTreeAnchor.kind === 'particle' && tlTreeAnchor.id === p.id) tlTreeAnchor.id = nn;
  migrateExpandedKeys('p:' + p.id, 'p:' + nn);
  refreshTimelineTree(true);
}

// 重命名效果（id 不变，仅改显示名）
function renameEffectUI(fx, raw) {
  const nn = (raw || '').trim();
  if (!nn || nn === fx.name) { refreshTimelineTree(true); return; }
  pushUndo();
  renameEffect(state.effects, fx.id, nn);
  setDirty(true);
  refreshTimelineTree(true);
  refreshEffectPanel();
}

// 重命名摄像机（id 不变，仅改显示名；视口顶部选项卡同步刷新）
function renameCameraUI(cam, raw) {
  const nn = (raw || '').trim();
  if (!nn || nn === cam.name) { refreshTimelineTree(true); return; }
  pushUndo();
  cam.name = nn;
  refreshTimelineTree(true);
  refreshCameraTabs();
}

