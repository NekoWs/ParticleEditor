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
// 贴图表：结构（条目/尺寸）进快照，像素数组**共享引用**——像素级编辑有自己的
// pushTexUndo/texUndo 局部栈，不该把每张贴图的字节都复制进全局快照（快照是每次
// pushUndo 都拍的，复制像素会让撤销栈内存随贴图尺寸爆炸）。
function cloneTextures(textures) {
  const o = {};
  for (const [name, t] of Object.entries(textures || {})) {
    if (!t) continue;
    o[name] = { name, width: t.width, height: t.height, data: t.data };
  }
  return o;
}
// 音频资产：元数据与量化特征列复制，原始音频字节（data）共享引用——只在导入时整体替换，
// 从不就地改写，大字节不进快照。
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
    // 资产与音频（v19 后补进快照）：结构进栈、大字节共享引用；签名的库对象整体进栈。
    // 以前不含这些字段——删贴图/改名/导入音频后 Ctrl+Z 毫无反应，与「用户可见写操作
    // 都走撤销栈」的约定冲突。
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
  // 新字段在旧快照里不存在（同一会话内不会发生；防御旧调用方直接 restore）时保留现状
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
  // 效果线 UI 跟着快照恢复（动态加载避免与 main/panel 的静态环）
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
  undoStack.push(snapshot());
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
  setDirty(true);
}
export function popUndo() { undoStack.pop(); }

// 连续编辑会话：beginContinuous(token) 开新会话时推一次快照、返回会话令牌；
// 传回上一枚令牌 = 同一会话继续（不再推快照）。endContinuous(token) 只认自己的令牌——
// 两个编辑交错结束时，先结束的不会把另一个会话的标志清掉（旧实现只有一个全局标志，
// 交错结束会合并/丢失对方的撤销点）。会话被放弃（元素在 change 之前被移除、没人调
// endContinuous）也不会卡死：下一次 beginContinuous 照常推新快照并接管令牌。
let _continuousToken = 0;
export let continuousDirty = false;
export function beginContinuous(token) {
  if (token != null && token === _continuousToken) return token;
  pushUndo();
  continuousDirty = true;
  _continuousToken += 1;
  return _continuousToken;
}
export function endContinuous(token) {
  // token 为 null/undefined = 旧式调用（无令牌），按单会话语义直接结束
  if (token == null || token === _continuousToken) continuousDirty = false;
}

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
