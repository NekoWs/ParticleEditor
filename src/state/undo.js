// 撤回 / 重做：对 state 做深拷贝快照，undo/redo 用快照恢复；连续编辑期间只推一次栈。

import { state, setDirty } from './constants.js';
import { rebuildPoints } from '../objects/animation.js';
import { refreshFunctionPanel, updateLoopIndicator } from '../ui/fx-panel.js';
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
// 贴图表：结构进快照，像素数组共用同一份；像素级编辑走自己的局部栈，全量复制会让撤销栈内存暴涨。
function cloneTextures(textures) {
  const o = {};
  for (const [name, t] of Object.entries(textures || {})) {
    if (!t) continue;
    o[name] = { name, width: t.width, height: t.height, data: t.data };
  }
  return o;
}
// 音频资产：元数据与取整特征列复制，原始音频字节共享引用——只在导入时整体替换，大字节不进快照。
function cloneAudios(audios) {
  return (audios || []).map(a => ({
    ...a,
    beats: (a.beats || []).slice(),
    rms: a.rms ? new Uint16Array(a.rms) : a.rms,
    peak: a.peak ? new Uint16Array(a.peak) : a.peak,
    centroid: a.centroid ? new Uint16Array(a.centroid) : a.centroid,
    onset: a.onset ? new Uint8Array(a.onset) : a.onset,
    rolloff: a.rolloff ? new Uint8Array(a.rolloff) : a.rolloff,
    bands: a.bands ? new Uint8Array(a.bands) : a.bands,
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
    // 资产与音频：结构进快照、大字节共享引用；签名的库对象整体进快照。
    textures: cloneTextures(state.textures),
    audios: cloneAudios(state.audios),
    selectedAudio: state.selectedAudio,
    assetLib: state.assetLib ? JSON.parse(JSON.stringify(state.assetLib)) : null,
    key: state.key ? { ...state.key } : null,
    expandedParticles: [...(state.expandedParticles || [])],
    expandedProps: [...(state.expandedProps || [])],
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
  // 旧快照没有这些字段时保留现状（兼容旧代码直接 restore）
  state.textures = s.textures ? cloneTextures(s.textures) : state.textures;
  state.audios = s.audios ? cloneAudios(s.audios) : state.audios;
  state.selectedAudio = s.selectedAudio || null;
  state.assetLib = s.assetLib ? JSON.parse(JSON.stringify(s.assetLib)) : state.assetLib;
  state.key = s.key ? { ...s.key } : state.key;
  state.expandedParticles = new Set(s.expandedParticles || []);
  state.expandedProps = new Set(s.expandedProps || []);
  // 状态层不直接摸 DOM 元素（面板可能还没挂载）；有就同步，没有就跳过
  const tlLoop = document.getElementById('tl-loop');
  if (tlLoop) tlLoop.checked = state.loop;
  updateLoopIndicator();
  rebuildPoints();
  if (typeof refreshFunctionPanel === 'function') refreshFunctionPanel();
  if (typeof refreshCameraTabs === 'function') refreshCameraTabs();
  // 效果线 UI 跟着快照恢复（动态加载，避免与 main/panel 循环引用）
  import('../ui/timeline-tree.js').then(m => { if (m.refreshTimelineTree) m.refreshTimelineTree(true); }).catch(() => {});
  import('../ui/effect-panel.js').then(m => { if (m.refreshEffectPanel) m.refreshEffectPanel(); }).catch(() => {});
  import('../ui/texture-editor.js').then(m => {
    if (m.refreshTexturePanel) m.refreshTexturePanel();
    if (m.refreshTexList) m.refreshTexList();
  }).catch(() => {});
  import('../ui/asset-panel.js').then(m => { if (m.refreshAssetPanel) m.refreshAssetPanel(); }).catch(() => {});
  import('../main.js').then(m => {
    if (m.refreshEffectPreview) m.refreshEffectPreview();
    if (m.updateAnimationDuration) m.updateAnimationDuration();
  }).catch(() => {});
}

export function pushUndo() {
  // 连续编辑会话内不推栈：整段输入/拖动合并成 beginContinuous 的那一条留底，
  // 否则每次按键都多一条撤销，Ctrl+Z 要连按数次才回到编辑前。
  if (continuousDirty) return;
  pushUndoRaw();
}
function pushUndoRaw() {
  undoStack.push(snapshot());
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
  setDirty(true);
}
export function popUndo() { undoStack.pop(); }

// beginContinuous 开新会话时推一次快照并返回标记；标记没变就继续，不重推。
// endContinuous 只认自己的标记——两个编辑交错结束时，先结束的不会清掉对方会话；
// 结束即作废标记：同一控件下一次输入重新开会话（旧标记不再与当前会话相等）。
let _continuousToken = 0;
export let continuousDirty = false;
export function beginContinuous(token) {
  if (token != null && token === _continuousToken) return token;
  pushUndoRaw();   // 会话留底必须真实入栈（含交错会话），不能走 pushUndo 的会话拦截
  continuousDirty = true;
  _continuousToken += 1;
  return _continuousToken;
}
export function endContinuous(token) {
  // token 为 null/undefined = 旧式调用（没传标记），直接结束会话
  if (token == null || token === _continuousToken) {
    continuousDirty = false;
    _continuousToken += 1;
  }
}

// UI 唯一的撤销/重做入口（Ctrl+Z）：undo 先把「当前状态」压进 redo 栈再还原快照，redo 反过来。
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
