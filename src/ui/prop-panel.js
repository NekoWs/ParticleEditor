// 动态属性面板：按当前选中对象渲染可调属性。
// 每个可动画属性行左侧有菱形按钮：点亮 = 该属性轨道出现在下拉时间轴（下拉默认不显示任何轨道）；
// 再点熄灭 = 移除轨道（有 t>0 关键帧时弹确认删除轨道）。
// 值编辑语义：播放头恰在该分量关键帧刻度时编辑该帧，否则改基础值（0t 永不建帧）。
// 面板重建只在选中对象/启用集/语言变化时进行；文字样式与其他非轨道字段在刷新时轻量回显。

import { t, tf, LANG } from '../core/i18n.js';
import { getMode, isEditableMode, getElementMode, setElementMode, selectedElementCount, selectionVersionOf, onModeChanged } from '../core/modes.js';
import { editableMeshStats, clearEditableMesh } from '../core/edit-mesh-ops.js';
import { state, getFunction, getParticle, isDerivedParticle, propComps, isPropEnabled, setPropEnabled, enabledPropsOf } from '../core/constants.js';
import { rotVectorAt, spinVectorAt, orbitCenterAt, componentValueAt, particleValueAt, rebuildPoints } from '../core/animation.js';
import { currentSelected, selectedGroupName } from '../interaction/interaction.js';
import { targetComponentValue } from './tree.js';
import { modalConfirm, modalAlert, rgbaToHex, hexToRgba } from './ui.js';
import { openColorPicker } from './color-picker.js';
import { palette } from '../core/palette.js';
import { pushUndo, beginContinuous, endContinuous } from '../state/undo.js';
import { editValueAtPlayheadInner, propHasKeyframes, removePropTracks } from '../core/edit.js';
import { getTextObject, FONT_STACKS, ALIGNS, WEIGHTS } from '../core/text-objects.js';
import { getObjectType, trackPrefixFor } from '../core/object-registry.js';
import { typeLabelKey } from '../core/object-types.js';
import { coercePins } from '../core/point-pins.js';
import { listMeshAssets, findMeshAsset, removeMeshAsset, importObjAsset } from '../core/mesh-registry.js';
import { assetSummary } from '../core/mesh-assets.js';
import { compareVersions, itemStats } from '../core/asset-library.js';
import { insertLibraryItemUI, unlinkInstanceUI } from './object-actions.js';
import { PRIMITIVE_PARAMS, PRIMITIVES } from '../core/geometry-primitives.js';
import { SAMPLE_METHODS } from '../core/sampling.js';
import { objectStats, invalidateObject } from '../core/object-eval.js';
import { invalidateObjectPreview } from '../scene/render.js';
import { getObject, objectDisplayName, listObjects, instanceDefinition } from '../core/objects.js';
import { applyCommand, reversible, cmdSetParams, cmdSetTransform, cmdRenameObject, cmdSetObjectField, onCommand } from '../state/commands.js';
import { PLACEMENTS, PLACEMENT_PARAMS, EMITTER_PARAMS, BEHAVIORS, defaultEmitter, defaultBehavior } from '../core/emitters.js';
import { estimateObject } from '../core/export-objects.js';
import { isCurve, curveValueAt } from '../core/curves.js';
import { makeCurveBtn } from './curve-editor.js';
import { graphNodesOfKind, getGraphNode } from '../core/graph-nodes.js';
import { registerBuiltinGraphNodes } from '../core/graph-builtins.js';
import { chainForObject, readChain, insertModifier, removeModifier, moveModifier, nextModifierId, chainSummary } from '../core/graph-chain.js';

const FONT_CUSTOM = '__custom__';

// 可以做成时序曲线的发射器参数：与粒子无关、在生成程序里循环外求值一次的那些量。
// 结构性的参数（count/mode/cols/rows/burstCount…）不进这个集合——
// 让「每帧重新决定粒子数」这种事发生会直接破坏预算闸门。
const CURVE_PARAM_KEYS = new Set([
  'scale', 'speed', 'scaleJitter', 'lifeJitter', 'speedJitter', 'jitter',
]);

function round4(v) { return Number.isFinite(v) ? Number(v.toFixed(4)) : 0; }

// 曲线横轴的长度：优先用物体自己的时长，没有就用一个直观的默认值
function curveDurationFor(obj) {
  const em = obj && obj.emitter;
  if (em && Number.isFinite(em.duration) && em.duration > 0) return em.duration;
  if (em && Number.isFinite(em.burstMs) && em.burstMs > 0) return em.burstMs * 6;
  return 4000;
}

// 半透明色块底衬：与 .checker-bg 同一组令牌（色板覆盖其上时用）
function checkerBg() {
  return `repeating-conic-gradient(${palette('checkerA')} 0 25%, ${palette('checkerB')} 0 50%) 0 0 / 10px 10px`;
}

function el(tag, cls) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  return node;
}

/**
 * 行右侧的**图标槽**（Blender 的行内图标也在值列右边）。
 *
 * 行的排布是 `[标签右对齐] [控件] [图标…]` 三列，所以图标必须**最后** append 到行上、
 * 而不是塞进标签格里。早先关键帧菱形、上下移、删除按钮都在最左边，
 * 读起来像「标签的一部分」，而且标签宽度一变它们就跟着漂。
 */
function rowIcons(row) {
  const box = el('div', 'prow-icons');
  row.appendChild(box);
  return box;
}
function fmt(v) {
  return (typeof v === 'number' && isFinite(v)) ? String(Math.round(v * 100) / 100) : '';
}

/**
 * 一个数值输入格：**轴字母 + 输入框**（X/Y/Z 或 R/G/B/A）。
 *
 * 字母用真 `<span>`（不是 placeholder）——placeholder 一输入就没了，也看不出「这一格是哪个轴」。
 * 三格共用外框（`css/text-tool.css` 的 `.vec3`），所以这里不给输入框任何边框。
 */
function vec3Seg(comp) {
  const seg = el('div', 'vec3-seg');
  if (comp) {
    const lab = el('span', 'vec3-axis');
    lab.textContent = String(comp).toUpperCase();
    seg.appendChild(lab);
  }
  return seg;
}

// —— 当前面板目标 ——
// 普通粒子的轨道按粒子 id 归属（与时间轴树一致）；派生粒子由脚本生成，不参与轨道。
function particleSelIds() {
  const ids = [];
  for (const id of state.selected) {
    const p = getParticle(id);
    if (p && !isDerivedParticle(p)) ids.push(id);
  }
  return ids;
}

function propPanelTarget() {
  // 物体是 v18 的主线，优先于旧的粒子/组选择
  if (state.selectedObject) {
    const obj = getObject(state.selectedObject);
    if (obj) return { kind: 'object', key: trackPrefixFor('object') + obj.id, obj };
  }
  if (state.selectedFunction) return { kind: 'fx', key: 'f:' + state.selectedFunction };
  if (state.selectedText) return { kind: 'text', key: 't:' + state.selectedText };
  const g = selectedGroupName();
  if (g) return { kind: 'group', key: 'g:' + g };
  if (state.selected.size > 0) {
    const ids = particleSelIds();
    return { kind: 'particle', key: ids[0] || [...state.selected][0], ids };
  }
  if (state.selectedCamera) return { kind: 'camera', key: 'c:' + state.selectedCamera };
  return null;
}

// —— 菱形（时间轴轨道开关） ——
function refreshTlAfterToggle() {
  import('./timeline-tree.js').then(m => m.refreshTimelineTree(true)).catch(() => {});
  import('./timeline-layers.js').then(m => m.drawTimelineLayers()).catch(() => {});
  updatePropPanel();
}
// 菱形开关的属主状态：多选粒子时全部点亮才算点亮
function tracksOn(keys, prop) {
  return keys.length > 0 && keys.every(k => isPropEnabled(k, prop));
}
function toggleTrackEnable(keys, prop) {
  if (keys.length === 0) return;
  if (tracksOn(keys, prop)) {
    if (keys.some(k => propHasKeyframes(k, prop))) {
      modalConfirm(t('propPanel.removeTrackTitle'), t('propPanel.removeTrackMsg')).then(ok => {
        if (!ok) return;
        pushUndo();
        for (const k of keys) { removePropTracks(k, prop); setPropEnabled(k, prop, false); }
        refreshTlAfterToggle();
      });
      return;
    }
    for (const k of keys) setPropEnabled(k, prop, false);
  } else {
    for (const k of keys) setPropEnabled(k, prop, true);
  }
  refreshTlAfterToggle();
}
// disabledTitle 非空时禁用按钮（派生粒子没有可加帧的轨道）
function diamondBtn(keys, prop, disabledTitle) {
  const on = tracksOn(keys, prop);
  const b = el('button', 'pp-diamond' + (on ? ' on' : ''));
  b.type = 'button';
  b.textContent = '◆';
  b.disabled = !!disabledTitle;
  b.title = disabledTitle || t(on ? 'propPanel.diamondOff' : 'propPanel.diamondOn');
  b.dataset.key = keys[0] || '';
  b.dataset.prop = prop;
  b._trackKeys = keys;
  b.addEventListener('click', () => toggleTrackEnable(keys, prop));
  return b;
}

// —— 输入行 ——
function bindNumInput(inp, kind, key, prop, comp) {
  inp.dataset.kind = kind;
  inp.dataset.key = key || '';
  inp.dataset.prop = prop;
  inp.dataset.comp = comp;
  inp.addEventListener('input', () => { beginContinuous(); applyNumInput(inp); });
  inp.addEventListener('change', () => endContinuous());
}
function applyNumInput(inp) {
  const v = parseFloat(inp.value);
  if (!isFinite(v)) return;
  const t = Math.round(state.time);
  const prop = inp.dataset.prop, comp = inp.dataset.comp, kind = inp.dataset.kind;
  if (kind === 'particle') {
    for (const id of state.selected) {
      const p = getParticle(id);
      if (!p || isDerivedParticle(p)) continue;
      editValueAtPlayheadInner(id, prop, comp, v, t);
    }
  } else {
    editValueAtPlayheadInner(inp.dataset.key, prop, comp, v, t);
  }
  rebuildPoints();
}

// 旋转类属性行上的 W/L 空间按钮
function spaceBtn(kind, key, which) {
  const b = el('button', 'pp-space');
  b.type = 'button';
  b.dataset.which = which;
  const set = (world) => {
    if (kind === 'particle') {
      for (const id of state.selected) { const p = getParticle(id); if (p) p.spinSpace = world ? 'world' : 'local'; }
    } else if (kind === 'group') {
      state.groupSpinSpace[key.slice(2)] = world ? 'world' : 'local';
      if (which === 'rot') state.groupRotSpace[key.slice(2)] = world ? 'world' : 'local';
    } else if (kind === 'text') {
      const tx = getTextObject(key.slice(2));
      if (tx) { if (which === 'rot') tx.rotSpace = world ? 'world' : 'local'; else tx.spinSpace = world ? 'world' : 'local'; }
    } else if (kind === 'fx') {
      const fx = getFunction(key.slice(2));
      if (fx) { if (which === 'rot') fx.rotSpace = world ? 'world' : 'local'; else fx.spinSpace = world ? 'world' : 'local'; }
    } else if (kind === 'camera') {
      const cam = state.cameras.find(c => c.id === key.slice(2));
      if (cam) cam.rotSpace = world ? 'world' : 'local';
    }
  };
  const current = () => {
    if (kind === 'particle') {
      const sel = currentSelected();
      return sel.length > 0 && sel.every(p => (p.spinSpace || 'local') === 'world');
    }
    if (kind === 'group') return (state[which === 'rot' ? 'groupRotSpace' : 'groupSpinSpace'] && state[which === 'rot' ? 'groupRotSpace' : 'groupSpinSpace'][key.slice(2)] === 'world');
    if (kind === 'text') { const tx = getTextObject(key.slice(2)); return tx && ((which === 'rot' ? tx.rotSpace : tx.spinSpace) === 'world'); }
    if (kind === 'fx') { const fx = getFunction(key.slice(2)); return fx && ((which === 'rot' ? fx.rotSpace : fx.spinSpace) === 'world'); }
    if (kind === 'camera') { const cam = state.cameras.find(c => c.id === key.slice(2)); return cam && cam.rotSpace === 'world'; }
    return false;
  };
  const update = () => { b.textContent = current() ? 'W' : 'L'; b.title = t(current() ? 'rotSpace.world' : 'rotSpace.local'); };
  b.addEventListener('click', () => { pushUndo(); set(!current()); rebuildPoints(); update(); });
  update();
  return b;
}

// 数值属性行（标签右对齐 + XYZ/标量输入 + 右侧图标：菱形 / W-L）
function numericRow(body, { kind, key, keys, prop, title, comps, withSpace, diamondTitle }) {
  const row = el('div', 'prow');
  const lab = el('span', 'prow-label');
  lab.textContent = title;
  row.appendChild(lab);
  const vec = el('div', 'vec3');
  const mk = (comp) => {
    const seg = vec3Seg(comp);
    const inp = el('input', 'pp-num');
    inp.type = 'number';
    inp.step = prop === 'pos' || prop === 'center' || prop === 'target' ? '0.1' : '1';
    bindNumInput(inp, kind, key, prop, comp);
    seg.appendChild(inp);
    vec.appendChild(seg);
  };
  if (comps.length === 0) {
    const seg = vec3Seg(null);
    const inp = el('input', 'pp-num');
    inp.type = 'number';
    inp.step = '1';
    bindNumInput(inp, kind, key, prop, '');
    seg.appendChild(inp);
    vec.appendChild(seg);
  } else {
    comps.forEach(mk);
  }
  row.appendChild(vec);
  const icons = rowIcons(row);
  icons.appendChild(diamondBtn(keys || [key], prop, diamondTitle));
  if (withSpace) icons.appendChild(spaceBtn(kind, key, withSpace));
  body.appendChild(row);
  return row;
}

// 颜色行（十六进制 + 取色器；rgba 四分量）
function colorRow(body, kind, key, title, keys, diamondTitle, onColor) {
  const row = el('div', 'prow');
  const lab = el('span', 'prow-label');
  lab.textContent = title;
  row.appendChild(lab);
  const cw = el('div', 'prow-color');
  const inp = el('input', 'pp-color');
  inp.type = 'text';
  inp.maxLength = 9;
  inp.spellcheck = false;
  inp.dataset.kind = kind;
  inp.dataset.key = key || '';
  inp.dataset.prop = 'col';
  const sw = el('button', 'color-swatch');
  sw.type = 'button';
  sw.title = t('blk.colorPicker');
  const updSwatch = () => {
    const rgba = hexToRgba(inp.value);
    sw.style.background = rgba
      ? 'linear-gradient(' + rgbaToHex(...rgba) + ', ' + rgbaToHex(...rgba) + '), ' + checkerBg()
      : checkerBg();
  };
  inp.addEventListener('input', () => { beginContinuous(); onColor(hexToRgba(inp.value)); updSwatch(); });
  inp.addEventListener('change', () => { endContinuous(); updSwatch(); });
  sw.addEventListener('click', () => {
    const rgba = hexToRgba(inp.value) || [1, 1, 1, 1];
    const rect = sw.getBoundingClientRect();
    pushUndo();
    openColorPicker({
      x: rect.left, y: rect.top,
      rgba,
      onInput: (out) => {
        inp.value = rgbaToHex(out[0], out[1], out[2], out[3]);
        beginContinuous();
        onColor([out[0], out[1], out[2], out[3]]);
        updSwatch();
      },
    });
  });
  cw.appendChild(inp);
  cw.appendChild(sw);
  row.appendChild(cw);
  rowIcons(row).appendChild(diamondBtn(keys || [key], 'col', diamondTitle));
  body.appendChild(row);
  return { inp, sw, updSwatch };
}

// 普通（非动画）行：标签 + 控件
function plainRow(body, labelText, ctrl) {
  const row = el('label', 'row');
  const lab = el('span', '');
  lab.textContent = labelText;
  row.appendChild(lab);
  row.appendChild(ctrl);
  body.appendChild(row);
  return row;
}

// —— 分区（Blender 式折叠面板，§13.6）——
//
// 面板信息密度的关键不是「把字改小」，而是**分类 + 折叠**：
// 一屏只留用户此刻要看的那几类，其余折成一行标题。
// 所以每个分区 = 可点击的标题条 + 内容体，标题条上带折叠箭头。
//
// 折叠状态存 localStorage（按分区 id）：面板每帧可能重建，状态不能只活在 DOM 上。
const PP_SEC_KEY = 'pdraw-pp-sections';
// 默认展开的分区：最常用的那几类。其余默认折起——「一眼能看到全部」不等于「一眼能读到重点」。
// 按**后缀**匹配，这样粒子/函数对象/摄像机面板的 `xxx-transform` 也是默认展开的
// （那些面板里「变换」就是全部内容，折起来等于什么都不显示）。早先只按全名匹配，
// 于是函数对象面板默认只剩一个折起来的标题（截图里一眼看出来）。
const PP_SEC_DEFAULT_OPEN = new Set(['shape', 'sampling', 'transform', 'emitter']);
let ppSecState = null;

// —— 面板的分类标签条（Blender 属性编辑器左侧那排图标；本编辑器放到面板**右缘**）——
//
// 为什么要有它：一个物体的可调项有形状/采样/变换/外观/修改器/发射器/资产库七类、几十个控件，
// 折成一行行标题也还是「一面墙」。Blender 的答案是**一次只看一类**：标签条切换，
// 只渲染当前那一类的分区。标签条放在右缘是用户明确要求的（Blender 在左侧）。
export const PP_TABS = [
  {
    id: 'object',
    labelKey: 'pp.tab.object',
    icon: '<path d="M9 3.2l5 2.9v5.8L9 14.8 4 11.9V6.1z"/><path d="M9 3.2v11.6M4 6.1l5 2.9 5-2.9"/>',
  },
  {
    id: 'modifiers',
    labelKey: 'pp.tab.modifiers',
    icon: '<path d="M11.2 3.4a3.2 3.2 0 0 0-4 4L3.6 11a1.4 1.4 0 0 0 0 2l1.4 1.4a1.4 1.4 0 0 0 2 0l3.6-3.6a3.2 3.2 0 0 0 4-4l-1.8 1.8-2-2z"/>',
  },
  {
    id: 'emitter',
    labelKey: 'pp.tab.emitter',
    icon: '<path d="M9 2.6l1.5 4.1 4.1 1.5-4.1 1.5L9 13.8 7.5 9.7 3.4 8.2l4.1-1.5z"/><path d="M14.2 12.2l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z"/>',
  },
  {
    id: 'library',
    labelKey: 'pp.tab.library',
    icon: '<path d="M2.8 5.6h12.4v2.2H2.8zM3.6 7.8h10.8v6.6H3.6z"/><path d="M7.2 10.4h3.6"/>',
  },
];
const PP_TAB_KEY = 'pdraw-pp-tab';
let ppTabState = null;

function ppTabMap() {
  if (ppTabState) return ppTabState;
  try { ppTabState = { id: localStorage.getItem(PP_TAB_KEY) || 'object' }; }
  catch (e) { ppTabState = { id: 'object' }; }
  return ppTabState;
}
/** 当前分类标签 */
export function ppActiveTab() {
  const id = ppTabMap().id;
  return PP_TABS.some(t2 => t2.id === id) ? id : 'object';
}
export function setPpActiveTab(id) {
  if (!PP_TABS.some(t2 => t2.id === id)) return;
  ppTabMap().id = id;
  try { localStorage.setItem(PP_TAB_KEY, id); } catch (e) { /* 存不了就只活在本会话 */ }
}
/** 纯测试用：丢掉缓存的标签状态 */
export function _resetPpTabs() { ppTabState = null; }

/** 分区 → 它属于哪个标签。除三类专门的分区外，其余都归「物体」。 */
export function ppTabOfSection(secId) {
  if (secId === 'modifiers') return 'modifiers';
  if (secId === 'emitter') return 'emitter';
  if (secId === 'asset-lib') return 'library';
  return 'object';
}

// 本次渲染**实际生效**的标签：通常等于持久化的选择，但当持久化的那个在当前目标下没有
// 内容时（例如从「发射器」标签切到一个没有发射器的物体、或从资产库标签切到有选中物体时）
// 会回退到第一个可用标签。section() 必须按**生效**的这个判，不能按持久化的那个——
// 否则会一块分区都不渲染、面板整片空白（第 62 轮踩过：走查里「在面板改宽度」那条因此
// 连输入框都找不到，Ctrl+Z 于是撤掉的是「新建物体」而不是「改宽度」）。
let ppEffectiveTab = 'object';

function ppSecMap() {
  if (ppSecState) return ppSecState;
  try { ppSecState = JSON.parse(localStorage.getItem(PP_SEC_KEY)) || {}; }
  catch (e) { ppSecState = {}; } // 无 localStorage / 内容损坏时按默认
  return ppSecState;
}

function ppDefaultOpen(id) {
  if (PP_SEC_DEFAULT_OPEN.has(id)) return true;
  for (const k of PP_SEC_DEFAULT_OPEN) if (id.endsWith('-' + k)) return true;
  return false;
}

export function ppSectionOpen(id) {
  const m = ppSecMap();
  if (Object.prototype.hasOwnProperty.call(m, id)) return !!m[id];
  return ppDefaultOpen(id);
}

export function setPpSectionOpen(id, open) {
  const m = ppSecMap();
  m[id] = !!open;
  try { localStorage.setItem(PP_SEC_KEY, JSON.stringify(m)); } catch (e) { /* 存不了就只活在本会话 */ }
}

/** 纯测试用：丢掉缓存的分区状态 */
export function _resetPpSections() { ppSecState = null; }

/**
 * 建一个分区，返回**内容体**（调用方把行 append 到它上面，而不是 panel 上）。
 *
 * 不在当前分类标签里的分区**返回一个游离的 body**（照常 append 行，但不接进面板）：
 * 这样调用方不需要到处判空，也不会出现「少 append 一行就抛异常」。
 *
 * @param {HTMLElement} panel
 * @param {string} id      折叠状态与分类归属的键（同一物体类型下要唯一）
 * @param {string} titleKey i18n 键
 * @param {{extra?:HTMLElement, cls?:string, open?:boolean}} [opts] `open` 覆盖默认展开状态
 *        （用于「有内容才展开」的分区，例如物体真配了发射器时的发射器分区）
 */
function section(panel, id, titleKey, opts = {}) {
  const bodyEl = el('div', 'pp-sec-body');
  if (ppTabOfSection(id) !== ppEffectiveTab) return bodyEl;   // 不在当前标签：不接进 DOM
  const sec = el('div', 'pp-sec' + (opts.cls ? ' ' + opts.cls : ''));
  sec.dataset.secId = id;
  const head = el('button', 'pp-sec-head');
  head.type = 'button';
  const caret = el('span', 'pp-sec-caret');
  const title = el('span', 'pp-sec-title');
  title.textContent = t(titleKey);
  head.append(caret, title);
  if (opts.extra) head.appendChild(opts.extra);
  sec.append(head, bodyEl);
  panel.appendChild(sec);
  const apply = (open) => {
    sec.classList.toggle('collapsed', !open);
    head.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  const stored = ppSecMap();
  const hasStored = Object.prototype.hasOwnProperty.call(stored, id);
  apply(hasStored ? !!stored[id] : (opts.open === true || ppDefaultOpen(id)));
  head.addEventListener('click', () => {
    // 折叠状态取反后再存：这里读的是当前类名，避免「点两次才生效」这类时序问题
    const open = sec.classList.contains('collapsed');
    apply(open);
    setPpSectionOpen(id, open);
  });
  return bodyEl;
}

// —— 各对象类型面板区 ——
function buildTrackRows(body, kind, key, props, opts) {
  const keys = (opts && opts.keys) || [key];
  const diamondTitle = opts && opts.diamondTitle;
  for (const prop of props) {
    if (prop === 'col') {
      colorRow(body, kind, key, t('prop.' + prop), keys, diamondTitle, (rgba) => {
        if (!rgba) return;
        const t0 = Math.round(state.time);
        const comps = ['r', 'g', 'b', 'a'];
        if (kind === 'particle') {
          for (const id of state.selected) {
            const p = getParticle(id);
            if (!p || isDerivedParticle(p)) continue;
            comps.forEach((c, i) => editValueAtPlayheadInner(id, 'col', c, rgba[i], t0));
          }
        } else {
          comps.forEach((c, i) => editValueAtPlayheadInner(key, 'col', c, rgba[i], t0));
        }
        rebuildPoints();
      });
      continue;
    }
    const comps = propComps(key, prop);
    numericRow(body, {
      kind, key, keys, prop, diamondTitle,
      title: prop === 'rot' && kind === 'camera' ? t('prop.rotCam') : t('prop.' + prop),
      comps,
      withSpace: prop === 'spin' ? 'spin' : prop === 'rot' ? 'rot' : null,
    });
  }
  return body;
}

// 寿命行（粒子区与对象区共用结构；change 行为由调用方挂接）
function lifeRowEl() {
  const row = el('label', 'row');
  const lab = el('span', '');
  lab.textContent = t('props.life');
  row.appendChild(lab);
  const inp = el('input', 'pp-num');
  inp.type = 'number'; inp.min = '-1'; inp.step = '1';
  inp.id = 'pp-life';
  inp.title = t('props.lifeHint');
  row.appendChild(inp);
  return { row, inp };
}

function buildParticleSection(body, target) {
  const ids = (target && target.ids) || [];
  // 选中的都是派生粒子时没有可加帧的轨道：菱形禁用并说明原因
  const derivedHint = ids.length === 0 ? t('propPanel.derivedHint') : null;
  if (derivedHint) {
    const hint = el('p', 'hint');
    hint.textContent = derivedHint;
    body.appendChild(hint);
  }
  // 变换（全部分量）与外观分开：波形/关键帧都在变换上，外观是常驻的开关类参数
  const tfBody = section(body, 'particle-transform', 'obj.sec.transform');
  buildTrackRows(tfBody, 'particle', target.key, ['pos', 'rot', 'spin', 'center', 'vel', 'col', 'scl'],
    { keys: ids, diamondTitle: derivedHint });

  const lookBody = section(body, 'particle-look', 'obj.sec.look');
  const glowChk = el('input', 'pp-chk');
  glowChk.type = 'checkbox';
  glowChk.id = 'pp-glow';
  const glowLab = el('label', 'row chk');
  glowLab.appendChild(glowChk);
  const glowTxt = el('span', '');
  glowTxt.textContent = t('props.glow');
  glowLab.appendChild(glowTxt);
  glowChk.addEventListener('change', (ev) => {
    pushUndo();
    currentSelected().forEach(p => { p.glow = ev.target.checked; });
    rebuildPoints();
  });
  lookBody.appendChild(glowLab);

  const lightRow = el('label', 'row');
  const lightLab = el('span', '');
  lightLab.textContent = t('props.light');
  lightRow.appendChild(lightLab);
  const lightInp = el('input', 'pp-num');
  lightInp.type = 'range'; lightInp.min = '0'; lightInp.max = '15'; lightInp.step = '1';
  lightInp.id = 'pp-light';
  lightInp.addEventListener('input', (ev) => {
    beginContinuous();
    const v = parseInt(ev.target.value, 10);
    currentSelected().forEach(p => { p.lightLevel = v; });
    rebuildPoints();
  });
  lightInp.addEventListener('change', endContinuous);
  lightRow.appendChild(lightInp);
  const lightVal = el('span', '');
  lightVal.id = 'pp-light-val';
  lightRow.appendChild(lightVal);
  lookBody.appendChild(lightRow);

  const { row: lifeRow, inp: lifeInp } = lifeRowEl();
  lifeInp.addEventListener('change', () => {
    const v = parseInt(lifeInp.value, 10);
    const life = (isNaN(v) || v < 0) ? -1 : v;
    pushUndo();
    currentSelected().forEach(p => { if (!isDerivedParticle(p)) p.life = life; });
    import('./timeline-layers.js').then(m => m.refreshAllPanelsLight()).catch(() => {});
  });
  lookBody.appendChild(lifeRow);

  const bbRow = el('label', 'row chk');
  const bbChk = el('input', 'pp-chk');
  bbChk.type = 'checkbox';
  bbChk.id = 'pp-billboard';
  bbChk.addEventListener('change', (ev) => {
    pushUndo();
    currentSelected().forEach(p => { if (!isDerivedParticle(p)) p.billboard = ev.target.checked; });
    rebuildPoints();
  });
  bbRow.appendChild(bbChk);
  const bbTxt = el('span', '');
  bbTxt.textContent = t('propPanel.billboard');
  bbRow.appendChild(bbTxt);
  lookBody.appendChild(bbRow);
}

function buildOwnerSection(body, kind, key, withLife) {
  const tfBody = section(body, kind + '-transform', 'obj.sec.transform');
  buildTrackRows(tfBody, kind, key, ['pos', 'rot', 'spin', 'center', 'vel', 'col', 'scl']);
  const lookBody = section(body, kind + '-look', 'obj.sec.look');
  if (withLife) {
    const { row: lifeRow, inp: lifeInp } = lifeRowEl();
    lifeInp.addEventListener('change', () => {
      const v = parseInt(lifeInp.value, 10);
      const life = (isNaN(v) || v < 0) ? -1 : v;
      pushUndo();
      if (kind === 'text') {
        const tx = getTextObject(key.slice(2));
        if (tx) {
          tx.life = life;
          for (const c of tx.chars || []) for (const id of c.particles || []) {
            const p = getParticle(id);
            if (p) p.life = life;
          }
        }
      } else {
        const members = state.groups[key.slice(2)] || [];
        for (const id of members) { const p = getParticle(id); if (p) p.life = life; }
      }
      import('./timeline-layers.js').then(m => m.refreshAllPanelsLight()).catch(() => {});
    });
    lookBody.appendChild(lifeRow);
  }
  const bbRow = el('label', 'row chk');
  const bbChk = el('input', 'pp-chk');
  bbChk.type = 'checkbox';
  bbChk.id = 'pp-billboard';
  bbChk.addEventListener('change', (ev) => {
    pushUndo();
    if (kind === 'text') {
      const tx = getTextObject(key.slice(2));
      if (tx) {
        tx.billboard = ev.target.checked;
        for (const c of tx.chars || []) for (const id of c.particles || []) {
          const p = getParticle(id);
          if (p) p.billboard = ev.target.checked;
        }
      }
    } else {
      const members = state.groups[key.slice(2)] || [];
      for (const id of members) { const p = getParticle(id); if (p) p.billboard = ev.target.checked; }
    }
    rebuildPoints();
  });
  bbRow.appendChild(bbChk);
  const bbTxt = el('span', '');
  bbTxt.textContent = t('propPanel.billboard');
  bbRow.appendChild(bbTxt);
  lookBody.appendChild(bbRow);
}

// —— 文字样式区（改动即时重生成粒子） ——
function textStyleApply(tx, patch) {
  import('./text-tool.js').then(({ applyTextStyle }) => applyTextStyle(tx, patch, true)).catch(() => {});
}
function textStyleEnd() {
  import('./text-tool.js').then(({ endTextStyleEdit }) => endTextStyleEdit()).catch(() => {});
}
function buildTextSection(body, tx) {
  // 文字对象：内容本身就是一个大输入框，折起来等于什么都看不到——
  // 所以这一块**不做折叠**，只借 .pp-sec 的边框/间距保持视觉一致。
  const sec = el('div', 'pp-sec pp-sec-plain');
  const head = el('div', 'pp-sec-head static');
  const title = el('span', 'pp-sec-title');
  title.textContent = t('textObj.createTitle');
  head.appendChild(title);
  sec.appendChild(head);
  body.appendChild(sec);
  body = sec;

  const ta = el('textarea', 'pp-textarea');
  ta.id = 'pp-text-text';
  ta.value = tx.text;
  ta.placeholder = t('textObj.textPlaceholder');
  ta.maxLength = 2000;
  ta.addEventListener('input', () => textStyleApply(tx, { text: ta.value }));
  ta.addEventListener('change', textStyleEnd);
  sec.appendChild(ta);

  const fontSel = el('select', '');
  fontSel.id = 'pp-text-font';
  for (const f of FONT_STACKS) {
    const op = document.createElement('option');
    op.value = f.family;
    op.textContent = t(f.key);
    if (f.family === tx.font) op.selected = true;
    fontSel.appendChild(op);
  }
  const customOpt = document.createElement('option');
  customOpt.value = FONT_CUSTOM;
  customOpt.textContent = t('textObj.fontCustom');
  const isCustom = !FONT_STACKS.some(f => f.family === tx.font);
  if (isCustom) customOpt.selected = true;
  fontSel.appendChild(customOpt);
  const customInp = el('input', '');
  customInp.id = 'pp-text-font-custom';
  customInp.type = 'text';
  customInp.placeholder = t('textObj.fontCustomPlaceholder');
  if (isCustom) customInp.value = tx.font;
  const fontApply = () => {
    const f = fontSel.value === FONT_CUSTOM ? ((customInp.value || '').trim() || tx.font) : fontSel.value;
    customRow.style.display = fontSel.value === FONT_CUSTOM ? '' : 'none';
    textStyleApply(tx, { font: f });
  };
  fontSel.addEventListener('change', fontApply);
  customInp.addEventListener('input', fontApply);
  customInp.addEventListener('change', textStyleEnd);
  plainRow(sec, t('textObj.font'), fontSel);
  // 自定义字体行：仅在选择自定义字体时显示
  const customRow = plainRow(sec, t('textObj.fontCustom'), customInp);
  customRow.id = 'pp-text-font-row';
  customRow.style.display = isCustom ? '' : 'none';

  const sizeInp = el('input', 'pp-num');
  sizeInp.id = 'pp-text-size';
  sizeInp.type = 'number'; sizeInp.min = '4'; sizeInp.max = '256'; sizeInp.step = '1';
  sizeInp.value = tx.fontSize;
  sizeInp.addEventListener('input', () => textStyleApply(tx, { fontSize: parseFloat(sizeInp.value) }));
  sizeInp.addEventListener('change', textStyleEnd);
  plainRow(sec, t('textObj.fontSize'), sizeInp);

  const weightSel = el('select', '');
  weightSel.id = 'pp-text-weight';
  for (const w of WEIGHTS) {
    const op = document.createElement('option');
    op.value = w;
    op.textContent = t(w === 'bold' ? 'textObj.weightBold' : 'textObj.weightNormal');
    if (w === tx.weight) op.selected = true;
    weightSel.appendChild(op);
  }
  weightSel.addEventListener('change', () => textStyleApply(tx, { weight: weightSel.value }));
  weightSel.addEventListener('change', textStyleEnd);
  plainRow(sec, t('textObj.weight'), weightSel);

  const italicChk = el('input', '');
  italicChk.id = 'pp-text-italic';
  italicChk.type = 'checkbox';
  italicChk.checked = !!tx.italic;
  italicChk.addEventListener('change', () => textStyleApply(tx, { italic: italicChk.checked }));
  italicChk.addEventListener('change', textStyleEnd);
  plainRow(sec, t('textObj.italic'), italicChk);

  const colRow = el('div', 'row');
  const colLab = el('span', '');
  colLab.textContent = t('textObj.color');
  colRow.appendChild(colLab);
  const colInp = el('input', 'pp-color');
  colInp.id = 'pp-text-col';
  colInp.type = 'text';
  colInp.maxLength = 9;
  colInp.spellcheck = false;
  colInp.value = rgbaToHex(tx.color[0], tx.color[1], tx.color[2], tx.color[3]);
  const colSw = el('button', 'color-swatch');
  colSw.id = 'pp-text-colsw';
  colSw.type = 'button';
  colSw.title = t('blk.colorPicker');
  const updColSw = () => {
    const rgba = hexToRgba(colInp.value);
    colSw.style.background = rgba
      ? 'linear-gradient(' + rgbaToHex(...rgba) + ', ' + rgbaToHex(...rgba) + '), ' + checkerBg()
      : checkerBg();
  };
  colInp.addEventListener('input', () => { const rgba = hexToRgba(colInp.value); if (rgba) textStyleApply(tx, { color: rgba }); updColSw(); });
  colInp.addEventListener('change', () => { textStyleEnd(); updColSw(); });
  colSw.addEventListener('click', () => {
    const rgba = hexToRgba(colInp.value) || [1, 1, 1, 1];
    const rect = colSw.getBoundingClientRect();
    pushUndo();
    openColorPicker({
      x: rect.left, y: rect.top,
      rgba,
      onInput: (out) => {
        colInp.value = rgbaToHex(out[0], out[1], out[2], out[3]);
        textStyleApply(tx, { color: [out[0], out[1], out[2], out[3]] });
        updColSw();
      },
    });
  });
  updColSw();
  colRow.appendChild(colInp);
  colRow.appendChild(colSw);
  sec.appendChild(colRow);

  const strokeChk = el('input', '');
  strokeChk.id = 'pp-text-stroke';
  strokeChk.type = 'checkbox';
  strokeChk.checked = !!(tx.strokeColor && tx.strokeWidth > 0);
  strokeChk.addEventListener('change', () => {
    textStyleApply(tx, strokeChk.checked ? { strokeColor: tx.strokeColor || [1, 1, 1, 1], strokeWidth: tx.strokeWidth > 0 ? tx.strokeWidth : 2 } : { strokeColor: null, strokeWidth: 0 });
  });
  strokeChk.addEventListener('change', textStyleEnd);
  plainRow(sec, t('textObj.stroke'), strokeChk);

  const swInp = el('input', 'pp-num');
  swInp.id = 'pp-text-sw';
  swInp.type = 'number'; swInp.min = '1'; swInp.max = '32'; swInp.step = '1';
  swInp.value = tx.strokeWidth > 0 ? tx.strokeWidth : 2;
  swInp.disabled = !strokeChk.checked;
  swInp.addEventListener('input', () => textStyleApply(tx, { strokeWidth: parseFloat(swInp.value) }));
  swInp.addEventListener('change', textStyleEnd);
  strokeChk.addEventListener('change', () => { swInp.disabled = !strokeChk.checked; });
  plainRow(sec, t('textObj.strokeWidth'), swInp);

  const scInp = el('input', 'pp-color');
  scInp.id = 'pp-text-sc';
  scInp.type = 'text';
  scInp.maxLength = 9;
  scInp.spellcheck = false;
  scInp.value = tx.strokeColor ? rgbaToHex(...tx.strokeColor) : '#ffffffff';
  scInp.disabled = !strokeChk.checked;
  scInp.addEventListener('input', () => { const rgba = hexToRgba(scInp.value); if (rgba) textStyleApply(tx, { strokeColor: rgba }); });
  scInp.addEventListener('change', textStyleEnd);
  strokeChk.addEventListener('change', () => { scInp.disabled = !strokeChk.checked; });
  plainRow(sec, t('textObj.strokeColor'), scInp);

  const alignSel = el('select', '');
  alignSel.id = 'pp-text-align';
  for (const a of ALIGNS) {
    const op = document.createElement('option');
    op.value = a;
    op.textContent = t('textObj.align' + a[0].toUpperCase() + a.slice(1));
    if (a === tx.align) op.selected = true;
    alignSel.appendChild(op);
  }
  alignSel.addEventListener('change', () => textStyleApply(tx, { align: alignSel.value }));
  alignSel.addEventListener('change', textStyleEnd);
  plainRow(sec, t('textObj.align'), alignSel);

  const lhInp = el('input', 'pp-num');
  lhInp.id = 'pp-text-lh';
  lhInp.type = 'number'; lhInp.min = '0.5'; lhInp.max = '4'; lhInp.step = '0.1';
  lhInp.value = tx.lineHeight;
  lhInp.addEventListener('input', () => textStyleApply(tx, { lineHeight: parseFloat(lhInp.value) }));
  lhInp.addEventListener('change', textStyleEnd);
  plainRow(sec, t('textObj.lineHeight'), lhInp);

  const lsInp = el('input', 'pp-num');
  lsInp.id = 'pp-text-ls';
  lsInp.type = 'number'; lsInp.min = '-8'; lsInp.max = '64'; lsInp.step = '1';
  lsInp.value = tx.letterSpacing;
  lsInp.addEventListener('input', () => textStyleApply(tx, { letterSpacing: parseFloat(lsInp.value) }));
  lsInp.addEventListener('change', textStyleEnd);
  plainRow(sec, t('textObj.letterSpacing'), lsInp);

  body.appendChild(sec);
}

function buildFxSection(body) {
  const tfBody = section(body, 'fx-transform', 'obj.sec.transform');
  buildTrackRows(tfBody, 'fx', propPanelTarget().key, ['pos', 'rot', 'spin', 'center', 'scl']);
}

function buildCameraSection(body) {
  const tfBody = section(body, 'camera-transform', 'obj.sec.transform');
  buildTrackRows(tfBody, 'camera', propPanelTarget().key, ['pos', 'rot', 'target', 'fov']);
}

// —— 物体面板（v18）——
// 参数表单由注册表 + 图元参数表驱动：加图元或改参数定义，这里不用动。
// 数值控件按定义给出的 min/max/step 生成，输入即生效（与属性面板其他行一致）。
/**
 * 形状/采样参数的**唯一**写法。
 *
 * 为什么要同时写两处：图存在时求值走图（图是权威），但 `obj.params`/`obj.sampling`
 * 还被结构树、导出、统计读着——只写一边就会出现「面板显示 A、视口画的是 B」。
 * 一条命令里同时带上 `params`/`sampling` 与 `graph`，所以撤销仍然是一步。
 *
 * 这里也是「改半径不生效」那个缺陷的收口：面板上的形状参数必须落到**真正在求值的那一处**。
 */
function commitObjectParam(obj, key, value) {
  const SAMPLE_KEYS = new Set(['method', 'density', 'jitter', 'seed']);
  const isSample = SAMPLE_KEYS.has(key);
  const primKeys = new Set(Object.keys(PRIMITIVE_PARAMS[obj.params && obj.params.primitive] || {}));
  const isShape = key === 'primitive' || primKeys.has(key);

  const nextParams = { ...obj.params };
  const nextSampling = { ...(obj.sampling || {}) };
  if (isSample) nextSampling[key] = value;
  else nextParams[key] = value;

  const patch = isSample ? { sampling: nextSampling } : { params: nextParams };
  const chain = chainForObject(obj);
  const node = isSample ? chain.sample : chain.source;
  if (chain && !chain.virtual && node && node.id) {
    // 图里对应的节点也要改：形状 → 源节点的 primitive/args；采样 → 采样节点的那四个参数
    let nodePatch;
    if (isSample) {
      nodePatch = { [key]: value };
    } else if (key === 'primitive') {
      nodePatch = { primitive: value };
    } else {
      nodePatch = { args: { ...((node.params && node.params.args) || {}), [key]: value } };
    }
    patch.graph = {
      ...obj.graph,
      nodes: obj.graph.nodes.map(n => (n.id === node.id ? { ...n, params: { ...n.params, ...nodePatch } } : n)),
    };
  }
  // 名字固定、键集合固定（图在时才多一个 graph 键），连续拖动才会合并成一步
  applyCommand(cmdSetObjectField(obj.id, patch, { name: 'obj.shape', coalesce: true }));
  refreshAfterObjectEdit();
}

// 采样参数住在 `obj.sampling`，形状参数住在 `obj.params`。
// 读的时候必须跟着走一遍这个路由——早先统一读 `obj.params[key]`，于是面板对采样参数
// **永远显示默认值**（示例物体的密度是 10.46，面板上写着 8），改过之后也不刷新。
const SAMPLE_PARAM_KEYS = new Set(['method', 'density', 'jitter', 'seed']);

function readObjectParam(obj, key, def) {
  if (SAMPLE_PARAM_KEYS.has(key)) {
    const s = obj.sampling || {};
    return s[key] != null ? s[key] : def.def;
  }
  return obj.params[key] != null ? obj.params[key] : def.def;
}

function objectParamControl(body, obj, key, def) {
  const row = el('div', 'prow');
  const head = el('div', 'prow-head');
  const lab = el('span', 'prow-label');
  lab.textContent = t('obj.param.' + key);
  head.appendChild(lab);
  row.appendChild(head);

  const wrap = el('div', 'vec3');
  const seg = el('div', 'vec3-seg');

  const commit = (value) => commitObjectParam(obj, key, value);

  if (typeof def.def === 'boolean') {
    const cb = el('input', 'pp-check');
    cb.type = 'checkbox';
    cb.checked = readObjectParam(obj, key, def) === true;
    cb.addEventListener('change', () => commit(cb.checked));
    seg.appendChild(cb);
  } else {
    const inp = el('input', 'pp-num');
    inp.type = 'number';
    inp.dataset.objParam = key;
    if (def.min != null) inp.min = String(def.min);
    if (def.max != null) inp.max = String(def.max);
    if (def.step != null) inp.step = String(def.step);
    inp.value = String(readObjectParam(obj, key, def));
    inp.addEventListener('input', () => {
      const v = Number(inp.value);
      if (!Number.isFinite(v)) return;
      let n = def.int ? Math.round(v) : v;
      if (def.min != null) n = Math.max(def.min, n);
      if (def.max != null) n = Math.min(def.max, n);
      commit(n);
    });
    seg.appendChild(inp);
  }
  wrap.appendChild(seg);
  row.appendChild(wrap);
  body.appendChild(row);
}

/**
 * 物体外观（§4.2）：`obj.look` 的颜色 / 数值 / 开关三行。
 * 全部走 `cmdSetObjectField`（一条命令、可撤销），与其它物体字段一致。
 */
function objectLookColorRow(body, obj) {
  const row = el('div', 'prow');
  const head = el('div', 'prow-head');
  const lab = el('span', 'prow-label');
  lab.textContent = t('obj.param.color');
  head.appendChild(lab);
  row.appendChild(head);
  const c = (obj.look && Array.isArray(obj.look.color)) ? obj.look.color : [1, 1, 1, 1];
  const inp = document.createElement('input');
  inp.type = 'color';
  inp.className = 'pp-color';
  inp.value = rgbaToHex(c[0], c[1], c[2], c[3]);
  inp.addEventListener('change', () => {
    const rgba = hexToRgba(inp.value);
    applyCommand(cmdSetObjectField(obj.id, {
      look: { ...(obj.look || {}), color: [rgba[0], rgba[1], rgba[2], rgba[3]] },
    }, { name: 'obj.look', coalesce: false }));
    refreshAfterObjectEdit();
    refreshPropPanel();
  });
  row.appendChild(inp);
  body.appendChild(row);
}

function objectLookNumRow(body, obj, key, labelKey, def) {
  const row = el('div', 'prow');
  const head = el('div', 'prow-head');
  const lab = el('span', 'prow-label');
  lab.textContent = t(labelKey);
  head.appendChild(lab);
  row.appendChild(head);
  const cur = obj.look && obj.look[key] != null ? obj.look[key] : def.def;
  const inp = document.createElement('input');
  inp.type = 'number';
  inp.className = 'pp-num';
  inp.min = String(def.min);
  inp.max = String(def.max);
  inp.step = String(def.step);
  inp.value = String(cur);
  const commit = () => {
    let v = Number(inp.value);
    if (!Number.isFinite(v)) v = def.def;
    if (def.int) v = Math.round(v);
    v = Math.min(def.max, Math.max(def.min, v));
    applyCommand(cmdSetObjectField(obj.id, {
      look: { ...(obj.look || {}), [key]: v },
    }, { name: 'obj.look.' + key }));
    refreshAfterObjectEdit();
  };
  inp.addEventListener('change', commit);
  row.appendChild(inp);
  body.appendChild(row);
}

function objectLookToggleRow(body, obj, key, labelKey) {
  const row = el('div', 'prow');
  const head = el('div', 'prow-head');
  const lab = el('span', 'prow-label');
  lab.textContent = t(labelKey);
  head.appendChild(lab);
  row.appendChild(head);
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = !!(obj.look && obj.look[key]);
  cb.addEventListener('change', () => {
    applyCommand(cmdSetObjectField(obj.id, {
      look: { ...(obj.look || {}), [key]: cb.checked },
    }, { name: 'obj.look.' + key, coalesce: false }));
    refreshAfterObjectEdit();
  });
  row.appendChild(cb);
  body.appendChild(row);
}

/** 一行浅色说明（表驱动的提示都用它，别再各写一套样式） */
function apiHintRow(body, textKey) {
  const p = el('p', 'hint');
  p.textContent = t(textKey);
  body.appendChild(p);
}

/**
 * 形状分区里的「网格资产」两行：选择资产 + 导入/移除（§4.4）。
 * 资产是**工程级**数据（多个物体可以共用同一个模型），所以导入放在这里而不是物体参数里：
 * 用户的心智是「先把这个模型导进工程，再让物体用它」。
 */
function meshAssetRows(body, obj) {
  const assets = listMeshAssets();
  const row = el('div', 'prow');
  const head = el('div', 'prow-head');
  const lab = el('span', 'prow-label');
  lab.textContent = t('obj.param.meshAsset');
  head.appendChild(lab);
  row.appendChild(head);

  const sel = el('select', 'pp-select');
  const none = document.createElement('option');
  none.value = '';
  none.textContent = t('obj.meshAsset.none');
  sel.appendChild(none);
  for (const a of assets) {
    const op = document.createElement('option');
    op.value = a.id;
    op.textContent = a.name;
    if (a.id === obj.meshAsset) op.selected = true;
    sel.appendChild(op);
  }
  if (obj.meshAsset && !findMeshAsset(obj.meshAsset)) {
    // 资产被删了：明确列出来，别让下拉悄悄回到「无」
    const op = document.createElement('option');
    op.value = obj.meshAsset;
    op.textContent = t('obj.meshAsset.missing');
    op.selected = true;
    sel.appendChild(op);
  }
  sel.addEventListener('change', () => {
    applyCommand(cmdSetObjectField(obj.id, { meshAsset: sel.value || null }, { name: 'obj.meshAsset', coalesce: false }));
    // 挂上资产时采样方式默认切到「棱」：导入模型做棱线是最常见的用法，
    // 而且资产的顶点密度与「表面」采样的默认值往往不匹配（会得到几万个点）
    if (sel.value) {
      const a = findMeshAsset(sel.value);
      applyCommand(cmdSetObjectField(obj.id, {
        sampling: { ...(obj.sampling || {}), method: 'edge' },
      }, { name: 'obj.sampler', coalesce: false }));
      void a;
    }
    refreshAfterObjectEdit();
    refreshPropPanel();
  });
  row.appendChild(sel);
  body.appendChild(row);

  const actRow = el('div', 'prow');
  const actHead = el('div', 'prow-head');
  const actLab = el('span', 'prow-label');
  actLab.textContent = t('obj.meshAsset.import');
  actHead.appendChild(actLab);
  actRow.appendChild(actHead);
  const file = el('input', 'pp-file');
  file.type = 'file';
  file.accept = '.obj';
  file.addEventListener('change', () => {
    const f = file.files && file.files[0];
    if (!f) return;
    void importMeshFileInto(f, obj.id).then(() => {
      refreshAfterObjectEdit();
      refreshPropPanel();
    });
  });
  actRow.appendChild(file);
  body.appendChild(actRow);

  // 资产清单（工程级）：列出每个资产的规模与引用数，可删
  if (assets.length) {
    for (const a of assets) {
      const r = el('div', 'prow pp-row-head');
      const l = el('span', 'prow-label');
      l.textContent = a.name + ' · ' + assetSummary(a);
      r.appendChild(l);
      const del = el('button', 'pp-mini');
      del.type = 'button';
      del.textContent = '✕';
      del.title = t('obj.meshAsset.removeHint');
      del.addEventListener('click', () => {
        removeMeshAsset(a.id);
        // 引用它的物体不改形状、只把引用留空（避免「删个资产把形状换了」的错觉）
        for (const o of listObjects()) {
          if (o.meshAsset === a.id) applyCommand(cmdSetObjectField(o.id, { meshAsset: null }, { name: 'obj.meshAsset', coalesce: false }));
        }
        refreshAfterObjectEdit();
        refreshPropPanel();
      });
      rowIcons(r).appendChild(del);
      body.appendChild(r);
    }
  }
}

/** 读文件 → 解析 → 登记资产 → 挂到物体上（IO 收在这里，面板只管触发） */
async function importMeshFileInto(file, objId) {
  const text = await file.text();
  const r = importObjAsset(text, file.name);
  if (!r.ok) {
    void modalAlert(t('obj.meshAsset.failed'), r.reason || '');
    return null;
  }
  applyCommand(cmdSetObjectField(objId, {
    meshAsset: r.asset.id,
    // 顶点型资产（没有面）只能按顶点采样；有面的按棱采样
    sampling: { ...(getObject(objId).sampling || {}), method: r.vertexOnly ? 'vertex' : 'edge' },
  }, { name: 'obj.meshAsset', coalesce: false }));
  return r.asset;
}

function objectSelectRow(body, obj, key, labelKey, options, labelPrefix) {  const row = el('div', 'prow');
  const head = el('div', 'prow-head');
  const lab = el('span', 'prow-label');
  lab.textContent = t(labelKey);
  head.appendChild(lab);
  row.appendChild(head);

  const sel = el('select', 'pp-select');
  const current = key === 'method' ? (obj.sampling && obj.sampling.method) : obj.params[key];
  for (const opt of options) {
    const op = document.createElement('option');
    op.value = opt;
    op.textContent = t(labelPrefix + opt);
    if (opt === current) op.selected = true;
    sel.appendChild(op);
  }
  sel.addEventListener('change', () => {
    if (key === 'method') {
      commitObjectParam(obj, 'method', sel.value);
      return;
    }
    // 换图元要同时换成该图元的默认参数，否则会留下上一个图元的键。
    // 走 commitObjectParam 的批量版本：params 与图里的源节点一起换（否则换完形状还是旧的）。
    const def = getObjectType('mesh').defaultParams({ primitive: sel.value });
    const nextParams = { ...def };
    const chain = chainForObject(obj);
    const node = chain && chain.source;
    const patch = { params: nextParams };
    if (chain && !chain.virtual && node && node.id) {
      const args = { ...nextParams };
      delete args.primitive;
      patch.graph = {
        ...obj.graph,
        nodes: obj.graph.nodes.map(n => (n.id === node.id ? { ...n, params: { ...n.params, primitive: sel.value, args } } : n)),
      };
    }
    applyCommand(cmdSetObjectField(obj.id, patch, { name: 'obj.primitive', coalesce: false }));
    refreshAfterObjectEdit();
  });
  row.appendChild(sel);
  body.appendChild(row);
}

/**
 * 实例面板：只读摘要 + 断开链接（§4.3）。
 * 名字仍然可改（名字是**每实例**的），其余字段一律继承自定义。
 */
function buildInstanceSection(body, obj) {
  const def = instanceDefinition(obj);
  const idBlock = el('div', 'pp-id');
  const idName = el('div', 'pp-id-name');
  idName.textContent = objectDisplayName(obj, (k, n) => tf(k, n));
  idBlock.appendChild(idName);
  const typeTag = el('div', 'pp-id-type');
  typeTag.textContent = t(typeLabelKey(obj.type)) + ' · ' + t('obj.instance');
  idBlock.appendChild(typeTag);
  body.appendChild(idBlock);

  const nameRow = el('div', 'prow');
  // 标签包一层 `.prow-head`：它与其它属性行（`objectParamControl` 建的）形状一致，
  // 实测也是它的标签正好落在固定标签列的右边缘上（直接挂 span 会差 5px）。
  const nameHead = el('div', 'prow-head');
  const nameLab = el('span', 'prow-label');
  nameLab.textContent = t('propPanel.name');
  nameHead.appendChild(nameLab);
  nameRow.appendChild(nameHead);
  const nameInp = el('input', 'pp-text');
  nameInp.type = 'text';
  nameInp.maxLength = 64;
  nameInp.value = obj.name || '';
  nameInp.addEventListener('change', () => {
    if ((obj.name || '') === nameInp.value) return;
    applyCommand(cmdRenameObject(obj.id, nameInp.value));
    refreshAfterObjectEdit();
  });
  nameRow.appendChild(nameInp);
  body.appendChild(nameRow);

  const defBody = section(body, 'instance', 'obj.sec.instance', { open: true });
  const row = el('div', 'prow pp-row-head');
  const lab = el('span', 'prow-label');
  lab.textContent = def
    ? tf('obj.instanceOf', def.name || objectDisplayName(def, (k, n) => tf(k, n)))
    : t('obj.instanceMissing');
  row.appendChild(lab);
  const unlink = el('button', 'pp-mini');
  unlink.type = 'button';
  unlink.textContent = '⛓';
  unlink.title = t('obj.unlinkInstanceHint');
  unlink.addEventListener('click', () => {
    const r = unlinkInstanceUI(obj.id);
    if (!r.ok) void modalAlert(t('obj.unlinkInstance'), r.reason || '');
    refreshPropPanel();
  });
  rowIcons(row).appendChild(unlink);
  defBody.appendChild(row);

  // 只读摘要：点数与采样方式（用户至少要知道「它现在是什么规模」）
  const est = objectStats(def || obj);
  const info = el('p', 'hint');
  info.textContent = est && est.kind === 'ok'
    ? tf('obj.count', est.particles) + ' · ' + t('obj.sample.' + (est.method || 'surface'))
    : t('obj.instanceMissing');
  defBody.appendChild(info);
  const note = el('p', 'hint');
  note.textContent = t('obj.instanceNote');
  defBody.appendChild(note);
}

// —— 网格编辑分区（编辑模式 + 有可编辑网格时）——
// 只放三样东西：元素模式（与 1/2/3 同源）、规模与选中数、一条出口（回到参数化）。
// 算子入口放在**右键菜单**里（与 Blender 的上下文菜单一致），面板不重复摆一排按钮。
function buildMeshEditSection(body, obj) {
  const secBody = section(body, 'mesh-edit', 'mesh.sec', { open: true });
  const stats = editableMeshStats(obj);
  if (!stats) return;

  const info = el('p', 'hint');
  info.textContent = tf('mesh.stats', stats.vertices, stats.edges, stats.faces);
  secBody.appendChild(info);

  // 元素模式：三个按钮，当前那个高亮（点一下 = 按 1/2/3）
  const modeRow = el('div', 'prow pp-row-head');
  const modeLab = el('span', 'prow-label');
  modeLab.textContent = t('mesh.elementMode');
  modeRow.appendChild(modeLab);
  const icons = rowIcons(modeRow);
  const mode = getElementMode();
  for (const m of ['vertex', 'edge', 'face']) {
    const b = el('button', 'pp-mini');
    b.type = 'button';
    b.textContent = t('mode.el.' + m);
    b.title = t('mode.el.' + m);
    b.classList.toggle('active', mode === m);
    b.addEventListener('click', () => { setElementMode(m); refreshPropPanel(); });
    icons.appendChild(b);
  }
  secBody.appendChild(modeRow);

  // 选中数
  const selRow = el('div', 'prow pp-row-head');
  const selLab = el('span', 'prow-label');
  const n = selectedElementCount();
  selLab.textContent = n > 0 ? tf('mesh.selectedN', n, t('mode.el.' + mode)) : t('mesh.selectedNone');
  selRow.appendChild(selLab);
  secBody.appendChild(selRow);

  const hint = el('p', 'hint');
  hint.textContent = t('mesh.hint');
  secBody.appendChild(hint);

  // 出口：回到参数化（丢网格编辑）。可撤销，所以不怕点错。
  const backRow = el('div', 'prow pp-row-head');
  const backLab = el('span', 'prow-label');
  backLab.textContent = t('mesh.backToParams');
  backRow.appendChild(backLab);
  const back = el('button', 'pp-mini');
  back.type = 'button';
  back.textContent = '↺';
  back.title = t('mesh.backToParams');
  back.addEventListener('click', () => {
    clearEditableMesh(obj.id);
    afterObjectChange();
    refreshPropPanel();
  });
  rowIcons(backRow).appendChild(back);
  secBody.appendChild(backRow);
}
function buildObjectSection(body, objRaw) {
  // 实例（§4.3）：形状/采样/外观/图都在定义上，实例自己的字段是空的。
  // 所以**不给可编辑行**——给了也没用（写进去的字段会被解析时覆盖掉，
  // 「改了没反应」正是这份文档反复要消灭的那类缺陷）。
  // 这里只给：我是谁、我跟着谁、我现在多大，以及「断开链接」这条出口。
  if (objRaw.instanceOf) { buildInstanceSection(body, objRaw); return; }
  // 编辑模式 + 这个物体已经有可编辑网格 → 头顶插一个「网格编辑」分区（§7.1.3.4）：
  // 元素模式切换（与 1/2/3 同一件事）、规模统计、选中数、回到参数化。
  // 放进「物体」标签里（它属于这个物体，不是工程级的东西）。
  if (isEditableMode() && objRaw.editMesh) buildMeshEditSection(body, objRaw);
  const obj = objRaw;
  const desc = getObjectType(obj.type);

  // 名字 = 面板顶部的「ID 块」（Blender 的 ID 数据块就在最上面），不是可折叠分区：
  // 它是「我在改谁」的答案，任何时候都该看得见。
  const idBlock = el('div', 'pp-id');
  const idName = el('div', 'pp-id-name');
  idName.textContent = objectDisplayName(obj, (k, n) => tf(k, n));
  idBlock.appendChild(idName);
  const typeTag = el('div', 'pp-id-type');
  typeTag.textContent = t(typeLabelKey(obj.type));
  idBlock.appendChild(typeTag);
  body.appendChild(idBlock);

  const nameRow = el('div', 'prow');
  // 标签包一层 `.prow-head`：它与其它属性行（`objectParamControl` 建的）形状一致，
  // 实测也是它的标签正好落在固定标签列的右边缘上（直接挂 span 会差 5px）。
  const nameHead = el('div', 'prow-head');
  const nameLab = el('span', 'prow-label');
  nameLab.textContent = t('propPanel.name');
  nameHead.appendChild(nameLab);
  nameRow.appendChild(nameHead);
  const nameInp = el('input', 'pp-text');
  nameInp.type = 'text';
  nameInp.maxLength = 64;
  nameInp.value = obj.name || '';
  nameInp.placeholder = objectDisplayName(obj, (k, n) => tf(k, n));
  nameInp.addEventListener('change', () => {
    if ((obj.name || '') === nameInp.value) return;
    applyCommand(cmdRenameObject(obj.id, nameInp.value));
    refreshAfterObjectEdit();
  });
  nameRow.appendChild(nameInp);
  body.appendChild(nameRow);

  // 形状参数（图元 + 该图元的参数）
  const canSample = Array.isArray(desc.samplers) && desc.samplers.length > 0;
  if (obj.type === 'mesh') {
    const shapeBody = section(body, 'shape', 'obj.sec.shape');
    // 网格资产（§4.4）：挂了资产就**以资产为准**，图元那几行收进「退路」说明里——
    // 不然用户会以为「改了半径没反应」（实际是资产覆盖了图元）。
    meshAssetRows(shapeBody, obj);
    if (!obj.meshAsset) {
      objectSelectRow(shapeBody, obj, 'primitive', 'obj.param.primitive', PRIMITIVES, 'obj.primitive.');
      const defs = PRIMITIVE_PARAMS[obj.params.primitive] || {};
      for (const [key, def] of Object.entries(defs)) objectParamControl(shapeBody, obj, key, def);
    }
  }

  // 采样
  if (canSample) {
    const sampBody = section(body, 'sampling', 'obj.sec.sampling');
    if (desc.samplers.length > 1) {
      objectSelectRow(sampBody, obj, 'method', 'obj.param.method', desc.samplers, 'obj.sample.');
    }
    objectParamControl(sampBody, obj, 'density', { def: 8, min: 0.5, max: 64, step: 0.5 });
    objectParamControl(sampBody, obj, 'jitter', { def: 0, min: 0, max: 1, step: 0.05 });
    objectParamControl(sampBody, obj, 'seed', { def: 0, min: -2147483648, max: 2147483647, step: 1, int: true });
  }

  // 外观（§4.2）：物体自己的粒子长什么样。视口与导出都用它——只在导出里生效的外观
  // 等于让用户闭着眼调。建了图时图的输出节点优先级更高，面板里给一句说明。
  if (canSample) {
    const lookBody = section(body, 'look', 'obj.sec.look');
    objectLookColorRow(lookBody, obj);
    objectLookNumRow(lookBody, obj, 'scale', 'obj.param.scale', { def: 1, min: 0, max: 64, step: 0.05 });
    objectLookNumRow(lookBody, obj, 'light', 'obj.param.light', { def: 0, min: 0, max: 15, step: 1, int: true });
    objectLookToggleRow(lookBody, obj, 'glow', 'obj.param.glow');
    objectLookNumRow(lookBody, obj, 'life', 'obj.param.life', { def: -1, min: -1, max: 600000, step: 100, int: true });
    apiHintRow(lookBody, 'obj.lookGraphNote');
  }

  // 修改器栈（阶段 2）：单链图的 UI 视图。**与发射器互不影响**——
  // 它作用在「点云怎么生成」这一段，发射器管的是「点怎么动」那一段，
  // 物体同时有图和发射器是完全正常的（§4.2 的字段表里两者并列）。
  // 早先把修改器栈塞在「没有发射器时」的分支里，于是开了发射器的物体根本看不到它（踩过）。
  if (canSample) buildModifierSection(body, obj);

  // 发射器 + 行为（Phase 1）：不走几何采样，改用「排布铺点 + 行为逐帧改」
  if (canSample) buildEmitterSection(body, obj);

  // 变换（数值精确定位；与时间轴的关键帧求值共用同一份基础值）
  if (obj.transform) {
    const tfBody = section(body, 'transform', 'obj.sec.transform');
    for (const [prop, comps] of [['pos', ['x', 'y', 'z']], ['rot', ['x', 'y', 'z']], ['scl', ['x', 'y', 'z']]]) {
      const row = el('div', 'prow');
      const rh = el('div', 'prow-head');
      const rl = el('span', 'prow-label');
      rl.textContent = t('prop.' + prop);
      rh.appendChild(rl);
      row.appendChild(rh);
      const vec = el('div', 'vec3');
      for (const comp of comps) {
        const seg = vec3Seg(comp);
        const inp = el('input', 'pp-num');
        inp.type = 'number';
        inp.step = prop === 'scl' ? '0.1' : '0.1';
        inp.dataset.objProp = prop;
        inp.dataset.objComp = comp;
        inp.value = fmt(obj.transform[prop][['x', 'y', 'z'].indexOf(comp)]);
        inp.addEventListener('input', () => {
          const v = Number(inp.value);
          if (!Number.isFinite(v)) return;
          const next = obj.transform[prop].slice();
          next[['x', 'y', 'z'].indexOf(comp)] = v;
          applyCommand(cmdSetTransform(obj.id, { [prop]: next }));
          refreshAfterObjectEdit();
        });
        seg.appendChild(inp);
        vec.appendChild(seg);
      }
      row.appendChild(vec);
      tfBody.appendChild(row);
    }
  }

  // 粒子数反馈：面板上直接看得到代价，不用等导出。
  // 放在 ID 块下面（不是面板末尾）——它是「这个物体现在多重」的状态，属于抬头信息。
  const st = objectStats(obj);
  const info = el('p', 'hint pp-stat');
  if (st.kind === 'error') info.textContent = t('obj.genError') + st.error;
  else if (st.kind === 'ok') {
    info.textContent = st.truncated ? tf('obj.countTruncated', st.particles) : tf('obj.count', st.particles);
    if (!st.exact) info.textContent += ' · ' + t('obj.voxelApprox');
  }
  if (info.textContent) idBlock.appendChild(info);

  // 雕刻笔刷参数（§7.1 雕刻模式）：**只在该模式下出现**——别的模式下调它没有意义，
  // 面板只显示当前上下文用得上的（Blender 的头部工具栏也是这个做法）。
  if (getMode() === 'sculpt') {
    const brush = state.brush || {};
    const brushRow = el('div', 'prow');
    const brushHead = el('div', 'prow-head');
    const brushLab = el('span', 'prow-label');
    brushLab.textContent = t('prop.brush');
    brushHead.appendChild(brushLab);
    brushRow.appendChild(brushHead);
    body.appendChild(brushRow);
    const numRow = (labelKey, key, min, max, step) => {
      const row = el('div', 'prow');
      const head = el('div', 'prow-head');
      const lab = el('span', 'prow-label');
      lab.textContent = t(labelKey);
      head.appendChild(lab);
      row.appendChild(head);
      const inp = document.createElement('input');
      inp.type = 'range';
      inp.min = String(min); inp.max = String(max); inp.step = String(step);
      inp.className = 'pp-brush-range';
      inp.value = String(brush[key]);
      const out = el('span', 'pp-brush-num');
      out.textContent = String(brush[key]);
      inp.addEventListener('input', () => {
        state.brush[key] = Number(inp.value);
        out.textContent = String(state.brush[key]);
      });
      row.appendChild(inp);
      row.appendChild(out);
      body.appendChild(row);
    };
    numRow('prop.brushRadius', 'radiusPx', 8, 300, 2);
    numRow('prop.brushStrength', 'strength', 0.05, 1, 0.05);
  }
  // 手动改过的控制点（编辑模式 G/R/S 的产物）：把它们摆出来，并且给一个一键清除。
  // 不显示的话，用户会疑惑「形状怎么和我设的参数不一样」——钉子表是隐形的数据。
  const pinned = coercePins(obj.pins).idx.length;
  if (pinned > 0) {
    const pinRow = el('div', 'prow pp-row-head');
    const pinLab = el('span', 'prow-label');
    pinLab.textContent = tf('obj.pinsCount', pinned);
    pinRow.appendChild(pinLab);
    const clearBtn = el('button', 'pp-mini');
    clearBtn.type = 'button';
    clearBtn.textContent = '✕';
    clearBtn.title = t('obj.pinsClearHint');
    clearBtn.addEventListener('click', () => {
      applyCommand(cmdSetObjectField(obj.id, { pins: null }, { name: 'pins.clear', coalesce: false }));
      refreshAfterObjectEdit();
      refreshPropPanel();
    });
    rowIcons(pinRow).appendChild(clearBtn);
    body.appendChild(pinRow);  }
}

// —— 发射器 + 行为（Phase 1）——
// 面板职责：切换「几何采样 / 发射器」、编辑发射器参数、增删排序行为。
// 所有写入走 cmdSetObjectField（物体顶层字段、可撤销、连续拖动合并成一步）。
// 粒子数与体积代价由 estimateObject 实时给出，改参数就能看到代价变化。

function emitterHintRow(body, obj) {
  const est = estimateObject(obj);
  const hint = el('p', 'hint');
  if (!est.ok) {
    hint.textContent = t('obj.budgetTitle') + ' ' + (est.reason || '');
    hint.classList.add('warn');
  } else {
    let s = tf('obj.count', est.particles);
    if (est.chars) s += ' · ' + tf('obj.scriptChars', est.chars);
    hint.textContent = s;
  }
  body.appendChild(hint);
  // 说清楚「上面那个点数」与「视口里那堆点」是两回事：
  // 发射器只参与**导出**（游戏里铺点），视口预览画的仍是几何采样点。
  // 不写这一句的话，用户会看到两个点数、两套形状，却没有任何线索解释为什么（用户报过这个）。
  const note = el('p', 'hint');
  note.textContent = t('obj.emitterPreviewNote');
  body.appendChild(note);
}

function emitterModeRow(body, obj) {
  const row = el('div', 'prow');
  const head = el('div', 'prow-head');
  const lab = el('span', 'prow-label');
  lab.textContent = t('obj.param.useEmitter');
  head.appendChild(lab);
  row.appendChild(head);

  const cb = el('input', 'pp-check');
  cb.type = 'checkbox';
  cb.id = 'pp-use-emitter';
  cb.checked = !!obj.emitter;
  cb.addEventListener('change', () => {
    // 打开时用默认网格配置（改坏了还能一键关掉回到采样）
    applyCommand(cmdSetObjectField(obj.id, {
      emitter: cb.checked ? defaultEmitter('grid') : null,
      behaviors: cb.checked && (!obj.behaviors || obj.behaviors.length === 0) ? [defaultBehavior('wave')] : obj.behaviors,
    }, { name: 'object.emitterMode' }));
    refreshAfterObjectEdit();
    refreshPropPanel();
  });
  row.appendChild(cb);
  body.appendChild(row);
}

function behaviorRow(body, obj, bhv, index, total) {
  const def = BEHAVIORS[bhv.type];
  const row = el('div', 'prow pp-bhv');
  const lab = el('span', 'prow-label');
  lab.textContent = t(def.label);
  row.appendChild(lab);

  // 上移 / 下移 / 删除：行为有顺序（后面的读到前面改过的位置），所以要能排序
  const mkBtn = (txt, titleKey, fn, disabled) => {
    const b = el('button', 'pp-mini');
    b.type = 'button';
    b.textContent = txt;
    b.title = t(titleKey);
    b.disabled = !!disabled;
    b.addEventListener('click', () => { fn(); refreshAfterObjectEdit(); refreshPropPanel(); });
    return b;
  };
  const move = (delta) => {
    const next = obj.behaviors.slice();
    const to = index + delta;
    if (to < 0 || to >= next.length) return;
    const [item] = next.splice(index, 1);
    next.splice(to, 0, item);
    applyCommand(cmdSetObjectField(obj.id, { behaviors: next }, { name: 'behavior.move', coalesce: false }));
  };
  const remove = () => {
    const next = obj.behaviors.filter((_, i) => i !== index);
    applyCommand(cmdSetObjectField(obj.id, { behaviors: next }, { name: 'behavior.remove', coalesce: false }));
  };
  const icons = rowIcons(row);
  icons.appendChild(mkBtn('↑', 'obj.bhvUp', () => move(-1), index === 0));
  icons.appendChild(mkBtn('↓', 'obj.bhvDown', () => move(1), index >= total - 1));
  icons.appendChild(mkBtn('✕', 'obj.bhvRemove', remove, false));
  body.appendChild(row);

  // 该行为的参数（数值与枚举）
  for (const [key, pdef] of Object.entries(def.params)) {
    behaviorParamControl(body, obj, index, key, pdef);
  }
}

function behaviorParamControl(body, obj, index, key, pdef) {
  const row = el('div', 'prow pp-bhv-param');
  const head = el('div', 'prow-head');
  const lab = el('span', 'prow-label');
  lab.textContent = t('obj.param.' + key);
  head.appendChild(lab);
  row.appendChild(head);

  const commit = (value) => {
    const next = obj.behaviors.map((b, i) => (i === index
      ? { type: b.type, params: { ...b.params, [key]: value } }
      : b));
    applyCommand(cmdSetObjectField(obj.id, { behaviors: next }, { name: 'behavior.param' }));
    refreshAfterObjectEdit();
  };

  const wrap = el('div', 'vec3');
  const seg = el('div', 'vec3-seg');
  if (pdef.type === 'enum') {
    const sel = el('select', 'pp-select');
    for (const opt of pdef.options) {
      const o = document.createElement('option');
      o.value = opt;
      o.textContent = opt;
      if (opt === (obj.behaviors[index].params[key])) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener('change', () => commit(sel.value));
    seg.appendChild(sel);
  } else {
    const cur = obj.behaviors[index].params[key];
    const isC = isCurve(cur);
    const inp = el('input', 'pp-num');
    inp.type = 'number';
    if (pdef.min != null) inp.min = String(pdef.min);
    if (pdef.max != null) inp.max = String(pdef.max);
    if (pdef.step != null) inp.step = String(pdef.step);
    inp.value = String(isC ? round4(curveValueAt(cur, state.time || 0)) : (cur ?? pdef.def));
    if (isC) inp.classList.add('is-curve');
    inp.addEventListener('input', () => {
      const v = Number(inp.value);
      if (!Number.isFinite(v)) return;
      let n = pdef.int ? Math.round(v) : v;
      if (pdef.min != null) n = Math.max(pdef.min, n);
      if (pdef.max != null) n = Math.min(pdef.max, n);
      commit(n);
    });
    seg.appendChild(inp);
    // 行为参数都可以是曲线（生成程序里按循环外求值一次处理，见 emit-compile 的 resolveNum）。
    // 例外：轴/枚举走上面的分支；`floor` 这类「占比」参数做成曲线意义不大但无害，照样给。
    const btn = makeCurveBtn(isC ? cur : Number(cur ?? pdef.def), {
      min: pdef.min, max: pdef.max, step: pdef.step,
      duration: curveDurationFor(obj),
      onChange: (next) => commit(next),
    });
    btn.dataset.curveKey = 'bhv:' + index + ':' + key;
    seg.appendChild(btn);
  }
  wrap.appendChild(seg);
  row.appendChild(wrap);
  body.appendChild(row);
}

function buildEmitterSection(body, obj) {
  // 物体真配了发射器时默认展开（否则只留一个折起来的标题，用户看不到自己刚开的功能）
  const secBody = section(body, 'emitter', 'obj.sec.emitter', { open: !!obj.emitter });

  emitterModeRow(secBody, obj);
  if (!obj.emitter) return;

  const em = obj.emitter;
  // 排布
  const placeRow = el('div', 'prow');
  const placeHead = el('div', 'prow-head');
  const placeLab = el('span', 'prow-label');
  placeLab.textContent = t('obj.param.placement');
  placeHead.appendChild(placeLab);
  placeRow.appendChild(placeHead);
  const sel = el('select', 'pp-select');
  for (const p of PLACEMENTS) {
    const o = document.createElement('option');
    o.value = p;
    o.textContent = t('obj.place.' + p);
    if (p === em.placement) o.selected = true;
    sel.appendChild(o);
  }
  sel.addEventListener('change', () => {
    // 换排布要换成该排布的默认参数，否则会留下上一个排布的键
    applyCommand(cmdSetObjectField(obj.id, { emitter: defaultEmitter(sel.value) }, { name: 'emitter.placement', coalesce: false }));
    refreshAfterObjectEdit();
    refreshPropPanel();
  });
  placeRow.appendChild(sel);
  secBody.appendChild(placeRow);

  // 排布参数 + 发射参数（数值/布尔）
  const defs = { ...(PLACEMENT_PARAMS[em.placement] || {}), ...EMITTER_PARAMS };
  for (const [key, def] of Object.entries(defs)) {
    emitterParamControl(secBody, obj, key, def);
  }

  // 行为列表：作为**发射器分区里的子块**，不再单开一个平级分区——
  // 「行为」离开「发射器」没有意义（没有发射器就没有行为），平级会让分类变含糊。
  const bhvTitle = el('div', 'pp-sub-head');
  bhvTitle.textContent = t('obj.sec.behaviors');
  secBody.appendChild(bhvTitle);

  const addRow = el('div', 'prow pp-row-head');
  const addHead = el('div', 'prow-head');
  const addLab = el('span', 'prow-label');
  addLab.textContent = t('obj.bhvAdd');
  addHead.appendChild(addLab);
  addRow.appendChild(addHead);
  const addSel = el('select', 'pp-select');
  for (const type of Object.keys(BEHAVIORS)) {
    const o = document.createElement('option');
    o.value = type;
    o.textContent = t(BEHAVIORS[type].label);
    addSel.appendChild(o);
  }
  const addBtn = el('button', 'pp-mini');
  addBtn.type = 'button';
  addBtn.textContent = '+';
  addBtn.title = t('obj.bhvAdd');
  addBtn.addEventListener('click', () => {
    const next = [...(obj.behaviors || []), defaultBehavior(addSel.value)];
    applyCommand(cmdSetObjectField(obj.id, { behaviors: next }, { name: 'behavior.add', coalesce: false }));
    refreshAfterObjectEdit();
    refreshPropPanel();
  });
  addRow.appendChild(addSel);
  addRow.appendChild(addBtn);
  secBody.appendChild(addRow);

  const list = obj.behaviors || [];
  for (let i = 0; i < list.length; i++) behaviorRow(secBody, obj, list[i], i, list.length);

  emitterHintRow(secBody, obj);
}

// —— 修改器栈（设计 §5.1：线性修改器栈是单链图的 UI） ——
//
// 面板显示为一列可排序的修改器，底层是物体的 `graph`。加/删/换序都会**重接连线**，
// 然后把新图写回物体（走命令，可撤销）。换序必须真的改连线——
// 只改数组的话，界面上显示的顺序与实际求值的顺序会不一致（两种效果不同，界面却看不出来）。
function buildModifierSection(body, obj) {
  // 分区标题条 + 内容体；下面所有行都写进这个分区，不再平铺到面板上
  body = section(body, 'modifiers', 'obj.sec.modifiers');

  // **只看不写**：没有图时用「按物体参数造出来的虚拟链」显示。
  // 早先这里是「没图就先造一张写进物体」，于是打开面板这个只读动作把几何来源
  // 从「物体参数」换成了图里的默认 box——用户报的「改半径/边长不生效」就是它。
  const chain = chainForObject(obj);
  if (!chain.chainOk) {
    // 分叉/断链的图不改写、只提示：猜一个顺序出来比不显示更糟
    const warn = el('p', 'hint warn');
    warn.textContent = t('obj.chain.broken') + (chain.reason ? '：' + chain.reason : '');
    body.appendChild(warn);
    return;
  }

  const writeGraph = (next, name) => {
    applyCommand(cmdSetObjectField(obj.id, { graph: next }, { name, coalesce: false }));
  };
  // 虚拟链在第一次真的要改图时落成真图：链里已经带着物体当前的形状与采样参数
  const ensureGraph = () => {
    if (!chain.virtual && obj.graph) return obj.graph;
    return chain.graph;
  };

  // 链的一行摘要（与测试同一口径）
  const sum = el('p', 'hint');
  sum.textContent = chainSummary(chain);
  body.appendChild(sum);

  const list = chain.modifiers;
  for (let i = 0; i < list.length; i++) {
    modifierRow(body, obj, chain, list[i], i, list.length, writeGraph);
  }

  // 新增修改器
  const addRow = el('div', 'prow pp-row-head');
  const addHead = el('div', 'prow-head');
  const addLab = el('span', 'prow-label');
  addLab.textContent = t('obj.modAdd');
  addHead.appendChild(addLab);
  addRow.appendChild(addHead);
  const addSel = el('select', 'pp-select');
  for (const def of graphNodesOfKind('modify')) {
    const o = document.createElement('option');
    o.value = def.id;
    o.textContent = nodeLabelText(def);
    addSel.appendChild(o);
  }
  const addBtn = el('button', 'pp-mini');
  addBtn.type = 'button';
  addBtn.textContent = '+';
  addBtn.title = t('obj.modAdd');
  addBtn.addEventListener('click', () => {
    // 虚拟链上第一次插入修改器时，先把链落成真图（链里已带物体当前的形状与采样参数）
    const base = ensureGraph();
    const liveChain = chain.virtual ? readChain(base) : chain;
    const r = insertModifier(liveChain, addSel.value, nextModifierId(base, addSel.value));
    if (!r.ok) return;
    writeGraph(r.graph, 'modifier.add');
    refreshAfterObjectEdit();
    refreshPropPanel();
  });
  addRow.appendChild(addSel);
  addRow.appendChild(addBtn);
  body.appendChild(addRow);

  // 「清空图」：回到「形状/采样直接由物体参数决定」的状态。
  // 需要这个出口是因为图一旦建起来就是几何的权威来源，而用户可能只是想回到简单模式
  // （删掉最后一个修改器并不等价于「没有图」——源与采样的参数还锁在节点里）。
  if (obj.graph && Array.isArray(obj.graph.nodes) && obj.graph.nodes.length) {
    const resetRow = el('div', 'prow pp-row-head');
    const resetHead = el('div', 'prow-head');
    const resetLab = el('span', 'prow-label');
    resetLab.textContent = t('obj.modReset');
    resetHead.appendChild(resetLab);
    resetRow.appendChild(resetHead);
    const resetBtn = el('button', 'pp-mini');
    resetBtn.type = 'button';
    resetBtn.textContent = '✕';
    resetBtn.title = t('obj.modResetHint');
    resetBtn.addEventListener('click', () => {
      // 图里的形状与采样先写回物体参数，再丢掉图：否则「清空」会把形状也清成默认值
      const c = readChain(obj.graph);
      const src = c.source && c.source.params ? c.source.params : {};
      const smp = c.sample && c.sample.params ? c.sample.params : {};
      const nextParams = { ...obj.params, ...(src.args || {}) };
      if (src.primitive) nextParams.primitive = src.primitive;
      delete nextParams.graph;
      const nextSampling = { ...(obj.sampling || {}) };
      for (const k of ['method', 'density', 'jitter', 'seed']) if (smp[k] != null) nextSampling[k] = smp[k];
      applyCommand(cmdSetObjectField(obj.id, { params: nextParams, sampling: nextSampling, graph: null }, { name: 'graph.clear', coalesce: false }));
      refreshAfterObjectEdit();
      refreshPropPanel();
    });
    resetRow.appendChild(resetBtn);
    body.appendChild(resetRow);
  }

  // 程序化 / 烘焙 + 预算：把体积代价摆在明面上（§19 的待办之一）
  const est = estimateObject(obj);
  const hint = el('p', 'hint');
  if (!est.ok) {
    hint.textContent = t('obj.budgetTitle') + ' ' + (est.reason || '');
    hint.classList.add('warn');
  } else {
    let s = tf('obj.count', est.particles);
    if (est.chars) s += ' · ' + tf('obj.scriptChars', est.chars);
    s += ' · ' + t(est.procedural ? 'obj.proc.on' : 'obj.proc.baked');
    hint.textContent = s;
    if (!est.procedural) hint.classList.add('warn');
  }
  body.appendChild(hint);
}

function nodeLabelText(def) {
  const key = def.label || def.id;
  const s = t(key);
  return s === key ? key.replace(/^node\./, '') : s;
}

function modifierRow(body, obj, chain, node, index, total, writeGraph) {
  const def = getGraphNode(node.type);
  const row = el('div', 'prow pp-bhv');
  const lab = el('span', 'prow-label');
  lab.textContent = nodeLabelText(def || { id: node.type, label: node.type });
  row.appendChild(lab);

  const mkBtn = (txt, titleKey, fn, disabled) => {
    const b = el('button', 'pp-mini');
    b.type = 'button';
    b.textContent = txt;
    b.title = t(titleKey);
    b.disabled = !!disabled;
    b.addEventListener('click', () => {
      const r = fn();
      if (r && r.ok) {
        writeGraph(r.graph, 'modifier.edit');
        refreshAfterObjectEdit();
        refreshPropPanel();
      }
    });
    return b;
  };
  const icons = rowIcons(row);
  icons.appendChild(mkBtn('↑', 'obj.bhvUp', () => moveModifier(chain, node.id, -1), index === 0));
  icons.appendChild(mkBtn('↓', 'obj.bhvDown', () => moveModifier(chain, node.id, 1), index >= total - 1));
  icons.appendChild(mkBtn('✕', 'obj.bhvRemove', () => removeModifier(chain, node.id), false));
  body.appendChild(row);

  // 参数：改完要把参数写回**图里那个节点**（不是物体参数）
  for (const [key, pdef] of Object.entries((def && def.params) || {})) {
    modifierParamControl(body, obj, chain, node, key, pdef);
  }
}

function modifierParamControl(body, obj, chain, node, key, pdef) {
  const row = el('div', 'prow');
  const head = el('div', 'prow-head');
  const lab = el('span', 'prow-label');
  lab.textContent = t('obj.param.' + key);
  head.appendChild(lab);
  row.appendChild(head);

  const commit = (value) => {
    const next = {
      ...chain.graph,
      nodes: chain.graph.nodes.map(n => (n.id === node.id
        ? { ...n, params: { ...n.params, [key]: value } }
        : n)),
    };
    applyCommand(cmdSetObjectField(obj.id, { graph: next }, { name: 'modifier.param' }));
    refreshAfterObjectEdit();
  };

  const wrap = el('div', 'vec3');
  const seg = el('div', 'vec3-seg');
  const cur = (node.params || {})[key];
  if (pdef.type === 'enum') {
    const sel = el('select', 'pp-select');
    for (const opt of pdef.options || []) {
      const o = document.createElement('option');
      o.value = opt;
      o.textContent = opt;
      if (opt === cur) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener('change', () => commit(sel.value));
    seg.appendChild(sel);
  } else {
    const inp = el('input', 'pp-num');
    inp.type = 'number';
    if (pdef.min != null) inp.min = String(pdef.min);
    if (pdef.max != null) inp.max = String(pdef.max);
    if (pdef.step != null) inp.step = String(pdef.step);
    inp.value = String(cur == null ? pdef.def : cur);
    inp.addEventListener('input', () => {
      const v = Number(inp.value);
      if (!Number.isFinite(v)) return;
      let n = pdef.int ? Math.round(v) : v;
      if (pdef.min != null) n = Math.max(pdef.min, n);
      if (pdef.max != null) n = Math.min(pdef.max, n);
      commit(n);
    });
    seg.appendChild(inp);
  }
  wrap.appendChild(seg);
  row.appendChild(wrap);
  body.appendChild(row);
}

function emitterParamControl(body, obj, key, def) {  const row = el('div', 'prow');
  const head = el('div', 'prow-head');
  const lab = el('span', 'prow-label');
  lab.textContent = t('obj.param.' + key);
  head.appendChild(lab);
  row.appendChild(head);

  const commit = (value) => {
    applyCommand(cmdSetObjectField(obj.id, { emitter: { ...obj.emitter, [key]: value } }, { name: 'emitter.param' }));
    refreshAfterObjectEdit();
  };

  const wrap = el('div', 'vec3');
  const seg = el('div', 'vec3-seg');
  if (def.type === 'bool') {
    const cb = el('input', 'pp-check');
    cb.type = 'checkbox';
    cb.checked = obj.emitter[key] === true;
    cb.addEventListener('change', () => commit(cb.checked));
    seg.appendChild(cb);
  } else if (def.type === 'enum') {
    // 枚举参数（目前只有发射方式 mode）：下拉而不是数字框，否则 'all' 会被 Number() 变成 NaN
    const sel = el('select', 'pp-select');
    sel.dataset.paramKey = key;
    for (const opt of def.options || []) {
      const o = document.createElement('option');
      o.value = opt;
      o.textContent = t('obj.emitMode.' + opt);
      if (obj.emitter[key] === opt) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener('change', () => commit(sel.value));
    seg.appendChild(sel);
  } else {
    const cur = obj.emitter[key];
    const isC = isCurve(cur);
    const inp = el('input', 'pp-num');
    inp.type = 'number';
    if (def.min != null) inp.min = String(def.min);
    if (def.max != null) inp.max = String(def.max);
    if (def.step != null) inp.step = String(def.step);
    // 是曲线时输入框显示「当前时刻的取值」：面板上永远只呈现一个数，
    // 逐时变化的形状交给右边的曲线按钮（点开就是编辑器）。
    inp.value = String(isC ? round4(curveValueAt(cur, state.time || 0)) : (cur ?? def.def));
    if (isC) inp.classList.add('is-curve');
    inp.addEventListener('input', () => {
      const v = Number(inp.value);
      if (!Number.isFinite(v)) return;
      let n = def.int ? Math.round(v) : v;
      if (def.min != null) n = Math.max(def.min, n);
      if (def.max != null) n = Math.min(def.max, n);
      // 手动输入数字 = 明确表示「不要曲线了」，于是退回常量
      commit(n);
    });
    seg.appendChild(inp);

    // 只有「与粒子无关的数值参数」才挂曲线按钮：这类参数在生成程序里是循环外求值一次的量，
    // 曲线才有意义。逐粒子序号、布尔、枚举都不该出现曲线入口。
    if (CURVE_PARAM_KEYS.has(key)) {
      const btn = makeCurveBtn(isC ? cur : Number(cur ?? def.def), {
        min: def.min, max: def.max, step: def.step,
        duration: curveDurationFor(obj),
        onChange: (next) => commit(next),
      });
      btn.dataset.curveKey = key;
      seg.appendChild(btn);
    }
  }
  wrap.appendChild(seg);
  row.appendChild(wrap);
  body.appendChild(row);
}

// 物体编辑后的统一收尾：清求值缓存 + 重绘。走轻量刷新，避免每敲一个字符就重建面板。
function refreshAfterObjectEdit() {
  invalidateObject(state.selectedObject || null);
  invalidateObjectPreview();
  rebuildPoints();
  refreshTimelineTreeSoon();
}

let tlRefreshTimer = null;
function refreshTimelineTreeSoon() {
  if (tlRefreshTimer) return;
  tlRefreshTimer = setTimeout(() => {
    tlRefreshTimer = null;
    import('./timeline-tree.js').then(m => m.refreshTimelineTree()).catch(() => {});
    import('./object-tree.js').then(m => m.refreshObjectTree()).catch(() => {});
  }, 120);
}

// —— 资产库（§9）：工程级 ——
//
// 只在「没选中物体」时出现（那时面板本来就是空的）。每行一个条目：名字 + 版本 + 规模，
// 右边三个动作：插入（新物体）、更新（把物体换成这个版本）、删除（从库里移除）。
// **版本差异要显式提示**：同一个 id 有多个版本时，面板要能看出「哪个是新的」。
function buildAssetLibrarySection(panel) {
  const lib = state.assetLib || { items: [] };
  const items = Array.isArray(lib.items) ? lib.items : [];
  const body = section(panel, 'asset-lib', 'lib.title', { open: items.length > 0 });
  const head = el('p', 'hint');
  head.textContent = tf('lib.summary', items.length);

  // 签名状态（§9.3 B2）：库是人分享的，「谁做的、有没有被改过」要一眼看见。
  // 校验是异步的（WebCrypto），所以先把行搭出来、验完再填字。
  {
    const sigRow = el('div', 'prow pp-lib-sig pp-row-head');
    const sigHead = el('div', 'prow-head');
    const sigLab = el('span', 'prow-label');
    sigLab.textContent = t('lib.sigNone');
    sigHead.appendChild(sigLab);
    sigRow.appendChild(sigHead);
    const signBtn = el('button', 'pp-mini');
    signBtn.type = 'button';
    signBtn.textContent = t('lib.sign');
    if (!state.key || !state.key.private || !state.key.public) {
      signBtn.disabled = true;
      signBtn.title = t('lib.signNoKey');
    } else {
      signBtn.title = t('lib.signHint');
    }
    signBtn.addEventListener('click', async () => {
      const cur = state.assetLib || { items: [] };
      try {
        const libMod = await import('../core/library-sign.js');
        state.assetLib = await libMod.signLibrary(cur, state.key, { by: cur.author || '' });
        refreshPropPanel();
      } catch (e) {
        const ui = await import('./ui.js');
        ui.modalAlert(e && e.message ? e.message : String(e));
      }
    });
    sigRow.appendChild(signBtn);
    body.appendChild(sigRow);
    void (async () => {
      try {
        const libMod = await import('../core/library-sign.js');
        const res = await libMod.verifyLibrary(lib);
        sigLab.textContent = res.state === 'valid'
          ? tf('lib.sigValid', res.by || '?')
          : (res.state === 'invalid' ? t('lib.sigInvalid') : t('lib.sigNone'));
        sigLab.classList.toggle('pp-sig-bad', res.state === 'invalid');
      } catch { /* 环境不支持 WebCrypto 时保持「未签名」 */ }
    })();
  }
  body.appendChild(head);
  if (!items.length) {
    const empty = el('p', 'hint');
    empty.textContent = t('lib.emptyHint');
    body.appendChild(empty);
    return;
  }
  // 同一 id 的最高版本：用来标「有更新」
  const newest = new Map();
  for (const it of items) {
    const cur = newest.get(it.id);
    if (!cur || compareVersions(it.version, cur) > 0) newest.set(it.id, it.version);
  }
  for (const it of items) {
    const row = el('div', 'prow pp-lib-item pp-row-head');
    const h = el('div', 'prow-head');
    const lab = el('span', 'prow-label');
    const st = itemStats(it);
    const bits = [it.name, it.version];
    if (st.hasEmitter) bits.push(t('lib.tagEmitter'));
    if (st.hasGraph) bits.push(t('lib.tagGraph'));
    if (st.meshVerts) bits.push(tf('lib.tagMesh', st.meshVerts));
    lab.textContent = bits.join(' · ');
    if (newest.get(it.id) !== it.version) {
      lab.classList.add('pp-lib-old');
      lab.title = tf('lib.outdated', newest.get(it.id));
    }
    h.appendChild(lab);
    row.appendChild(h);
    const ins = el('button', 'pp-mini');
    ins.type = 'button';
    ins.textContent = '＋';
    ins.title = t('lib.insert');
    ins.addEventListener('click', () => {
      const r = insertLibraryItemUI(it.id, it.version);
      if (!r.ok) void modalAlert(t('lib.insertFailed'), r.reason || '');
      refreshPropPanel();
    });
    row.appendChild(ins);
    const del = el('button', 'pp-mini');
    del.type = 'button';
    del.textContent = '✕';
    del.title = t('lib.remove');
    del.addEventListener('click', () => {
      const i = state.assetLib.items.indexOf(it);
      if (i >= 0) state.assetLib.items.splice(i, 1);
      refreshPropPanel();
    });
    row.appendChild(del);
    body.appendChild(row);
  }
}

// —— 面板装配 ——

/**
 * 当前目标下**可能有内容**的分类标签。用来决定标签条上哪些可点，
 * 以及「当前标签在这一类目标下没有内容」时该退到哪个标签。
 * 预测而非事后统计，是为了避免「先渲染一遍、发现是空的再渲染一遍」。
 */
function ppTabsForTarget(o) {
  if (!o) return ['library'];                       // 没选中物体时只有工程级资产库
  if (o.kind === 'object' && !o.obj.instanceOf) return ['object', 'modifiers', 'emitter'];
  return ['object'];                                // 粒子/组/文字/函数对象/摄像机/实例
}

/** 右缘的分类标签条（Blender 的图标标签页，位置按用户要求放到右侧） */
function buildTabStrip(panel, available, active) {
  const strip = el('div', 'pp-tabs');
  strip.setAttribute('role', 'tablist');
  for (const def of PP_TABS) {
    const btn = el('button', 'pp-tab');
    btn.type = 'button';
    btn.dataset.tab = def.id;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', def.id === active ? 'true' : 'false');
    btn.classList.toggle('active', def.id === active);
    const has = available.includes(def.id);
    btn.disabled = !has;
    btn.title = t(def.labelKey);
    btn.innerHTML = '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" '
      + 'stroke-linecap="round" stroke-linejoin="round">' + def.icon + '</svg>';
    btn.addEventListener('click', () => {
      if (def.id === ppActiveTab()) return;
      setPpActiveTab(def.id);
      refreshPropPanel();
    });
    strip.appendChild(btn);
  }
  panel.appendChild(strip);
  return strip;
}

function rebuildPropPanel(panel) {
  // 节点注册表必须在这里确保就绪：面板要用它取节点标签、枚举「新增修改器」的候选项、
  // 以及按物体参数拼虚拟链。早先它只是 `evalGraph` 的副作用（图求值过一次才有），
  // 于是一个「没有图」的物体打开面板时下拉是空的——面板不该依赖求值的先后顺序。
  registerBuiltinGraphNodes();
  const o = propPanelTarget();
  panel.innerHTML = '';
  const available = ppTabsForTarget(o);
  // 当前标签在这一类目标下没有内容（例如从「发射器」标签切到粒子目标）→ 退到第一个可用标签。
  // 只改「这次渲染用哪个」，不动持久化的选择：换回物体时用户原来的标签还在。
  let active = ppActiveTab();
  if (!available.includes(active)) active = available[0];
  ppEffectiveTab = active;
  if (!o) {
    const hint = el('p', 'hint');
    hint.textContent = t('propPanel.noSelection');
    panel.appendChild(hint);
    // 没选中物体时是**工程级**信息的位置：资产库（§9）就该在这里——
    // 它是跨物体、跨工程的东西，挂在某个物体下面会让人以为「只属于这个物体」。
    buildAssetLibrarySection(panel);
    panel.dataset.kind = 'none';
    panel.dataset.key = '';
    buildTabStrip(panel, available, active);
    return;
  }
  panel.dataset.kind = o.kind;
  panel.dataset.key = o.key;
  if (o.kind === 'object') buildObjectSection(panel, o.obj);
  else if (o.kind === 'particle') buildParticleSection(panel, o);
  else if (o.kind === 'text') {
    const tx = getTextObject(o.key.slice(2));
    if (tx) {
      buildTextSection(panel, tx);
      buildOwnerSection(panel, 'text', o.key, true);
    }
  } else if (o.kind === 'group') buildOwnerSection(panel, 'group', o.key, true);
  else if (o.kind === 'fx') buildFxSection(panel);
  else if (o.kind === 'camera') buildCameraSection(panel);
  buildTabStrip(panel, available, active);
}

// 面板重建签名（文字样式字段不入签名：输入过程中不重建，避免打断输入/丢焦点；
// 样式与 st/life/广告牌等字段由 updatePropPanelValues 在未聚焦时轻量回显）
let lastSig = null;
function propPanelSig() {
  const o = propPanelTarget();
  if (!o) return 'none';
  let s = o.kind + ':' + o.key + ';L:' + LANG + ';E:' + enabledPropsOf(o.key || '').join(',');
  // **模式与元素选择也要进签名**：面板里的「网格编辑」分区只在编辑模式下出现，
  // 而它的内容（元素模式 / 选中数 / 规模）跟着元素选择变。不进签名就会出现
  // 「按 Tab 进了编辑模式，面板上什么都没多」——签名没变 → 不重建（第 62 轮实测抓到的）。
  s += ';M:' + getMode() + ';EM:' + getElementMode() + ';ES:' + selectedElementCount()
    + ';EV:' + selectionVersionOf();
  if (o.kind === 'object') {
    // 参数、采样、发射器与行为都进签名：改了才重建表单
    // （名字/变换走轻量回显，不重建以免打断输入）
    s += ';T:' + o.obj.type + ';P:' + JSON.stringify(o.obj.params) + ';S:' + JSON.stringify(o.obj.sampling)
      + ';E:' + JSON.stringify(o.obj.emitter) + ';B:' + JSON.stringify(o.obj.behaviors)
      // 可编辑网格的**存在与否**与规模也进签名（顶点数变了 → 「网格编辑」分区的统计要跟着变）
      + ';EMesh:' + (o.obj.editMesh ? (o.obj.editMesh.n + '/' + o.obj.editMesh.f.length) : '-');
  }
  if (o.kind === 'particle') {
    const ids = [...state.selected];
    s += ';N:' + ids.length;
    s += ';R:' + (ids.some(id => isDerivedParticle(getParticle(id))) ? 1 : 0);
    s += ';P:' + ids.map(id => enabledPropsOf(id).join(',')).join('|');
  }
  if (o.kind === 'group') {
    const g = o.key.slice(2);
    s += ';S:' + (state.groupSpinSpace[g] || 'local') + ';R:' + (state.groupRotSpace[g] || 'local');
  }
  if (o.kind === 'camera') {
    const cam = state.cameras.find(c => c.id === o.key.slice(2));
    if (cam) s += ';R:' + (cam.rotSpace || 'local');
  }
  return s;
}

// 每帧数值回显（编辑中的输入不覆盖）
function updatePropPanelValues(panel) {
  const T = state.time;
  const kind = panel.dataset.kind;
  const key = panel.dataset.key;
  panel.querySelectorAll('.pp-diamond').forEach(b => {
    if (b.disabled) return;
    const keys = b._trackKeys || (b.dataset.key ? [b.dataset.key] : []);
    b.classList.toggle('on', tracksOn(keys, b.dataset.prop));
  });
  panel.querySelectorAll('input.pp-num').forEach(inp => {
    if (document.activeElement === inp) return;
    if (!inp.dataset.prop) return; // 寿命/样式等非轨道数值输入由各对象分支回显
    const prop = inp.dataset.prop, comp = inp.dataset.comp, ikind = inp.dataset.kind;
    if (inp.type === 'range') return; // 光照 slider 单独处理
    let v = null;
    if (ikind === 'particle') {
      const sel = currentSelected();
      if (sel.length === 0) { inp.value = ''; inp.placeholder = '-'; return; }
      const vals = sel.map(p => {
        if (prop === 'pos') return componentValueAt(p, 'pos', comp, T);
        if (prop === 'col') return particleValueAt(p, 'col', T)[COMP_LABELS_INDEX(comp)];
        if (prop === 'vel') return componentValueAt(p, 'vel', comp, T);
        if (prop === 'scl') return componentValueAt(p, 'scl', comp, T);
        if (prop === 'rot') return rotVectorAt(p.id, T)[COMP_LABELS_INDEX(comp)];
        if (prop === 'spin') return spinVectorAt(p.id, T)[COMP_LABELS_INDEX(comp)];
        if (prop === 'center') return orbitCenterAt(p.id, T)[COMP_LABELS_INDEX(comp)];
        return 0;
      });
      const same = vals.every(x => x === vals[0]);
      v = same ? vals[0] : null;
    } else {
      v = targetComponentValue(key, prop, comp, T);
    }
    if (v == null) { inp.value = ''; inp.placeholder = '-'; }
    else { inp.value = fmt(v); inp.placeholder = ''; }
  });
  // 粒子/组/文字非动画行回显
  if (kind === 'particle') {
    const sel = currentSelected();
    const glowEl = panel.querySelector('#pp-glow');
    if (glowEl && document.activeElement !== glowEl) {
      const same = sel.length > 0 && sel.every(p => p.glow === sel[0].glow);
      glowEl.checked = same ? !!sel[0].glow : false;
      glowEl.indeterminate = !same;
    }
    const lightEl = panel.querySelector('#pp-light');
    const lightVal = panel.querySelector('#pp-light-val');
    if (lightEl && document.activeElement !== lightEl && sel.length > 0) {
      const same = sel.every(p => p.lightLevel === sel[0].lightLevel);
      lightEl.value = same ? sel[0].lightLevel : 0;
      lightVal.textContent = same ? sel[0].lightLevel : '-';
    }
    const lifeEl = panel.querySelector('#pp-life');
    if (lifeEl && document.activeElement !== lifeEl && sel.length > 0) {
      const same = sel.every(p => (typeof p.life === 'number' ? p.life : -1) === (typeof sel[0].life === 'number' ? sel[0].life : -1));
      lifeEl.value = same ? (typeof sel[0].life === 'number' ? sel[0].life : -1) : '';
      lifeEl.placeholder = same ? '' : '-';
    }
    const bbEl = panel.querySelector('#pp-billboard');
    if (bbEl && document.activeElement !== bbEl && sel.length > 0) {
      const same = sel.every(p => (p.billboard == null ? true : p.billboard) === (sel[0].billboard == null ? true : sel[0].billboard));
      bbEl.checked = same ? (sel[0].billboard == null ? true : !!sel[0].billboard) : false;
      bbEl.indeterminate = !same;
    }
    // 广告牌开启时自转输入禁用（非广告牌才能看到/编辑自转）
    const allBB = sel.length > 0 && sel.every(p => (p.billboard == null ? true : !!p.billboard));
    panel.querySelectorAll('input.pp-num').forEach(inp => {
      if (inp.dataset.prop === 'spin') inp.disabled = allBB;
    });
  }
  if (kind === 'text') {
    const tx = getTextObject(key.slice(2));
    if (!tx) return;
    const setIfIdle = (inp, val) => { if (inp && document.activeElement !== inp) inp.value = val; };
    const bbEl = panel.querySelector('#pp-billboard');
    if (bbEl && document.activeElement !== bbEl) bbEl.checked = tx.billboard == null ? true : !!tx.billboard;
    const lifeEl = panel.querySelector('#pp-life');
    if (lifeEl && document.activeElement !== lifeEl) { lifeEl.value = tx.life; lifeEl.placeholder = ''; }
    // 样式回显（未聚焦才覆盖，避免打断输入）
    setIfIdle(panel.querySelector('#pp-text-text'), tx.text);
    const fontSel = panel.querySelector('#pp-text-font');
    const customInp = panel.querySelector('#pp-text-font-custom');
    const customRow = panel.querySelector('#pp-text-font-row');
    const isCustomFont = !FONT_STACKS.some(f => f.family === tx.font);
    if (fontSel && document.activeElement !== fontSel) fontSel.value = isCustomFont ? FONT_CUSTOM : tx.font;
    // 自定义行的显隐跟随下拉当前值（用户刚切到「自定义」时输入框可能为空，仍要显示行）
    const customMode = (fontSel ? fontSel.value : (isCustomFont ? FONT_CUSTOM : '')) === FONT_CUSTOM;
    if (customInp && document.activeElement !== customInp) customInp.value = customMode ? (isCustomFont ? tx.font : '') : '';
    if (customRow) customRow.style.display = customMode ? '' : 'none';
    setIfIdle(panel.querySelector('#pp-text-size'), tx.fontSize);
    setIfIdle(panel.querySelector('#pp-text-weight'), tx.weight);
    const italicChk = panel.querySelector('#pp-text-italic');
    if (italicChk && document.activeElement !== italicChk) italicChk.checked = !!tx.italic;
    setIfIdle(panel.querySelector('#pp-text-align'), tx.align);
    setIfIdle(panel.querySelector('#pp-text-lh'), tx.lineHeight);
    setIfIdle(panel.querySelector('#pp-text-ls'), tx.letterSpacing);
    const strokeChk = panel.querySelector('#pp-text-stroke');
    const strokeOn = !!(tx.strokeColor && tx.strokeWidth > 0);
    if (strokeChk && document.activeElement !== strokeChk) strokeChk.checked = strokeOn;
    const swInp = panel.querySelector('#pp-text-sw');
    if (swInp) { swInp.disabled = !strokeOn; setIfIdle(swInp, tx.strokeWidth > 0 ? tx.strokeWidth : 2); }
    const scInp = panel.querySelector('#pp-text-sc');
    if (scInp) { scInp.disabled = !strokeOn; setIfIdle(scInp, tx.strokeColor ? rgbaToHex(tx.strokeColor[0], tx.strokeColor[1], tx.strokeColor[2], tx.strokeColor[3]) : '#ffffffff'); }
    const colInp = panel.querySelector('#pp-text-col');
    if (colInp && document.activeElement !== colInp) colInp.value = rgbaToHex(tx.color[0], tx.color[1], tx.color[2], tx.color[3]);
    // 色板跟随（取色器拖动期间由 onInput 直接更新，这里只在空闲时同步）
    const colSw = panel.querySelector('#pp-text-colsw');
    if (colSw && (!colInp || document.activeElement !== colInp)) {
      const rgba = hexToRgba(colInp ? colInp.value : rgbaToHex(tx.color[0], tx.color[1], tx.color[2], tx.color[3]));
      colSw.style.background = rgba
        ? 'linear-gradient(' + rgbaToHex(rgba[0], rgba[1], rgba[2], rgba[3]) + ', ' + rgbaToHex(rgba[0], rgba[1], rgba[2], rgba[3]) + '), ' + checkerBg()
        : checkerBg();
    }
    // W/L 空间按钮回显
    panel.querySelectorAll('.pp-space').forEach(b => {
      const which = b.dataset.which;
      if (!which) return;
      const world = (which === 'rot' ? tx.rotSpace : tx.spinSpace) === 'world';
      b.textContent = world ? 'W' : 'L';
      b.title = t(world ? 'rotSpace.world' : 'rotSpace.local');
    });
  }
  if (kind === 'group') {
    const members = state.groups[key.slice(2)] || [];
    const bbEl = panel.querySelector('#pp-billboard');
    if (bbEl && document.activeElement !== bbEl && members.length > 0) {
      const ps = members.map(getParticle).filter(Boolean);
      const same = ps.length > 0 && ps.every(p => (p.billboard == null ? true : !!p.billboard));
      bbEl.checked = same ? (ps[0].billboard == null ? true : !!ps[0].billboard) : false;
      bbEl.indeterminate = !same;
    }
    const lifeEl = panel.querySelector('#pp-life');
    if (lifeEl && document.activeElement !== lifeEl && members.length > 0) {
      const ps = members.map(getParticle).filter(Boolean);
      const same = ps.length > 0 && ps.every(p => p.life === ps[0].life);
      lifeEl.value = same ? ps[0].life : '';
      lifeEl.placeholder = same ? '' : '-';
    }
  }
}

function COMP_LABELS_INDEX(comp) {
  return { x: 0, y: 1, z: 2, r: 0, g: 1, b: 2, a: 3 }[comp] || 0;
}

// —— 面板重建的触发源 ——
//
// 面板**不是**每帧重建的：`updatePropPanel` 只在 `writePointBuffers(full)` 里被调用
// （也就是「结构变了、要重写粒子缓冲」的时候）。所以凡是「让面板内容该变、但没重写缓冲」
// 的动作都得自己喊一声，否则面板会停在旧内容上。这类动作有两个来源：
//
//   1. 模式与元素选择（`onModeChanged`）：按 Tab 进编辑模式要长出「网格编辑」分区，
//      切 1/2/3 与点选元素要更新「已选 N 个」——它们都不动粒子缓冲。
//   2. 任何可撤销命令（`onCommand`）：进编辑模式时**烘盘**（`editMesh` 写进物体）
//      发生在模式通知**之后**，光订阅模式那一侧会漏掉它——第 62 轮实测：
//      按 Tab 进了编辑模式、网格也烘好了，面板上却没有「网格编辑」分区。
//
// 两个订阅都只调 `updatePropPanel`（签名没变就不重建），所以开销 = 一次签名比较。
onModeChanged(() => updatePropPanel());
onCommand(() => updatePropPanel());

// 主入口（render.js 里 writePointBuffers 调用）
export function updatePropPanel() {
  const panel = document.getElementById('prop-panel');
  if (!panel) return;
  const sig = propPanelSig();
  if (sig !== lastSig) {
    lastSig = sig;
    rebuildPropPanel(panel);
  }
  updatePropPanelValues(panel);
}

// 外部强制刷新（选中变化后立即重建，不必等下一帧）
export function refreshPropPanel() {
  lastSig = null;
  updatePropPanel();
}