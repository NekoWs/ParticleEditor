// 撤回 / 重做：对 state 做深拷贝快照，undo/redo 用快照恢复；连续编辑期间只推一次栈。


import { state, setDirty } from '../core/constants.js';
import { rebuildPoints } from '../core/animation.js';
import { refreshFunctionPanel, updateLoopIndicator } from '../ui/panels.js';
import { refreshCameraTabs } from '../main.js';
// 物体模型的序列化只有一处实现（objects.js），快照那侧直接复用，避免深拷贝逻辑漂移
import { serializeObjects, loadObjects } from '../core/objects.js';
export const undoStack = [];
export const redoStack = [];

// keyName：'base'（编辑器内部快照）或 'b'（.pdraw 导出格式，由 io.serializeVars 复用）
export function cloneVars(vars, keyName = 'base') {
  const o = {};
  for (const [name, v] of Object.entries(vars || {})) {
    o[name] = { [keyName]: Number.isFinite(v.base) ? v.base : 0, kf: (v.kf || []).map(k => [k[0], k[1], k[2]]) };
  }
  return o;
}
export function cloneFunctions(fs) {
  return (fs || []).map(f => ({
    ...f,
    center: f.center.slice(),
    vars: cloneVars(f.vars),
    params: f.params ? { ...f.params } : null,
    ui: f.ui ? JSON.parse(JSON.stringify(f.ui)) : null,
  }));
}

function cloneParticles(particles) {
  return particles.map(p => ({ ...p, color: p.color.slice(), pos: p.pos.slice(), vel: p.vel ? p.vel.slice() : [0, 0, 0] }));
}
function cloneTracks(tracks) {
  return tracks.map(tr => ({ pr: tr.pr, m: tr.m, ids: tr.ids.slice(), kf: tr.kf.map(k => [k[0], k[1], k[2]]) }));
}
function cloneTexts(texts) {
  return (texts || []).map(tx => ({
    ...tx,
    color: (tx.color || [1, 1, 1, 1]).slice(),
    strokeColor: tx.strokeColor ? tx.strokeColor.slice() : null,
    chars: (tx.chars || []).map(c => ({ ...c, pos: (c.pos || [0, 0, 0]).slice(), size: (c.size || [0, 0]).slice(), particles: (c.particles || []).slice() })),
  }));
}

export function snapshot() {
  return {
    particles: cloneParticles(state.particles),
    tracks: cloneTracks(state.tracks),
    groups: JSON.parse(JSON.stringify(state.groups)),
    groupUV: { ...state.groupUV },
    groupSpinSpace: { ...state.groupSpinSpace },
    groupRotSpace: { ...state.groupRotSpace },
    functions: cloneFunctions(state.functions),
    name: state.name,
    loop: state.loop,
    selected: [...state.selected],
    selectedGroup: state.selectedGroup,
    selectedFunction: state.selectedFunction,
    selectedCamera: state.selectedCamera,
    cameras: state.cameras.map(c => ({ id: c.id, name: c.name, pos: c.pos.slice(), target: (c.target || [0, 0, 0]).slice(), roll: c.roll || 0, fov: c.fov, rotSpace: c.rotSpace || 'local' })),
    activeCamera: state.activeCamera,
    texts: cloneTexts(state.texts),
    selectedText: state.selectedText,
    tlEnabled: JSON.parse(JSON.stringify(state.tlEnabled || {})),
    // v18 物体模型：快照要覆盖它，否则「画一笔 → 撤销」会留下孤儿物体
    // （粒子回退了、登记它的物体还在）。序列化沿用 objects.js 的唯一实现。
    objects: serializeObjects(),
    selectedObject: state.selectedObject,
  };
}

export function restore(s) {
  state.particles = cloneParticles(s.particles);
  state.tracks = cloneTracks(s.tracks);
  state.groups = JSON.parse(JSON.stringify(s.groups));
  state.groupUV = { ...(s.groupUV || {}) };
  state.groupSpinSpace = { ...(s.groupSpinSpace || {}) };
  state.groupRotSpace = { ...(s.groupRotSpace || {}) };
  state.functions = cloneFunctions(s.functions);
  state.name = s.name;
  state.loop = s.loop;
  state.selected = new Set(s.selected);
  state.selectedGroup = s.selectedGroup;
  state.selectedFunction = s.selectedFunction;
  state.selectedCamera = s.selectedCamera || null;
  state.cameras = (s.cameras || []).map(c => ({ id: c.id, name: c.name, pos: c.pos.slice(), target: (c.target || [0, 0, 0]).slice(), roll: c.roll || 0, fov: c.fov, rotSpace: c.rotSpace || 'local' }));
  state.activeCamera = s.activeCamera || null;
  state.texts = cloneTexts(s.texts);
  state.selectedText = s.selectedText || null;
  state.tlEnabled = JSON.parse(JSON.stringify(s.tlEnabled || {}));
  // v18 物体模型：原地重建 store（不能替换 store 对象，objects.js 持有同一个引用）
  if (s.objects) loadObjects(s.objects);
  else { state.objects.objects.length = 0; state.objects.byId.clear(); }
  state.selectedObject = s.selectedObject || null;
  document.getElementById('tl-loop').checked = state.loop;
  updateLoopIndicator();
  rebuildPoints();
  if (typeof refreshFunctionPanel === 'function') refreshFunctionPanel();
  if (typeof refreshCameraTabs === 'function') refreshCameraTabs();
}

export function pushUndo() {
  undoStack.push(snapshot());
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
  setDirty(true);
}

export function popUndo() { undoStack.pop(); }

export let continuousDirty = false;
export function beginContinuous() { if (!continuousDirty) { pushUndo(); continuousDirty = true; } }
export function endContinuous() { continuousDirty = false; }

export function undo() {
  if (undoStack.length === 0) return;
  redoStack.push(snapshot());
  restore(undoStack.pop());
  setDirty(true);
}

export function redo() {
  if (redoStack.length === 0) return;
  undoStack.push(snapshot());
  restore(redoStack.pop());
  setDirty(true);
}
