// 动态属性面板：按当前选中对象渲染可调属性。
// 每个可动画属性行左侧有菱形按钮：点亮 = 该属性轨道出现在下拉时间轴（下拉默认不显示任何轨道）；
// 再点熄灭 = 移除轨道（有 t>0 关键帧时弹确认删除轨道）。
// 值编辑语义：播放头恰在该分量关键帧刻度时编辑该帧，否则改基础值（0t 永不建帧）。
// 面板重建只在选中对象/启用集/语言变化时进行；文字样式与其他非轨道字段在刷新时轻量回显。

import { t, tf, LANG } from '../core/i18n.js';
import { state, getFunction, getParticle, isDerivedParticle, propComps, isPropEnabled, setPropEnabled, enabledPropsOf } from '../core/constants.js';
import { rotVectorAt, spinVectorAt, orbitCenterAt, componentValueAt, particleValueAt, rebuildPoints } from '../core/animation.js';
import { currentSelected, selectedGroupName } from '../interaction/interaction.js';
import { targetComponentValue } from './tree.js';
import { modalConfirm, rgbaToHex, hexToRgba } from './ui.js';
import { openColorPicker } from './color-picker.js';
import { palette } from '../core/palette.js';
import { pushUndo, beginContinuous, endContinuous } from '../state/undo.js';
import { editValueAtPlayheadInner, propHasKeyframes, removePropTracks } from '../core/edit.js';
import { getTextObject, FONT_STACKS, ALIGNS, WEIGHTS } from '../core/text-objects.js';
import { compareVersions, itemStats } from '../core/asset-library.js';

const FONT_CUSTOM = '__custom__';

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
  // 物体模型（v18 那条线）已从界面摘除：面板不再把物体当目标渲染。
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
  inp.addEventListener('input', () => { inp._contTok = beginContinuous(inp._contTok); applyNumInput(inp); });
  inp.addEventListener('change', () => endContinuous(inp._contTok));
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
  inp.addEventListener('input', () => { inp._contTok = beginContinuous(inp._contTok); onColor(hexToRgba(inp.value)); updSwatch(); });
  inp.addEventListener('change', () => { endContinuous(inp._contTok); updSwatch(); });
  sw.addEventListener('click', () => {
    const rgba = hexToRgba(inp.value) || [1, 1, 1, 1];
    const rect = sw.getBoundingClientRect();
    pushUndo();
    openColorPicker({
      x: rect.left, y: rect.top,
      rgba,
      onInput: (out) => {
        inp.value = rgbaToHex(out[0], out[1], out[2], out[3]);
        inp._contTok = beginContinuous(inp._contTok);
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

// —— 分区（Blender 式折叠面板）——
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
    lightInp._contTok = beginContinuous(lightInp._contTok);
    const v = parseInt(ev.target.value, 10);
    currentSelected().forEach(p => { p.lightLevel = v; });
    rebuildPoints();
  });
  lightInp.addEventListener('change', () => endContinuous(lightInp._contTok));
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
  const lookBody = section(body, 'fx-look', 'obj.sec.look');
  // 广告牌：函数对象级覆盖（派生粒子由脚本生成，单粒子覆盖会被下一次求值抹掉——这是
  // 「派生粒子不能单点设置广告牌/自转」的正确答案：在函数对象上设）
  const bbRow = el('label', 'row chk');
  const bbChk = el('input', 'pp-chk');
  bbChk.type = 'checkbox';
  bbChk.id = 'pp-billboard';
  bbChk.addEventListener('change', (ev) => {
    const fx = getFunction(propPanelTarget().key.slice(2));
    if (!fx) return;
    pushUndo();
    fx.billboard = ev.target.checked;
    rebuildPoints();
  });
  bbRow.appendChild(bbChk);
  const bbTxt = el('span', '');
  bbTxt.textContent = t('propPanel.billboard');
  bbRow.appendChild(bbTxt);
  lookBody.appendChild(bbRow);
}

function buildCameraSection(body) {
  const tfBody = section(body, 'camera-transform', 'obj.sec.transform');
  buildTrackRows(tfBody, 'camera', propPanelTarget().key, ['pos', 'rot', 'target', 'fov']);
}


// —— 资产库：工程级 ——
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

  // 签名状态：库是人分享的，「谁做的、有没有被改过」要一眼看见。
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
        const libMod = await import('../core/format/library-sign.js');
        pushUndo();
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
        const libMod = await import('../core/format/library-sign.js');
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
    const del = el('button', 'pp-mini');
    del.type = 'button';
    del.textContent = '✕';
    del.title = t('lib.remove');
    del.addEventListener('click', () => {
      pushUndo();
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
  return ['object'];                                // 粒子/组/文字/函数对象/摄像机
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
  const o = propPanelTarget();
  panel.innerHTML = '';
  const available = ppTabsForTarget(o);
  // 当前标签在这一类目标下没有内容 → 退到第一个可用标签。
  // 只改「这次渲染用哪个」，不动持久化的选择。
  let active = ppActiveTab();
  if (!available.includes(active)) active = available[0];
  ppEffectiveTab = active;
  if (!o) {
    const hint = el('p', 'hint');
    hint.textContent = t('propPanel.noSelection');
    panel.appendChild(hint);
    // 没选中物体时是**工程级**信息的位置：资产库就该在这里——
    // 它是跨物体、跨工程的东西，挂在某个物体下面会让人以为「只属于这个物体」。
    buildAssetLibrarySection(panel);
    panel.dataset.kind = 'none';
    panel.dataset.key = '';
    buildTabStrip(panel, available, active);
    return;
  }
  panel.dataset.kind = o.kind;
  panel.dataset.key = o.key;
  if (o.kind === 'particle') buildParticleSection(panel, o);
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
  if (kind === 'fx') {
    const fx = getFunction(key.slice(2));
    const bbEl = panel.querySelector('#pp-billboard');
    if (bbEl && fx && document.activeElement !== bbEl) bbEl.checked = fx.billboard !== false;
    // 广告牌开启时自转输入禁用（与粒子/组行一致；自转在非广告牌下才可见）
    const allBB = !fx || fx.billboard !== false;
    panel.querySelectorAll('input[data-prop="spin"]').forEach(inp => { inp.disabled = allBB; });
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
// 的动作都得自己喊一声，否则面板会停在旧内容上。
// 订阅只调 `updatePropPanel`（签名没变就不重建），所以开销 = 一次签名比较。
// 早先这里还订阅了模式变化（编辑模式的元素/控制点选择变了要重画）——物体线删除后没有第二个触发源了。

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