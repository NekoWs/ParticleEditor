// 撤回 / 重做：对 state 做深拷贝快照，undo/redo 用快照恢复；连续编辑期间只推一次栈。


import { state, setDirty } from '../core/constants.js';
import { rebuildPoints } from '../core/animation.js';
import { refreshFunctionPanel, updateLoopIndicator } from '../ui/panels.js';
import { refreshCameraTabs } from '../main.js';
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
    // 效果线（v19）：效果与时间轴都是纯 JSON，直接深拷贝即可（改了参数/层/块都该能撤销）
    effects: JSON.parse(JSON.stringify(state.effects || [])),
    timeline: JSON.parse(JSON.stringify(state.timeline || {})),
    selectedEffectId: state.selectedEffectId || null,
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
  state.effects = JSON.parse(JSON.stringify(s.effects || []));
  state.timeline = JSON.parse(JSON.stringify(s.timeline || { blocks: [] }));
  state.selectedEffectId = s.selectedEffectId || null;
  document.getElementById('tl-loop').checked = state.loop;
  updateLoopIndicator();
  rebuildPoints();
  if (typeof refreshFunctionPanel === 'function') refreshFunctionPanel();
  if (typeof refreshCameraTabs === 'function') refreshCameraTabs();
  // 效果线 UI 跟着快照恢复（动态加载避免与 main/panel 的静态环）
  import('../ui/timeline-tree.js').then(m => { if (m.refreshTimelineTree) m.refreshTimelineTree(true); }).catch(() => {});
  import('../ui/effect-panel.js').then(m => { if (m.refreshEffectPanel) m.refreshEffectPanel(); }).catch(() => {});
  import('../main.js').then(m => {
    if (m.refreshEffectPreview) m.refreshEffectPreview();
    if (m.updateAnimationDuration) m.updateAnimationDuration();
  }).catch(() => {});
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

// —— 撤销 / 重做：单栈快照 ——
//
// UI 只有这一个入口（Ctrl+Z / 撤回菜单）。每次操作前 pushUndo() 存一份快照，
// undo 把「当前状态」压进 redo 栈再还原快照；redo 反过来。
export function undo() {
  if (undoStack.length === 0) return;
  const snap = undoStack.pop();
  redoStack.push(snapshot());
  restore(snap);
  setDirty(true);
}

export function redo() {
  if (redoStack.length === 0) return;
  const snap = redoStack.pop();
  undoStack.push(snapshot());
  restore(snap);
  setDirty(true);
}
