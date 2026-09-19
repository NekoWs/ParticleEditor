// 分量级关键帧写入与粒子/组增删改。

import { TRACK_COMPS, PARTICLE_SCALE_COMPS, COMP_INDEX, compPr, state, getParticle, getFunction, getCamera, isDerivedParticle, nextId, nextGroupName, indexParticle, migrateEnabledKey } from '../state/constants.js';
import { baseComponent, findTrackByPr, rebuildPoints, ownerMemberIds, trackValueAt, componentValueAt } from './animation.js';
import { groupCentroidValue, ownerCentroidValue, ownerCurrentCentroid } from '../ui/object-tree.js';
import { pushUndo } from '../state/undo.js';
import { selectedGroupName } from '../viewport/interaction.js';
import { audioIdOf, audioPropBase, clampAudioProp, isAudioProp } from './audio-props.js';

// 普通粒子某属性的可编辑分量列表（粒子 scl 仅 X/Y，无 Z）。
function particleComps(prop) { return prop === 'scl' ? PARTICLE_SCALE_COMPS : TRACK_COMPS[prop]; }

export function applyBaseValue(p, prop, values) {
  if (prop === 'pos') p.pos = values.slice(0, 3);
  else if (prop === 'col') p.color = values.slice(0, 4);
  else if (prop === 'vel') p.vel = values.slice(0, 3);
  else if (prop === 'scl') p.scale = [values[0], values[1], 1]; // 粒子缩放无 Z 分量
}

// 某 id（'p0' | 'g:g0' | 't:txt1' | 'f:fx0' | 'c:cam1' | 'a:aud1'）在某分量的基础值
export function baseValueFor(id, prop, comp) {
  if (id.startsWith('g:')) {
    const gname = id.slice(2);
    if (prop === 'rot') return 0;
    return groupCentroidValue(gname, prop)[COMP_INDEX[comp]];
  }
  if (id.startsWith('t:')) {
    if (prop === 'rot') return 0;
    return ownerCentroidValue(id, prop)[COMP_INDEX[comp]];
  }
  if (id.startsWith('f:')) {
    const fx = getFunction(id.slice(2));
    if (prop === 'pos') return fx ? fx.center[COMP_INDEX[comp]] : 0;
    if (prop === 'scl') return 1;
    return 0; // rot
  }
  if (id.startsWith('c:')) {
    const cam = getCamera(id.slice(2));
    if (!cam) return 0;
    if (prop === 'fov') return cam.fov;
    if (prop === 'pos') return cam.pos[COMP_INDEX[comp]];
    if (prop === 'target') return (cam.target || [0, 0, 0])[COMP_INDEX[comp]];
    return 0;
  }
  if (id.startsWith('a:')) return audioPropBase(audioAssetOf(id), prop);
  // 不再有 'o:' 前缀的轨道属主（物体线已删除）
  const p = getParticle(id);
  return p ? baseComponent(p, prop, comp) : 0;
}

function audioAssetOf(ownerId) {
  const aid = audioIdOf(ownerId);
  return state.audios.find(a => a.id === aid) || null;
}

// 在关键帧数组中按毫秒时刻插入/更新，保持按时间排序（返回该关键帧）。
export function upsertKeyframe(kfArr, ms, value, easing) {
  const kf = kfArr.find(k => k[0] === ms);
  if (kf) { kf[1] = value; return kf; }
  const nk = [ms, value, easing];
  kfArr.push(nk);
  kfArr.sort((a, b) => a[0] - b[0]);
  return nk;
}

// 数值编辑的落点：播放头之前（含同一时刻）的最后一个关键帧；播放头在第一帧之前则落到第一帧。
// 有关键帧时编辑永远改已有帧，绝不新建关键帧（见 docs/work/data-model.md）。
export function keyframeForEdit(kf, ms) {
  if (!Array.isArray(kf) || kf.length === 0) return null;
  let best = null;
  for (const k of kf) {
    if (k[0] <= ms && (!best || k[0] > best[0])) best = k;
  }
  return best || kf[0];
}

// 轨道默认模式：组/文字/函数对象 pos 为 op（相对质心/中心的增量），其余 set
export function defaultTrackMode(id, prop) {
  return ((id.startsWith('g:') || id.startsWith('t:') || id.startsWith('f:')) && prop === 'pos') ? 'op' : 'set';
}

// 确保某 id 某分量轨道存在（无则创建 kf0 基线轨道）
export function ensureTrack(id, prop, comp, mode) {
  const pr = compPr(prop, comp);
  let tr = findTrackByPr(pr, id);
  if (!tr) {
    const base = mode === 'op' ? 0 : baseValueFor(id, prop, comp);
    tr = { pr, m: mode, ids: [id], kf: [[0, base, state.defaultEasing]] };
    state.tracks.push(tr);
  } else {
    tr.m = mode;
  }
  return tr;
}

// 基础值写入（无关键帧）：按 id 前缀分发到各对象的基础存储；无基础存储的
// 属性（owner rot/spin/center/scl、粒子 rot/center/spin）写入轨道 kf0（kf0 不显示）。
export function editComponentBase(id, prop, comp, value) {
  const pr = compPr(prop, comp);
  const kf0Set = () => {
    const tr = ensureTrack(id, prop, comp, 'set');
    const kf0 = tr.kf.find(k => k[0] === 0);
    if (kf0) kf0[1] = value;
  };
  if (id.startsWith('g:') || id.startsWith('t:')) {
    const members = ownerMemberIds(id);
    if (prop === 'pos') {
      // 以当前时刻质心为基准平移成员，保证播放头下世界位置正好等于输入值
      const cur = ownerCurrentCentroid(id, 'pos')[COMP_INDEX[comp]];
      const delta = value - cur;
      for (const mid of members) { const m = getParticle(mid); if (m) m.pos[COMP_INDEX[comp]] += delta; }
      return;
    }
    if (prop === 'col') {
      for (const mid of members) { const m = getParticle(mid); if (m) m.color[COMP_INDEX[comp]] = value; }
      const tr = findTrackByPr(pr, id);
      if (tr) { const kf0 = tr.kf.find(k => k[0] === 0); if (kf0) kf0[1] = value; }
      return;
    }
    if (prop === 'vel') {
      for (const mid of members) { const m = getParticle(mid); if (m) (m.vel || (m.vel = [0, 0, 0]))[COMP_INDEX[comp]] = value; }
      const tr = findTrackByPr(pr, id);
      if (tr) { const kf0 = tr.kf.find(k => k[0] === 0); if (kf0) kf0[1] = value; }
      return;
    }
    // scl/rot/spin/center：owner 无基础存储 → kf0
    kf0Set();
    return;
  }
  if (id.startsWith('f:')) {
    const fx = getFunction(id.slice(2));
    if (prop === 'pos') {
      if (!fx) return;
      // 保持当前 op 增量下世界位置 = 输入值：center = value - 当前增量
      const tr = findTrackByPr(pr, id);
      const d = (tr && tr.m === 'op' && tr.kf.length > 0) ? trackValueAt(tr, Math.round(state.time), 0) : 0;
      fx.center[COMP_INDEX[comp]] = value - d;
      return;
    }
    kf0Set();
    return;
  }
  if (id.startsWith('c:')) {
    const cam = getCamera(id.slice(2));
    if (prop === 'pos' && cam) { cam.pos[COMP_INDEX[comp]] = value; return; }
    if (prop === 'target' && cam) { (cam.target || (cam.target = [0, 0, 0]))[COMP_INDEX[comp]] = value; return; }
    if (prop === 'fov' && cam) { cam.fov = value; return; }
    kf0Set(); // rot：无基础存储
    return;
  }
  if (id.startsWith('a:')) {
    // 音频属性写回资产基础值（钳到合法范围），并同步已有的 set 轨 kf0
    const a = audioAssetOf(id);
    if (!a || !isAudioProp(prop)) return;
    const v = clampAudioProp(prop, value);
    a[prop] = v;
    const tr = findTrackByPr(prop, id);
    if (tr && tr.m !== 'op') { const kf0 = tr.kf.find(k => k[0] === 0); if (kf0) kf0[1] = v; }
    return;
  }
  const p = getParticle(id);
  if (!p || isDerivedParticle(p)) return; // 派生粒子基础属性只读
  if (prop === 'pos') p.pos[COMP_INDEX[comp]] = value;
  else if (prop === 'col') p.color[COMP_INDEX[comp]] = value;
  else if (prop === 'vel') (p.vel || (p.vel = [0, 0, 0]))[COMP_INDEX[comp]] = value;
  else if (prop === 'scl') p.scale[COMP_INDEX[comp]] = value;
  else kf0Set(); // rot/center/spin：粒子无基础存储
  // 同步 set 轨道 kf0（若存在）
  const tr = findTrackByPr(pr, id);
  if (tr && tr.m !== 'op') { const kf0 = tr.kf.find(k => k[0] === 0); if (kf0) kf0[1] = value; }
}

// 在播放头编辑（内部，不推撤销）：该分量已有关键帧 → 改播放头之前的最后一个关键帧（0t 帧也算，
// 它就是过渡起点）；一帧都没有 → 改基础值。绝不自动建帧。
export function editValueAtPlayheadInner(id, prop, comp, value, t) {
  const tr = findTrackByPr(compPr(prop, comp), id);
  const kf = tr && tr.kf.length > 0 ? keyframeForEdit(tr.kf, t) : null;
  if (kf) {
    if (tr.m === 'op') kf[1] = value - baseValueFor(id, prop, comp);
    else kf[1] = value;
    // 0t 帧同时充当基础值：有基础存储的分量一起写，删掉轨道后数值不会跳回旧值
    if (kf[0] === 0 && tr.m !== 'op') editComponentBase(id, prop, comp, value);
    return;
  }
  editComponentBase(id, prop, comp, value);
}

// 通用分量值编辑（属性面板/时间轴输入框用）：推撤销 + 按播放头规则写值
export function editComponentValue(id, prop, comp, time, value) {
  pushUndo();
  editValueAtPlayheadInner(id, prop, comp, value, time);
  rebuildPoints();
}

// ◇+ 显式建帧：在当前播放头用当前求值创建/更新关键帧。0t 同样允许建帧（过渡起点）。
export function addComponentKeyframe(id, prop, comp) {
  const t = Math.max(0, Math.round(state.time));
  pushUndo();
  const mode = defaultTrackMode(id, prop);
  const tr = ensureTrack(id, prop, comp, mode);
  const value = currentValueOf(id, prop, comp, t);
  const stored = mode === 'op' ? value - baseValueFor(id, prop, comp) : value;
  upsertKeyframe(tr.kf, t, stored, state.defaultEasing);
  rebuildPoints();
  return true;
}

// 摄像机分量求值（避免引入 cameras.js → scene.js 的 WebGL 依赖链）
function cameraValueInline(id, prop, comp, t) {
  const cam = getCamera(id);
  if (!cam) return 0;
  const idx = { x: 0, y: 1, z: 2 }[comp] || 0;
  let base;
  if (prop === 'fov') base = cam.fov;
  else if (prop === 'pos') base = cam.pos[idx];
  else if (prop === 'target') base = (cam.target || [0, 0, 0])[idx];
  else base = 0;
  const tr = findTrackByPr(comp ? prop + '.' + comp : prop, 'c:' + id);
  if (!tr || tr.kf.length === 0) return base;
  return tr.m === 'op' ? base + trackValueAt(tr, t, 0) : trackValueAt(tr, t, base);
}

function currentValueOf(id, prop, comp, t) {
  if (id.startsWith('g:') || id.startsWith('t:') || id.startsWith('f:') || id.startsWith('a:')) {
    const base = baseValueFor(id, prop, comp);
    const tr = findTrackByPr(compPr(prop, comp), id);
    if (!tr || tr.kf.length === 0) return base;
    return tr.m === 'op' ? base + trackValueAt(tr, t, 0) : trackValueAt(tr, t, base);
  }
  if (id.startsWith('c:')) return cameraValueInline(id.slice(2), prop, comp, t);
  const p = getParticle(id);
  return p ? componentValueAt(p, prop, comp, t) : 0;
}

// 为多个粒子写统一基础值/帧上更新（gizmo 移动逐粒子值见 editParticles）
export function editBaseValue(ids, prop, values) {
  const comps = particleComps(prop);
  for (const id of ids) {
    const p = getParticle(id);
    if (!p || isDerivedParticle(p)) continue;
    applyBaseValue(p, prop, values);
    comps.forEach((comp, i) => {
      const tr = findTrackByPr(compPr(prop, comp), id);
      if (tr) {
        const kf0 = tr.kf.find(k => k[0] === 0);
        if (kf0) kf0[1] = values[i];
      }
    });
  }
}

// 逐粒子编辑（gizmo 拖动）：与编辑规则一致——播放头上有该粒子分量关键帧则更新该帧，否则改基础值。
export function editParticles(entries, prop) {
  const t = Math.round(state.time);
  const comps = particleComps(prop);
  for (const [id, values] of entries) {
    const p = getParticle(id);
    if (!p || isDerivedParticle(p)) continue;
    comps.forEach((comp, i) => editValueAtPlayheadInner(id, prop, comp, values[i], t));
  }
  rebuildPoints();
}

// 统一值编辑（属性面板）：函数对象 > 文字对象 > 组 > 粒子 优先级。
// 规则：播放头上有该分量关键帧 → 更新该帧；否则改基础值。
export function editSelectionUniform(prop, values) {
  const t = Math.round(state.time);
  const comps = TRACK_COMPS[prop];
  const fxId = state.selectedFunction;
  const txtId = state.selectedText;
  const gname = selectedGroupName();

  if (fxId) {
    const fx = getFunction(fxId);
    if (!fx || prop === 'col' || prop === 'vel') return; // 无整体颜色/速度轨道
    comps.forEach((comp, i) => editValueAtPlayheadInner('f:' + fxId, prop, comp, values[i], t));
    rebuildPoints();
    return;
  }
  if (txtId) {
    const oid = 't:' + txtId;
    comps.forEach((comp, i) => editValueAtPlayheadInner(oid, prop, comp, values[i], t));
    rebuildPoints();
    return;
  }
  if (gname) {
    const oid = 'g:' + gname;
    comps.forEach((comp, i) => editValueAtPlayheadInner(oid, prop, comp, values[i], t));
    rebuildPoints();
    return;
  }

  const ids = [...state.selected];
  if (ids.length === 0) return;
  if (ids.some(id => isDerivedParticle(getParticle(id)))) return; // 派生粒子基础属性只读
  comps.forEach((comp, i) => {
    for (const id of ids) editValueAtPlayheadInner(id, prop, comp, values[i], t);
  });
  rebuildPoints();
}

// 统一写旋转类属性（rot 公转 / spin 自转 / center 公转中心）到当前选中目标。
// 同样走「帧上更新 / 基础值」规则。
export function editSelectionRotationUniform(prop, values) {
  const t = Math.round(state.time);
  const comps = TRACK_COMPS[prop] || ['x', 'y', 'z'];
  const fxId = state.selectedFunction;
  const txtId = state.selectedText;
  const gname = selectedGroupName();
  const targets = fxId ? ['f:' + fxId] : txtId ? ['t:' + txtId] : gname ? ['g:' + gname] : [...state.selected];
  for (const id of targets) {
    comps.forEach((comp, i) => editValueAtPlayheadInner(id, prop, comp, values[i], t));
  }
  rebuildPoints();
}

// gizmo 旋转：向某 id（'g:'/'t:'/'f:'/'c:'/粒子）写绝对旋转向量（帧上更新/基础值）
export function editRotationVector(id, prop, values) {
  const t = Math.round(state.time);
  const comps = TRACK_COMPS[prop];
  comps.forEach((comp, i) => editValueAtPlayheadInner(id, prop, comp, values[i], t));
  rebuildPoints();
}

// gizmo 缩放：向某 id 写绝对缩放向量（帧上更新/基础值）
export function editScaleVector(id, values) {
  const t = Math.round(state.time);
  ['x', 'y', 'z'].forEach((comp, i) => editValueAtPlayheadInner(id, 'scl', comp, values[i], t));
  rebuildPoints();
}

// gizmo 移动（owner/函数对象）：totalDelta 为绝对 op 增量目标，prevTotalDelta 为上一次写入的增量
//（差值才是本次平移量——传拖动起始增量会导致位移重复叠加）。播放头上有 pos op 关键帧 → 更新该帧为绝对目标；否则平移成员/中心基础值。
export function editOwnerPosMove(id, totalDelta, prevTotalDelta) {
  const t = Math.round(state.time);
  const comps = ['x', 'y', 'z'];
  for (let i = 0; i < 3; i++) {
    const tr = findTrackByPr('pos.' + comps[i], id);
    const kf = tr && tr.m === 'op' && tr.kf.find(k => k[0] === t);
    if (kf) {
      kf[1] = totalDelta[i];
      continue;
    }
    const d = totalDelta[i] - prevTotalDelta[i];
    if (id.startsWith('f:')) {
      const fx = getFunction(id.slice(2));
      if (fx) fx.center[i] += d;
    } else {
      for (const mid of ownerMemberIds(id)) {
        const m = getParticle(mid);
        if (m) m.pos[i] += d;
      }
    }
  }
  rebuildPoints();
}

export function removeKeyframe(id, pr, t) {
  const tr = findTrackByPr(pr, id);
  if (!tr) return;
  pushUndo();
  tr.kf = tr.kf.filter(k => k[0] !== t);
  if (tr.kf.length === 0) state.tracks = state.tracks.filter(x => x !== tr);
  rebuildPoints();
}

// 移除某 id 某属性（全分量）的轨道（菱形熄灭用）。有 t>0 关键帧时调用方需先确认。
export function removePropTracks(id, prop) {
  const prs = propPrsFor(id, prop);
  state.tracks = state.tracks.filter(tr => !(tr.ids.includes(id) && prs.includes(tr.pr)));
  rebuildPoints();
}

// 某 id 某属性是否有关键帧（0t 帧也算：它现在是可编辑的过渡起点；菱形熄灭时据此判断要不要确认）
export function propHasKeyframes(id, prop) {
  const prs = propPrsFor(id, prop);
  for (const tr of state.tracks) {
    if (!tr.ids.includes(id) || !prs.includes(tr.pr)) continue;
    if (tr.kf.length > 0) return true;
  }
  return false;
}

// 某属性对应的全部轨道 pr：标量属性（fov、音频属性）就是属性名本身，其余按分量展开
function propPrsFor(id, prop) {
  if (prop === 'fov' || isAudioProp(prop)) return [prop];
  return (propCompsFor(id, prop) || []).map(c => compPr(prop, c));
}

function propCompsFor(id, prop) {
  if (prop === 'fov') return [];
  if (prop === 'scl' && id && !id.startsWith('g:') && !id.startsWith('f:') && !id.startsWith('c:') && !id.startsWith('t:')) return PARTICLE_SCALE_COMPS;
  return TRACK_COMPS[prop];
}

export function addParticle(base) {
  const p = Object.assign({ id: nextId(), color: [1, 1, 1, 1], scale: [1, 1, 1], glow: false, lightLevel: 0, pos: [0, 0, 0], vel: [0, 0, 0], life: 20, billboard: true, spinSpace: 'local' }, base);
  if (!Array.isArray(p.scale)) p.scale = [p.scale, p.scale, p.scale];
  state.particles.push(p);
  indexParticle(p);
  return p;
}

export function autoGroup(ids) {
  if (!ids || ids.length === 0) return null;
  const name = nextGroupName();
  state.groups[name] = ids.slice();
  state.expandedParticles.delete('g:' + name); // 新建组默认折叠
  return name;
}

export function removeGroupAndTracks(name) {
  const members = state.groups[name] || [];
  for (const id of members) {
    const idx = state.particles.findIndex(p => p.id === id);
    if (idx >= 0) state.particles.splice(idx, 1);
    state.tracks = state.tracks.filter(tr => !tr.ids.includes(id));
  }
  delete state.groups[name];
  delete state.groupUV[name];
  state.tracks = state.tracks.filter(tr => !tr.ids.includes('g:' + name));
  if (state.selectedGroup === name) state.selectedGroup = null;
  state.expandedParticles.delete('g:' + name);
  // 组的成员/变量展开键都存在 expandedParticles 下（只有粒子才用 expandedProps）
  state.expandedParticles.delete('g:' + name + '|@members');
  state.expandedParticles.delete('g:' + name + '|@props');
}

export function renameParticle(oldId, newId) {
  newId = (newId || '').trim();
  if (!newId || newId === oldId || getParticle(newId)) return false;
  pushUndo();
  const p = getParticle(oldId);
  p.id = newId;
  for (const g in state.groups) {
    const m = state.groups[g];
    const idx = m.indexOf(oldId);
    if (idx >= 0) m[idx] = newId;
  }
  for (const tr of state.tracks) {
    const idx = tr.ids.indexOf(oldId);
    if (idx >= 0) tr.ids[idx] = newId;
  }
  if (state.selected.has(oldId)) { state.selected.delete(oldId); state.selected.add(newId); }
  if (state.expandedParticles.has(oldId)) { state.expandedParticles.delete(oldId); state.expandedParticles.add(newId); }
  migrateEnabledKey(oldId, newId);
  rebuildPoints();

  return true;
}

export function renameGroup(oldName, newName) {
  newName = (newName || '').trim();
  if (!newName || newName === oldName || newName in state.groups) return false;
  pushUndo();
  state.groups[newName] = state.groups[oldName];
  delete state.groups[oldName];
  for (const tr of state.tracks) {
    const idx = tr.ids.indexOf('g:' + oldName);
    if (idx >= 0) tr.ids[idx] = 'g:' + newName;
  }
  if (state.selectedGroup === oldName) state.selectedGroup = newName;
  if (state.expandedParticles.has('g:' + oldName)) { state.expandedParticles.delete('g:' + oldName); state.expandedParticles.add('g:' + newName); }
  // 组名键控的附属状态一并迁移（组级贴图/自转空间/公转空间/时间轴启用集）
  if (oldName in state.groupUV) { state.groupUV[newName] = state.groupUV[oldName]; delete state.groupUV[oldName]; }
  if (oldName in state.groupSpinSpace) { state.groupSpinSpace[newName] = state.groupSpinSpace[oldName]; delete state.groupSpinSpace[oldName]; }
  if (oldName in state.groupRotSpace) { state.groupRotSpace[newName] = state.groupRotSpace[oldName]; delete state.groupRotSpace[oldName]; }
  migrateEnabledKey('g:' + oldName, 'g:' + newName);
  rebuildPoints();
  return true;
}

export function moveParticlesToGroup(ids, groupName) {
  if (ids.length === 0) return;
  pushUndo();
  const idSet = new Set(ids);
  for (const g in state.groups) {
    if (g === groupName) continue;
    state.groups[g] = state.groups[g].filter(id => !idSet.has(id));
    if (state.groups[g].length === 0) delete state.groups[g];
  }
  const set = new Set(state.groups[groupName] || []);
  for (const id of ids) set.add(id);
  state.groups[groupName] = [...set];
  rebuildPoints();

}

export function removeParticlesFromGroups(ids) {
  if (ids.length === 0) return;
  pushUndo();
  for (const g in state.groups) {
    state.groups[g] = state.groups[g].filter(id => !ids.includes(id));
    if (state.groups[g].length === 0) delete state.groups[g];
  }
  rebuildPoints();

}
