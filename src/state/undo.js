// 撤回 / 重做：对 state 做深拷贝快照，undo/redo 用快照恢复；连续编辑期间只推一次栈。


import { state, setDirty } from '../core/constants.js';
import { rebuildPoints } from '../core/animation.js';
import { refreshFunctionPanel, updateLoopIndicator } from '../ui/panels.js';
import { refreshCameraTabs } from '../main.js';
// 物体模型的序列化只有一处实现（objects.js），快照那侧直接复用，避免深拷贝逻辑漂移
import { serializeObjects, loadObjects, getObject } from '../core/objects.js';
// 命令栈那套撤销（物体那条线）：两边靠全局序号排序，见下面的 undo()/redo()
import {
  nextActionSeq, peekUndoSeq, peekRedoSeq, undo as cmdUndo, redo as cmdRedo,
} from './commands.js';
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
  // 快照里的 selectedObject 可能已经不存在（撤销跨过「新建/删除物体」时就是这样）：
  // 留着一个失效 id 会让后续操作（新建物体取父级、面板取目标）全部失败，所以这里校验一次。
  state.selectedObject = (s.selectedObject && getObject(s.selectedObject)) ? s.selectedObject : null;
  document.getElementById('tl-loop').checked = state.loop;
  updateLoopIndicator();
  rebuildPoints();
  if (typeof refreshFunctionPanel === 'function') refreshFunctionPanel();
  if (typeof refreshCameraTabs === 'function') refreshCameraTabs();
}

export function pushUndo() {
  // 快照也要领一个全局序号：撤销时才能与命令栈比「谁更新」（见 undo()）
  undoStack.push({ ...snapshot(), __seq: nextActionSeq() });
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
  setDirty(true);
}
export function popUndo() { undoStack.pop(); }

export let continuousDirty = false;
export function beginContinuous() { if (!continuousDirty) { pushUndo(); continuousDirty = true; } }
export function endContinuous() { continuousDirty = false; }

// —— 撤销：两套栈里**更新**的那一条先撤 ——
//
// §12 迁移期有两套撤销栈：快照（粒子那条线）与命令（物体那条线）。用户只有一个 Ctrl+Z，
// 所以两边都带全局序号（`commands.js` 的 `nextActionSeq`），这里挑序号大的先撤。
//
// 修之前的问题：UI 只调这个函数、而这个函数只弹快照栈——命令栈里的改动
// （面板里改形状/外观/采样、复制物体、插库条目…）**一次都撤不掉**，
// 用户按 Ctrl+Z 看到的是「弹了一个更早的、不相干的状态」。
//
// 重做的方向相反：撤销顺序是「新→旧」，重做必须「旧→新」，所以挑序号**小**的先做。
export function undo() {
  const mySeq = undoStack.length ? (undoStack[undoStack.length - 1].__seq ?? -1) : -1;
  const cmdSeq = peekUndoSeq();
  if (cmdSeq > mySeq) { cmdUndo(); setDirty(true); return; }
  if (undoStack.length === 0) return;
  const snap = undoStack.pop();
  redoStack.push({ ...snapshot(), __seq: snap.__seq });
  restore(snap);
  setDirty(true);
}

export function redo() {
  const mySeq = redoStack.length ? (redoStack[redoStack.length - 1].__seq ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
  const cmdSeq = peekRedoSeq();
  if (cmdSeq !== -1 && cmdSeq < mySeq) { cmdRedo(); setDirty(true); return; }
  if (redoStack.length === 0) return;
  const snap = redoStack.pop();
  undoStack.push({ ...snapshot(), __seq: snap.__seq });
  restore(snap);
  setDirty(true);
}
