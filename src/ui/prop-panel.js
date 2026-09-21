// 动态属性面板：按当前选中对象渲染可调属性。行首菱形 = 属性轨道开关（点亮进入时间轴，熄灭移除，有帧时弹确认）。
// 约定：有关键帧时改播放头之前的那一帧，没有关键帧则改基础值（改值永不建帧）；结构变化时重建面板，其余仅轻量回显。

import { t, LANG } from '../i18n/i18n.js';
import { state, setDirty, getFunction, getParticle, isDerivedParticle, propComps, isPropEnabled, setPropEnabled, enabledPropsOf } from '../state/constants.js';
import { rotVectorAt, spinVectorAt, orbitCenterAt, componentValueAt, particleValueAt, rebuildPoints } from '../objects/animation.js';
import { currentSelected, selectedGroupName, effectToolLayer } from '../viewport/interaction.js';
import { targetComponentValue } from './object-tree.js';
import { modalConfirm, rgbaToHex, hexToRgba } from './ui.js';
import { openColorPicker } from './color-picker.js';
import { palette } from './palette.js';
import { pushUndo, beginContinuous, endContinuous } from '../state/undo.js';
import { editValueAtPlayheadInner, propHasKeyframes, removePropTracks } from '../objects/edit.js';
import { getTextObject, FONT_STACKS, ALIGNS, WEIGHTS } from '../objects/text-objects.js';
import { AUDIO_PROPS, audioOwnerId, audioPropDef, isAudioProp } from '../objects/audio-props.js';
import { audioBpmText, audioBeatCountText } from '../objects/audio-assets.js';
import { effTrackExists, effTrackValueAt, effTrackWrite, effTrackSetKf, effTrackRemove } from '../effects/effect-kf.js';
import { quantizePreviewTime } from '../script/emitter-preview.js';

const FONT_CUSTOM = '__custom__';

// 半透明色块底衬：与 .checker-bg 同一组 token（色板覆盖其上时用）
function checkerBg() {
  return `repeating-conic-gradient(${palette('checkerA')} 0 25%, ${palette('checkerB')} 0 50%) 0 0 / 10px 10px`;
}

function el(tag, cls) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  return node;
}

// 行内图标槽：排布为 [标签] [控件] [图标…]，图标必须最后 append（塞进标签格会随标签宽度漂移）
function rowIcons(row) {
  const box = el('div', 'prow-icons');
  row.appendChild(box);
  return box;
}
function fmt(v) {
  return (typeof v === 'number' && isFinite(v)) ? String(Math.round(v * 100) / 100) : '';
}

// 数值输入格：轴字母用真 span 而非 placeholder；三格共用 .vec3 外框
function vec3Seg(comp) {
  const seg = el('div', 'vec3-seg');
  if (comp) {
    const lab = el('span', 'vec3-axis');
    lab.textContent = String(comp).toUpperCase();
    seg.appendChild(lab);
  }
  return seg;
}

// 当前面板目标：普通粒子轨道按 id 归属（与时间轴树一致）；派生粒子由脚本生成，不参与轨道
function particleSelIds() {
  const ids = [];
  for (const id of state.selected) {
    const p = getParticle(id);
    if (p && !isDerivedParticle(p)) ids.push(id);
  }
  return ids;
}

function propPanelTarget() {
  if (state.selectedFunction) return { kind: 'fx', key: 'f:' + state.selectedFunction };
  if (state.selectedText) return { kind: 'text', key: 't:' + state.selectedText };
  if (state.selectedAudio) return { kind: 'audio', key: audioOwnerId(state.selectedAudio) };
  if (state.selectedEffectId) return { kind: 'effect', key: 'eff:' + state.selectedEffectId };
  const g = selectedGroupName();
  if (g) return { kind: 'group', key: 'g:' + g };
  if (state.selected.size > 0) {
    const ids = particleSelIds();
    return { kind: 'particle', key: ids[0] || [...state.selected][0], ids };
  }
  if (state.selectedCamera) return { kind: 'camera', key: 'c:' + state.selectedCamera };
  return null;
}

function refreshTlAfterToggle() {
  import('./timeline-tree.js').then(m => m.refreshTimelineTree(true)).catch(() => {});
  import('./timeline-layers.js').then(m => m.drawTimelineLayers()).catch(() => {});
  updatePropPanel();
}
// 菱形开关状态：多选粒子时全部点亮才算点亮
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
  // 音频属性有自己的量纲与范围（0..2 音量、0.25..4 倍速…），步长/上下限取自属性表
  const adef = isAudioProp(prop) ? audioPropDef(prop) : null;
  const setRange = (inp) => {
    if (adef) { inp.step = adef.step; inp.min = String(adef.min); inp.max = String(adef.max); return; }
    inp.step = prop === 'pos' || prop === 'center' || prop === 'target' ? '0.1' : '1';
  };
  const mk = (comp) => {
    const seg = vec3Seg(comp);
    const inp = el('input', 'pp-num');
    inp.type = 'number';
    setRange(inp);
    bindNumInput(inp, kind, key, prop, comp);
    seg.appendChild(inp);
    vec.appendChild(seg);
  };
  if (comps.length === 0) {
    const seg = vec3Seg(null);
    const inp = el('input', 'pp-num');
    inp.type = 'number';
    setRange(inp);
    bindNumInput(inp, kind, key, prop, '');
    seg.appendChild(inp);
    vec.appendChild(seg);
  } else {
    comps.forEach(mk);
  }
  row.appendChild(vec);
  const icons = rowIcons(row);
  if (withSpace) icons.appendChild(spaceBtn(kind, key, withSpace));
  icons.appendChild(diamondBtn(keys || [key], prop, diamondTitle));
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

function plainRow(body, labelText, ctrl) {
  const row = el('label', 'row');
  const lab = el('span', '');
  lab.textContent = labelText;
  row.appendChild(lab);
  row.appendChild(ctrl);
  body.appendChild(row);
  return row;
}

// 分区 = 可点击标题条 + 内容体（带折叠箭头）；折叠状态存 localStorage（面板会重建，不能只活 DOM 上）
const PP_SEC_KEY = 'pdraw-pp-sections';
// 默认展开集按**后缀**匹配，粒子/函数对象/摄像机面板的 xxx-transform 也默认展开
// （「变换」就是那些面板的全部内容，折起来等于什么都不显示）
const PP_SEC_DEFAULT_OPEN = new Set(['shape', 'sampling', 'transform', 'emitter']);
let ppSecState = null;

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

/** 测试用：重置缓存 */
export function _resetPpSections() { ppSecState = null; }

/**
 * 建分区，返回内容体（调用方把行 append 到它上面）。
 * @param {HTMLElement} panel
 * @param {string} id      折叠状态键（同一对象类型下唯一）
 * @param {string} titleKey i18n 键
 * @param {{extra?:HTMLElement, cls?:string, open?:boolean}} [opts] `open` 覆盖默认展开状态
 */
function section(panel, id, titleKey, opts = {}) {
  const bodyEl = el('div', 'pp-sec-body');
  const sec = el('div', 'pp-sec' + (opts.cls ? ' ' + opts.cls : ''));
  // 各面板自带的 section() 长得像（asset-panel/effect-panel 也各有一份），但折叠状态各管各的，
  // 合成一个反而要传一堆开关
  // noinspection DuplicatedCode
  sec.dataset.secId = id;
  const head = el('button', 'pp-sec-head');
  head.type = 'button';
  const caret = el('span', 'pp-sec-caret');
  const title = el('span', 'pp-sec-title');
  title.textContent = t(titleKey);
  head.append(title, caret);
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

// 寿命行：粒子区与对象区共用结构；change 行为由调用方挂接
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

// 文字样式区（改动即时重生成粒子）
function textStyleApply(tx, patch) {
  import('./text-tool.js').then(({ applyTextStyle }) => applyTextStyle(tx, patch, true)).catch(() => {});
}
function textStyleEnd() {
  import('./text-tool.js').then(({ endTextStyleEdit }) => endTextStyleEdit()).catch(() => {});
}
function buildTextSection(body, tx) {
  // 文字内容本身是大输入框，不做折叠，只借 .pp-sec 的边框/间距保持视觉一致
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

// 效果对象：位置 = 效果中心（center.x/y/z 是效果级轨道，与效果面板同一套 effTrack 逻辑）。
function effectCenterRow(body, fx, axis, i) {
  const target = 'center.' + axis;
  const localT = () => Math.max(0, (state.time || 0) - (Number(fx.start) || 0));
  const hasKf = effTrackExists(fx, target);
  const val = hasKf ? effTrackValueAt(fx, target, localT()) : fx.center[i];

  const row = el('div', 'prow');
  const lab = el('span', 'prow-label');
  lab.textContent = t('prop.pos') + ' ' + axis.toUpperCase();
  row.appendChild(lab);
  const vec = el('div', 'vec3');
  const seg = vec3Seg(null);
  const inp = el('input', 'pp-num');
  inp.type = 'number';
  inp.step = '0.1';
  inp.value = String(val);
  inp.dataset.effId = fx.id;
  inp.dataset.effTarget = target;
  inp.dataset.effComp = String(i);
  seg.appendChild(inp);
  vec.appendChild(seg);
  row.appendChild(vec);

  const icons = rowIcons(row);
  const b = el('button', 'pp-diamond' + (hasKf ? ' on' : ''));
  b.type = 'button';
  b.textContent = '◆';
  b.title = t(hasKf ? 'propPanel.diamondOff' : 'propPanel.diamondOn');
  b._eff = { owner: fx, target, i };
  b.addEventListener('click', () => {
    pushUndo();
    setDirty(true);
    if (effTrackExists(fx, target)) effTrackRemove(fx, target);
    else effTrackSetKf(fx, target, quantizePreviewTime(localT()), fx.center[i]);
    // 轨道行在时间轴左轨效果行下面：刷新左轨与效果面板，预览由主循环每帧刷新
    import('./timeline-tree.js').then(m => m.refreshTimelineTree(true)).catch(() => {});
    import('./effect-panel.js').then(m => m.refreshEffectPanel()).catch(() => {});
    refreshPropPanel();
  });
  icons.appendChild(b);

  inp.addEventListener('input', () => {
    inp._contTok = beginContinuous(inp._contTok);
    const v = parseFloat(inp.value);
    if (!isFinite(v)) return;
    setDirty(true);
    if (effTrackExists(fx, target)) effTrackWrite(fx, target, v, localT());
    else fx.center[i] = v;
  });
  inp.addEventListener('change', () => endContinuous(inp._contTok));

  body.appendChild(row);
  return row;
}

// 效果对象：旋转 = 当前作用层的整体旋转（rot.x/y/z 是层轨道）。
function effectRotRow(body, fx, layer, axis, i) {
  if (!layer || layer.kind !== 'emitter') return;
  const target = 'rot.' + axis;
  const localT = () => Math.max(0, (state.time || 0) - (Number(fx.start) || 0));
  const hasKf = effTrackExists(layer, target);
  const val = hasKf ? effTrackValueAt(layer, target, localT()) : layer.rot[i];

  const row = el('div', 'prow');
  const lab = el('span', 'prow-label');
  lab.textContent = t('eff.param.' + 'rot' + axis.toUpperCase());
  row.appendChild(lab);
  const vec = el('div', 'vec3');
  const seg = vec3Seg(null);
  const inp = el('input', 'pp-num');
  inp.type = 'number';
  inp.step = '1';
  inp.value = String(val);
  inp.dataset.effId = fx.id;
  inp.dataset.effTarget = target;
  inp.dataset.effComp = String(i);
  inp.dataset.effLayer = String((fx.layers || []).indexOf(layer));
  seg.appendChild(inp);
  vec.appendChild(seg);
  row.appendChild(vec);

  const icons = rowIcons(row);
  const b = el('button', 'pp-diamond' + (hasKf ? ' on' : ''));
  b.type = 'button';
  b.textContent = '◆';
  b.title = t(hasKf ? 'propPanel.diamondOff' : 'propPanel.diamondOn');
  b._eff = { owner: layer, target, i };
  b.addEventListener('click', () => {
    pushUndo();
    setDirty(true);
    if (effTrackExists(layer, target)) effTrackRemove(layer, target);
    else effTrackSetKf(layer, target, quantizePreviewTime(localT()), layer.rot[i]);
    import('./timeline-tree.js').then(m => {
      if (m.ensureExpanded) m.ensureExpanded(`eff:${fx.id}:layer:${(fx.layers || []).indexOf(layer)}`);
      m.refreshTimelineTree(true);
    }).catch(() => {});
    import('./effect-panel.js').then(m => m.refreshEffectPanel()).catch(() => {});
    refreshPropPanel();
  });
  icons.appendChild(b);

  inp.addEventListener('input', () => {
    inp._contTok = beginContinuous(inp._contTok);
    const v = parseFloat(inp.value);
    if (!isFinite(v)) return;
    setDirty(true);
    if (effTrackExists(layer, target)) effTrackWrite(layer, target, v, localT());
    else layer.rot[i] = v;
  });
  inp.addEventListener('change', () => endContinuous(inp._contTok));

  body.appendChild(row);
}

// 选中层时：位置 = 层位移（pos.x/y/z 是层轨道）。
function effectLayerPosRow(body, fx, layer, axis, i) {
  if (!layer || layer.kind !== 'emitter') return;
  const target = 'pos.' + axis;
  const localT = () => Math.max(0, (state.time || 0) - (Number(fx.start) || 0));
  const hasKf = effTrackExists(layer, target);
  const val = hasKf ? effTrackValueAt(layer, target, localT()) : layer.pos[i];

  const row = el('div', 'prow');
  const lab = el('span', 'prow-label');
  lab.textContent = t('prop.pos') + ' ' + axis.toUpperCase();
  row.appendChild(lab);
  const vec = el('div', 'vec3');
  const seg = vec3Seg(null);
  const inp = el('input', 'pp-num');
  inp.type = 'number';
  inp.step = '0.1';
  inp.value = String(val);
  inp.dataset.effId = fx.id;
  inp.dataset.effTarget = target;
  inp.dataset.effComp = String(i);
  inp.dataset.effLayer = String((fx.layers || []).indexOf(layer));
  seg.appendChild(inp);
  vec.appendChild(seg);
  row.appendChild(vec);

  const icons = rowIcons(row);
  const b = el('button', 'pp-diamond' + (hasKf ? ' on' : ''));
  b.type = 'button';
  b.textContent = '◆';
  b.title = t(hasKf ? 'propPanel.diamondOff' : 'propPanel.diamondOn');
  b._eff = { owner: layer, target, i };
  b.addEventListener('click', () => {
    pushUndo();
    setDirty(true);
    if (effTrackExists(layer, target)) effTrackRemove(layer, target);
    else effTrackSetKf(layer, target, quantizePreviewTime(localT()), layer.pos[i]);
    import('./timeline-tree.js').then(m => {
      if (m.ensureExpanded) m.ensureExpanded(`eff:${fx.id}:layer:${(fx.layers || []).indexOf(layer)}`);
      m.refreshTimelineTree(true);
    }).catch(() => {});
    import('./effect-panel.js').then(m => m.refreshEffectPanel()).catch(() => {});
    refreshPropPanel();
  });
  icons.appendChild(b);

  inp.addEventListener('input', () => {
    inp._contTok = beginContinuous(inp._contTok);
    const v = parseFloat(inp.value);
    if (!isFinite(v)) return;
    setDirty(true);
    if (effTrackExists(layer, target)) effTrackWrite(layer, target, v, localT());
    else layer.pos[i] = v;
  });
  inp.addEventListener('change', () => endContinuous(inp._contTok));

  body.appendChild(row);
}

function buildEffectSection(body, fx) {
  const tfBody = section(body, 'effect-transform', 'obj.sec.transform');
  if (!Array.isArray(fx.center)) fx.center = [0, 0, 0];

  const li = Number.isInteger(state.selectedLayerIndex) && state.selectedLayerIndex >= 0 ? state.selectedLayerIndex : -1;
  const layer = li >= 0 ? (fx.layers || [])[li] : null;
  if (layer && layer.kind === 'emitter') {
    if (!Array.isArray(layer.pos)) layer.pos = [0, 0, 0];
    if (!Array.isArray(layer.rot)) layer.rot = [0, 0, 0];
    effectLayerPosRow(tfBody, fx, layer, 'x', 0);
    effectLayerPosRow(tfBody, fx, layer, 'y', 1);
    effectLayerPosRow(tfBody, fx, layer, 'z', 2);
    effectRotRow(tfBody, fx, layer, 'x', 0);
    effectRotRow(tfBody, fx, layer, 'y', 1);
    effectRotRow(tfBody, fx, layer, 'z', 2);
  } else {
    effectCenterRow(tfBody, fx, 'x', 0);
    effectCenterRow(tfBody, fx, 'y', 1);
    effectCenterRow(tfBody, fx, 'z', 2);
  }
}

function buildCameraSection(body) {
  const tfBody = section(body, 'camera-transform', 'obj.sec.transform');
  buildTrackRows(tfBody, 'camera', propPanelTarget().key, ['pos', 'rot', 'target', 'fov']);
}

// 音频对象：可关键帧的播放属性（音量/倍速/声像/淡入/淡出）+ 只读的音频信息
function buildAudioSection(body, a) {
  const bodyEl = section(body, 'audio-play', 'audioObj.sec.play', { open: true });
  buildTrackRows(bodyEl, 'audio', audioOwnerId(a.id), AUDIO_PROPS.map(d => d.key));
  const infoBody = section(body, 'audio-info', 'audioObj.sec.info');
  const addInfo = (labelKey, value) => {
    const row = el('div', 'row info');
    const lab = el('span', '');
    lab.textContent = t(labelKey);
    const val = el('span', 'info-val');
    val.textContent = value;
    row.append(lab, val);
    infoBody.appendChild(row);
  };
  addInfo('audioObj.info.file', a.name + '.' + (a.fmt || 'ogg'));
  addInfo('audioObj.info.length', ((a.durMs || 0) / 1000).toFixed(3) + 's');
  addInfo('audioObj.info.bpm', audioBpmText(a));
  addInfo('audioObj.info.beats', audioBeatCountText(a));
  addInfo('audioObj.info.hops', String(a.hopCount || 0));
  addInfo('audioObj.info.start', ((a.st || 0) / 1000).toFixed(3) + 's');
}

// —— 面板装配 ——

function rebuildPropPanel(panel) {
  const o = propPanelTarget();
  panel.innerHTML = '';
  if (!o) {
    const hint = el('p', 'hint');
    hint.textContent = t('propPanel.noSelection');
    panel.appendChild(hint);
    // 资产库已拆成独立的「资产库」图标选项卡（asset-panel.js），不再挂在这里
    panel.dataset.kind = 'none';
    panel.dataset.key = '';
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
  else if (o.kind === 'effect') {
    const fx = state.effects.find(e => e && e.id === o.key.slice(4));
    if (fx) buildEffectSection(panel, fx);
  }
  else if (o.kind === 'camera') buildCameraSection(panel);
  else if (o.kind === 'audio') {
    const a = state.audios.find(x => x.id === o.key.slice(2));
    if (a) buildAudioSection(panel, a);
  }
}

// 重建判定串：文字样式字段不参与（输入中不重建，避免打断输入/丢焦点），
// 样式等字段由 updatePropPanelValues 在未聚焦时轻量回显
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
  if (o.kind === 'effect') {
    const fx = state.effects.find(e => e && e.id === o.key.slice(4));
    if (fx) {
      s += ';T:' + JSON.stringify(fx.tracks || {}) + ';C:' + JSON.stringify(fx.center || []);
      const layer = effectToolLayer(fx);
      if (layer) s += ';LT:' + JSON.stringify(layer.tracks || {}) + ';LP:' + JSON.stringify(layer.pos || []) + ';LR:' + JSON.stringify(layer.rot || []);
    }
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
    panel.querySelectorAll('.pp-space').forEach(b => {
      const which = b.dataset.which;
      if (!which) return;
      const world = (which === 'rot' ? tx.rotSpace : tx.spinSpace) === 'world';
      b.textContent = world ? 'W' : 'L';
      b.title = t(world ? 'rotSpace.world' : 'rotSpace.local');
    });
  }
  if (kind === 'effect') {
    const fx = state.effects.find(e => e && e.id === key.slice(4));
    if (!fx) return;
    const localT = Math.max(0, state.time - (Number(fx.start) || 0));
    panel.querySelectorAll('input[data-eff-target]').forEach(inp => {
      if (document.activeElement === inp) return;
      const target = inp.dataset.effTarget;
      const i = parseInt(inp.dataset.effComp, 10);
      const li = inp.dataset.effLayer != null ? parseInt(inp.dataset.effLayer, 10) : -1;
      const owner = li >= 0 ? (fx.layers || [])[li] : fx;
      if (!owner) return;
      let v;
      if (target.startsWith('center.')) v = effTrackExists(owner, target) ? effTrackValueAt(owner, target, localT) : (owner.center || [0, 0, 0])[i];
      else if (target.startsWith('pos.')) v = effTrackExists(owner, target) ? effTrackValueAt(owner, target, localT) : (owner.pos || [0, 0, 0])[i];
      else if (target.startsWith('rot.')) v = effTrackExists(owner, target) ? effTrackValueAt(owner, target, localT) : (owner.rot || [0, 0, 0])[i];
      else return;
      inp.value = fmt(v);
    });
    panel.querySelectorAll('.pp-diamond').forEach(b => {
      if (!b._eff) return;
      const on = effTrackExists(b._eff.owner, b._eff.target);
      b.classList.toggle('on', on);
      b.title = t(on ? 'propPanel.diamondOff' : 'propPanel.diamondOn');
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

// 面板不每帧重建：updatePropPanel 只在 writePointBuffers(full) 里被调（结构变化时）；
// 让面板内容该变、但没重写缓冲的动作必须自己触发刷新，否则面板停在旧内容上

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