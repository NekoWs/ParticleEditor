// 效果面板：模板一键插入 + 当前效果的层/参数/轨道/上色点编辑。
//
// 设计约束（都来自设计文档，别在这里破）：
// - 参数分「常用 / 高级」两层，常用区同屏不超过 12 个（effect-params.js 的 MAX_COMMON_PARAMS，
//   测试里有断言）。面板只按模式表渲染，不自己拼键名、不自己定范围。
// - 参数改动直接写回 state.effects，然后通知外部（main.js）刷新预览——预览是唯一的反馈。
// - 面板里的模型改动都走撤销栈：离散动作改之前 pushUndo()；拖动/逐字输入用
//   beginContinuous()/endContinuous() 合并成一步（与 prop-panel 同一套约定）。
// - 模板是「插入一个普通效果」：插入后和手搭的效果完全一样（可以改、可以删、可以导出）。
// - 视觉对齐属性面板（prop-panel）那套：可折叠分区标题条（.eff-sec）、三列行网格
//   （标签右对齐 | 控件 | 图标）、颜色走 hex + 取色器、全部颜色/尺度吃主题令牌。
// - 效果列表不在面板里：唯一入口是底部时间轴左轨（同一份列表画两处只会不同步）。

import { t, tf } from '../core/i18n.js';
import { state, setDirty } from '../core/constants.js';
import { modalAlert, rgbaToHex, hexToRgba } from './ui.js';
import { openColorPicker } from './color-picker.js';
import { EFFECT_TEMPLATES } from '../core/effects/effect-templates.js';
import { layerParamGroups, behaviorParams } from '../core/effects/effect-params.js';
import {
  insertEffectFromTemplate, insertBlankEffect, selectEffect, activeEffect,
} from '../core/effects/effect-actions.js';
import { addEmitterLayer, addScriptLayer, removeLayer, moveLayer, toggleLayer, changePlacement } from '../core/effects/effect-layers.js';
import { validateScriptSource } from '../core/effects/script-layer.js';
import { THUMB_TYPES, drawPlacementThumb } from '../core/effects/placement-thumbs.js';
import { behaviorTypes, addBehavior, removeBehaviorAt, setBehaviorAt } from '../core/effects/effect-behaviors.js';
import {
  layerTrackTargets, effTrackExists, effTrackEnsure, effTrackRemove, effTrackValueAt,
  effTrackWrite, effTrackSetKf, effLoopKeys, effBaseValue,
} from '../core/effects/effect-kf.js';
import { quantizePreviewTime } from '../core/script/emitter-preview.js';
import { pushUndo, beginContinuous, endContinuous } from '../state/undo.js';

let host = null;
let onChange = null;      // main.js 注入：刷新预览
let onExportPack = null;  // main.js 注入：导出效果包
let bound = false;
let layerSel = 0;         // 当前在编辑哪一层（按索引）
let lastFx = null;        // 上次渲染的效果：换效果时把选中层归零

export function initEffectPanel(opts = {}) {
  host = document.getElementById('pane-effects');
  if (!host) return;
  if (opts.onChange) onChange = opts.onChange;
  bound = true;
  refreshEffectPanel();
}

/** 设置改动回调（main.js 用来刷新视口预览与标题） */
export function setEffectPanelChangeHandler(fn) { onChange = fn; }

/** 设置效果包导出回调（main.js 接 io 的 exportEffectPackFile；导入入口在顶栏「导入」菜单） */
export function setEffectPanelPackHandlers({ exportPack } = {}) {
  if (exportPack) onExportPack = exportPack;
}

function changed() {
  setDirty(true);
  if (typeof onChange === 'function') onChange();
}

// —— 分区（与属性面板同一套折叠分区观感；状态存 localStorage，面板每帧可能重建） ——
const EFF_SEC_KEY = 'pdraw-eff-sections';
const EFF_SEC_DEFAULT_OPEN = new Set(['templates', 'layers', 'common']);
let effSecState = null;
function effSecMap() {
  if (effSecState) return effSecState;
  try { effSecState = JSON.parse(localStorage.getItem(EFF_SEC_KEY) || '{}'); }
  catch (_) { effSecState = {}; }
  return effSecState;
}
function effSection(box, id, titleKey, opts = {}) {
  const sec = document.createElement('div');
  sec.className = 'eff-sec' + (opts.cls ? ' ' + opts.cls : '');
  sec.dataset.secId = id;
  const head = document.createElement('button');
  head.type = 'button';
  head.className = 'eff-sec-head';
  const caret = document.createElement('span');
  caret.className = 'eff-sec-caret';
  const title = document.createElement('span');
  title.className = 'eff-sec-title';
  title.textContent = t(titleKey);
  head.append(title, caret);
  if (opts.extra) head.appendChild(opts.extra);
  const body = document.createElement('div');
  body.className = 'eff-sec-body';
  sec.append(head, body);
  box.appendChild(sec);
  const apply = (open) => {
    sec.classList.toggle('collapsed', !open);
    head.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  const stored = effSecMap();
  apply(Object.prototype.hasOwnProperty.call(stored, id) ? !!stored[id] : (opts.open === true || EFF_SEC_DEFAULT_OPEN.has(id)));
  head.addEventListener('click', () => {
    const open = sec.classList.contains('collapsed');
    apply(open);
    effSecMap()[id] = open;
    try { localStorage.setItem(EFF_SEC_KEY, JSON.stringify(effSecMap())); } catch (_) { /* 存不了就只活在本会话 */ }
  });
  return body;
}

// 提示行
function hintRow(box, textKey) {
  const p = document.createElement('div');
  p.className = 'eff-hint';
  p.textContent = t(textKey);
  box.appendChild(p);
  return p;
}

// —— 行骨架：三列 grid（标签右对齐 | 控件 | 图标），与 #prop-panel .prow 同规格 ——
function effRow(labelText, control, icons) {
  const row = document.createElement('label');
  row.className = 'eff-row';
  const lab = document.createElement('span');
  lab.className = 'eff-label';
  lab.textContent = labelText;
  row.appendChild(lab);
  const ctrl = document.createElement('div');
  ctrl.className = 'eff-ctrl';
  if (control) ctrl.appendChild(control);
  row.appendChild(ctrl);
  if (icons && icons.length) {
    const ic = document.createElement('div');
    ic.className = 'eff-icons';
    for (const b of icons) ic.appendChild(b);
    row.appendChild(ic);
  }
  return row;
}

function kfButton(hasKf, onToggle) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'eff-kf-btn' + (hasKf ? ' on' : '');
  b.textContent = '◆';
  b.title = t('eff.kf.hint');
  b.addEventListener('click', () => onToggle(b));
  return b;
}

// 颜色换算（emit.color 的基础值是 '#rrggbb'，轨道帧是 [r,g,b]）
function rgbOf(hex) {
  const s = String(hex || '#ffffff');
  if (!/^#[0-9a-fA-F]{6}$/.test(s)) return [1, 1, 1];
  return [parseInt(s.slice(1, 3), 16) / 255, parseInt(s.slice(3, 5), 16) / 255, parseInt(s.slice(5, 7), 16) / 255];
}
function hexOf(rgb) {
  const c = (v) => Math.max(0, Math.min(255, Math.round(Number(v) * 255))).toString(16).padStart(2, '0');
  return '#' + c(rgb[0]) + c(rgb[1]) + c(rgb[2]);
}

// 颜色控件（hex 文本 + 取色器色块）：参数行与上色点行共用同一套（不复制两份）
function colorControl(value, onWrite) {
  const wrap = document.createElement('div');
  wrap.className = 'eff-color';
  const inp = document.createElement('input');
  inp.type = 'text';
  inp.className = 'pp-color';
  inp.maxLength = 9;
  inp.spellcheck = false;
  inp.value = typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#ffffff';
  const sw = document.createElement('button');
  sw.type = 'button';
  sw.className = 'color-swatch';
  sw.title = t('blk.colorPicker');
  const updSwatch = () => {
    const rgba = hexToRgba(inp.value);
    sw.style.background = rgba
      ? 'linear-gradient(' + rgbaToHex(rgba[0], rgba[1], rgba[2], rgba[3]) + ', ' + rgbaToHex(rgba[0], rgba[1], rgba[2], rgba[3]) + ')'
      : '';
  };
  updSwatch();
  inp.addEventListener('input', () => { inp._contTok = beginContinuous(inp._contTok); onWrite(inp.value); changed(); updSwatch(); });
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
        onWrite(inp.value);
        changed();
        updSwatch();
      },
    });
  });
  wrap.appendChild(inp);
  wrap.appendChild(sw);
  return wrap;
}

// 参数控件（含 kf 意识：有轨道时显示播放头时刻的值、编辑即打帧；◆ 建轨/删轨）。
// owner = layer 或 effect（效果级 center 轨道）；writeBase 是「无轨道时」的写入口。
function paramRow(def, value, write, opts = {}) {
  const icons = [];
  if (opts.kf) icons.push(kfButton(!!opts.kfOn, (btn) => {
    if (typeof opts.kfToggle === 'function') opts.kfToggle(btn);
  }));

  let control;
  if (def.type === 'color') {
    // 颜色：hex 文本 + 取色器（新 UI 标准，不再用原生颜色井——它跨列拉伸导致换行溢出）
    control = colorControl(value, write);
  } else if (def.type === 'enum') {
    const sel = document.createElement('select');
    for (const o of def.options || []) {
      const op = document.createElement('option');
      op.value = o.value;
      op.textContent = t(o.labelKey);
      if (o.value === value) op.selected = true;
      sel.appendChild(op);
    }
    sel.addEventListener('change', () => { pushUndo(); write(sel.value); changed(); });
    control = sel;
  } else if (def.type === 'text') {
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.value = value == null ? '' : String(value);
    inp.addEventListener('change', () => { pushUndo(); write(inp.value); changed(); });
    control = inp;
  } else {
    // 数值：滑块 + 数字框（滑块给手感，数字框给精确值）
    const wrap = document.createElement('div');
    wrap.className = 'eff-range';
    const range = document.createElement('input');
    range.type = 'range';
    const num = document.createElement('input');
    num.type = 'number';
    num.min = String(def.min);
    num.max = String(def.max);
    num.step = String(def.step || 1);
    num.value = String(value);
    num.className = 'eff-num';
    // 对数（三次方）映射：数量这类跨数量级的整数用滑块位置 t→min+(max−min)·t³（低段细腻）
    const LOG = def.log === true;
    const clampV = (raw) => {
      let v = Number(raw);
      if (!Number.isFinite(v)) v = def.def;
      if (def.int) v = Math.round(v);
      return Math.min(def.max, Math.max(def.min, v));
    };
    if (LOG) {
      range.min = '0'; range.max = '1000'; range.step = '1';
      range.value = String(Math.round(Math.cbrt((clampV(value) - def.min) / (def.max - def.min)) * 1000));
    } else {
      range.min = String(def.min);
      range.max = String(def.max);
      range.step = String(def.step || 1);
      range.value = String(clampV(value));
    }
    const vOf = (pos) => def.min + (def.max - def.min) * Math.pow(Math.max(0, Math.min(1000, Number(pos))) / 1000, 3);
    const syncRange = () => {
      const v = clampV(LOG ? vOf(range.value) : Number(range.value));
      num.value = String(v);
      write(v);
      changed();
    };
    const syncNum = () => {
      const v = clampV(Number(num.value));
      range.value = LOG ? String(Math.round(Math.cbrt((v - def.min) / (def.max - def.min)) * 1000)) : String(v);
      write(v);
      changed();
    };
    range.addEventListener('input', () => { range._contTok = beginContinuous(range._contTok); syncRange(); });
    range.addEventListener('change', () => endContinuous(range._contTok));
    num.addEventListener('change', () => { pushUndo(); syncNum(); });
    wrap.appendChild(range);
    wrap.appendChild(num);
    control = wrap;
  }
  const row = effRow(t(def.labelKey), control, icons);
  row.dataset.param = def.key || '';
  return row;
}

// 参数写回哪一段：排布参数进 layer.placement.params，其余（发射 + 观感）进 layer.emit
function writerFor(layer, def) {
  if (def.group === 'placement') return (v) => { layer.placement.params[def.key] = v; };
  return (v) => { layer.emit[def.key] = v; };
}

// —— 层字段：贴图 / 混合 / 层整体旋转 ——
function renderLayerFields(box, fx, layer) {
  const localT = () => Math.max(0, (state.time || 0) - (Number(fx.start) || 0));
  const texNames = Object.keys(state.textures || {});
  const mkSel = (labelKey, options, current, write) => {
    const sel = document.createElement('select');
    for (const o of options) {
      const op = document.createElement('option');
      op.value = o.value;
      op.textContent = o.label;
      if (o.value === current) op.selected = true;
      sel.appendChild(op);
    }
    sel.addEventListener('change', () => { pushUndo(); write(sel.value); changed(); });
    const row = effRow(t(labelKey), sel, null);
    row.dataset.field = labelKey;
    return row;
  };
  box.appendChild(mkSel('eff.panel.texture', [{ value: '', label: t('eff.panel.none') }].concat(texNames.map(n => ({ value: n, label: n }))), layer.uv ? layer.uv.texture : '', (v) => {
    layer.uv = { ...(layer.uv || { mode: 'static', cols: 1, rows: 1, fps: 12 }), texture: v };
  }));
  box.appendChild(mkSel('eff.panel.blend', [
    { value: 'normal', label: t('eff.blend.normal') },
    { value: 'additive', label: t('eff.blend.additive') },
  ], layer.blend || 'normal', (v) => { layer.blend = v; }));

  // 层位移（世界单位）：三条 kf 意识行（offset.x/y/z 轨道，编译成位移伪行为）
  if (!Array.isArray(layer.offset)) layer.offset = [0, 0, 0];
  for (const [i, pair] of [['eff.param.x', 'x'], ['eff.param.y', 'y'], ['eff.param.z', 'z']].entries()) {
    const labelKey = pair[0], axis = pair[1];
    const target = 'offset.' + axis;
    const hasKf = effTrackExists(layer, target);
    const val = hasKf ? effTrackValueAt(layer, target, localT()) : layer.offset[i];
    const write = (v) => {
      if (hasKf) effTrackWrite(layer, target, v, localT());
      else layer.offset[i] = v;
    };
    box.appendChild(paramRow({ type: 'number', labelKey, key: 'offset' + axis.toUpperCase(), min: -10, max: 10, step: 0.05, def: 0 }, val, write, {
      kf: true, kfOn: hasKf,
      kfToggle: () => {
        pushUndo();
        if (hasKf) effTrackRemove(layer, target);
        else effTrackSetKf(layer, target, quantizePreviewTime(localT()), layer.offset[i]);
        changed();
        refreshEffectPanel();
      },
    }));
  }

  // 层整体旋转（绕层中心，度）：三条 kf 意识行（rot.x/y/z 轨道）
  if (!Array.isArray(layer.rot)) layer.rot = [0, 0, 0];
  for (const [i, pair] of [['eff.param.rotX', 'x'], ['eff.param.rotY', 'y'], ['eff.param.rotZ', 'z']].entries()) {
    const labelKey = pair[0], axis = pair[1];
    const target = 'rot.' + axis;
    const hasKf = effTrackExists(layer, target);
    const val = hasKf ? effTrackValueAt(layer, target, localT()) : layer.rot[i];
    const write = (v) => {
      if (hasKf) effTrackWrite(layer, target, v, localT());
      else layer.rot[i] = v;
    };
    box.appendChild(paramRow({ type: 'number', labelKey, key: 'rot' + axis.toUpperCase(), min: 0, max: 360, step: 1, def: 0 }, val, write, {
      kf: true, kfOn: hasKf,
      kfToggle: () => {
        pushUndo();
        if (hasKf) effTrackRemove(layer, target);
        else effTrackSetKf(layer, target, quantizePreviewTime(localT()), layer.rot[i]);
        changed();
        refreshEffectPanel();
      },
    }));
  }
}

// —— 效果块字段：起始/时长 + 中心位置（kf 意识：center.x/y/z 是效果级轨道） ——
function renderEffectTiming(box, fx) {
  const localT = () => Math.max(0, (state.time || 0) - (Number(fx.start) || 0));
  const mkNum = (labelKey, key, min, max, step) => {
    const num = document.createElement('input');
    num.type = 'number';
    num.className = 'eff-num';
    num.min = String(min); num.max = String(max); num.step = String(step);
    num.value = String(fx[key]);
    num.addEventListener('change', () => {
      pushUndo();
      let v = Number(num.value);
      if (!Number.isFinite(v)) v = fx[key];
      fx[key] = Math.min(max, Math.max(min, Math.round(v)));
      num.value = String(fx[key]);
      changed();
    });
    return effRow(t(labelKey), num, null);
  };
  box.appendChild(mkNum('eff.panel.start', 'start', 0, 600000, 50));
  box.appendChild(mkNum('eff.panel.duration', 'duration', 200, 600000, 100));

  // 中心位置（移动工具/面板改这里；center.x/y/z 轨道可打帧）
  if (!Array.isArray(fx.center)) fx.center = [0, 0, 0];
  for (const [i, pair] of [['eff.param.x', 'x'], ['eff.param.y', 'y'], ['eff.param.z', 'z']].entries()) {
    const labelKey = pair[0], axis = pair[1];
    const target = 'center.' + axis;
    const hasKf = effTrackExists(fx, target);
    const val = hasKf ? effTrackValueAt(fx, target, localT()) : fx.center[i];
    const write = (v) => {
      if (hasKf) effTrackWrite(fx, target, v, localT());
      else fx.center[i] = v;
    };
    box.appendChild(paramRow({ type: 'number', labelKey, key: axis, min: -10, max: 10, step: 0.05, def: 0 }, val, write, {
      kf: true, kfOn: hasKf,
      kfToggle: () => {
        pushUndo();
        if (hasKf) effTrackRemove(fx, target);
        else effTrackSetKf(fx, target, quantizePreviewTime(localT()), fx.center[i]);
        // 效果级轨道行在时间轴左轨的效果行下面：确保展开，别让用户「建了轨却看不见」
        import('./timeline-tree.js').then(m => { if (m.ensureExpanded) m.ensureExpanded('eff:' + fx.id); }).catch(() => {});
        changed();
        refreshEffectPanel();
      },
    }));
  }
}

function renderParams(box, fx, layerIndex) {
  const layer = (fx.layers || [])[layerIndex];
  if (!layer) {
    hintRow(box, 'eff.panel.noEmitterLayer');
    return;
  }
  if (layer.kind !== 'emitter') {
    renderScriptEditor(box, layer);
    return;
  }
  const localT = () => Math.max(0, (state.time || 0) - (Number(fx.start) || 0));
  renderLayerFields(box, fx, layer);
  renderPlacementPicker(box, layer);
  const { common, advanced } = layerParamGroups(layer);
  const cur = (def) => (def.group === 'placement' ? layer.placement.params[def.key] : layer.emit[def.key]);

  // kf 意识行：有轨道时显示轨道在播放头时刻的值、编辑即打帧；◆ 建轨/删轨。
  // target：数量轨道挂在排布的数量行上（模型里 emit.count 与 placement.count 同源，见 effect-kf）。
  const kfRow = (def, target) => {
    const hasKf = effTrackExists(layer, target);
    let val;
    if (def.type === 'color') val = hasKf ? hexOf(effTrackValueAt(layer, target, localT())) : cur(def);
    else if (def.type === 'number') val = hasKf ? effTrackValueAt(layer, target, localT()) : cur(def);
    else val = cur(def);
    const write = (v) => {
      if (hasKf) effTrackWrite(layer, target, def.type === 'color' ? rgbOf(v) : v, localT());
      else writerFor(layer, def)(def.type === 'color' ? v : v);
    };
    return paramRow(def, val, write, {
      kf: true,
      kfOn: hasKf,
      kfToggle: () => {
        pushUndo();
        if (hasKf) effTrackRemove(layer, target);
        else {
          const base = def.type === 'color' ? rgbOf(cur(def)) : (Number.isFinite(Number(cur(def))) ? Number(cur(def)) : cur(def));
          effTrackSetKf(layer, target, quantizePreviewTime(localT()), base);
        }
        // 轨道行在时间轴左轨的效果行下面：确保展开
        import('./timeline-tree.js').then(m => { if (m.ensureExpanded) m.ensureExpanded('eff:' + fx.id); }).catch(() => {});
        changed();
        refreshEffectPanel();
      },
    });
  };

  // 行进入哪个分组，以及它对应哪个轨道目标
  const targetOf = (def) => {
    if (def.group !== 'placement') return 'emit.' + def.key;
    if (def.key === 'count') return 'emit.count';            // 数量：排布 count 与 emit.count 同源
    if (def.key === 'radius') return 'placement.radius';      // 半径：排布参数轨道（__radius 缩放）
    return null;
  };

  const commonBody = effSection(box, 'common', 'eff.panel.common');
  for (const def of common) {
    if (def.key === 'life') { renderLifeRow(commonBody, fx, layer); continue; }
    const target = targetOf(def);
    if (target) commonBody.appendChild(kfRow(def, target));
    else commonBody.appendChild(paramRow(def, cur(def), writerFor(layer, def)));
  }

  if (advanced.length > 0) {
    const advBody = effSection(box, 'advanced', 'eff.panel.advanced', { open: false });
    for (const def of advanced) {
      if (def.key === 'life') { renderLifeRow(advBody, fx, layer); continue; }
      const target = targetOf(def);
      if (target) advBody.appendChild(kfRow(def, target));
      else advBody.appendChild(paramRow(def, cur(def), writerFor(layer, def)));
    }
  }
  renderBehaviors(box, fx, layer);
  renderTrackSection(box, fx, layer);
  renderColorPoints(box, layer);
}

// 寿命：秒（三位小数），上限 = 效果时长；-1 = 无限。
function renderLifeRow(box, fx, layer) {
  const lifeMs = Number.isFinite(Number(layer.emit.life)) ? Number(layer.emit.life) : -1;
  const durSec = Math.max(0.001, (Number(fx.duration) || 2000) / 1000);
  const wrap = document.createElement('div');
  wrap.className = 'eff-range';
  const range = document.createElement('input');
  range.type = 'range';
  range.min = '-1'; range.max = String(durSec); range.step = '0.001';
  range.value = String(lifeMs < 0 ? -1 : Math.min(durSec, lifeMs / 1000));
  const num = document.createElement('input');
  num.type = 'number';
  num.className = 'eff-num';
  num.min = '-1'; num.max = String(durSec); num.step = '0.001';
  num.value = lifeMs < 0 ? '-1' : String(lifeMs / 1000);
  num.title = '-1 = ∞';
  const sync = (raw) => {
    let v = Number(raw);
    if (!Number.isFinite(v)) v = lifeMs < 0 ? -1 : lifeMs / 1000;
    if (v < 0) v = -1;
    else v = Math.min(durSec, Math.max(0, v));
    layer.emit.life = v < 0 ? -1 : Math.round(v * 1000);
    range.value = String(v);
    num.value = String(v);
    changed();
  };
  range.addEventListener('input', () => { range._contTok = beginContinuous(range._contTok); sync(range.value); });
  range.addEventListener('change', () => endContinuous(range._contTok));
  num.addEventListener('change', () => { pushUndo(); sync(num.value); });
  wrap.appendChild(range);
  wrap.appendChild(num);
  const row = effRow(t('eff.param.life'), wrap, null);
  row.dataset.param = 'life';
  box.appendChild(row);
}

// —— 脚本层编辑器（阶段 4 接回）：源码 textarea + 语法校验 + 变量暴露 ——
// 校验只报语法错，**不改语义**（编辑器不重写用户的脚本）。
function renderScriptEditor(box, layer) {
  const srcBody = effSection(box, 'script', 'eff.layer.source', { open: true });
  const ta = document.createElement('textarea');
  ta.className = 'eff-script-src';
  ta.id = 'eff-script-src';
  ta.rows = 8;
  ta.spellcheck = false;
  ta.value = layer.source || '';
  const err = document.createElement('div');
  err.className = 'eff-script-err';
  err.id = 'eff-script-err';
  const setErr = (check) => {
    err.textContent = check.ok ? '' : t('eff.layer.sourceError') + ' ' + (check.error || '');
  };
  setErr(validateScriptSource(ta.value));
  ta.addEventListener('input', () => {
    ta._contTok = beginContinuous(ta._contTok);
    layer.source = ta.value;
    setErr(validateScriptSource(ta.value));
    changed();   // 预览实时刷新：脚本有错时预览会如实报错误条目
  });
  ta.addEventListener('change', () => endContinuous(ta._contTok));
  srcBody.appendChild(ta);
  srcBody.appendChild(err);

  const varsBody = effSection(box, 'vars', 'eff.layer.vars', { open: true });
  const varsBox = document.createElement('div');
  varsBox.className = 'eff-var-list';
  varsBox.id = 'eff-var-list';
  const vars = Array.isArray(layer.vars) ? layer.vars : (layer.vars = []);
  vars.forEach((v, i) => {
    const row = document.createElement('div');
    row.className = 'eff-var-row';
    const name = document.createElement('input');
    name.type = 'text';
    name.className = 'eff-var-name';
    name.placeholder = t('eff.layer.varName');
    name.value = v.name || '';
    name.addEventListener('change', () => {
      pushUndo();
      v.name = name.value.trim();
      changed();
      refreshEffectPanel();
    });
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.className = 'eff-var-expose';
    chk.checked = v.expose === true;
    chk.title = t('eff.layer.varExpose');
    chk.addEventListener('change', () => { pushUndo(); v.expose = chk.checked; changed(); });
    // 初始值（进容器的 vars.base；播放端 setParam 可运行时覆盖它）
    const base = document.createElement('input');
    base.type = 'number';
    base.className = 'eff-var-base';
    base.step = '0.1';
    base.title = t('eff.layer.varBase');
    base.value = String(Number(v.base) || 0);
    base.addEventListener('change', () => {
      pushUndo();
      v.base = Number(base.value) || 0;
      base.value = String(v.base);
      changed();
    });
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'eff-layer-btn';
    del.textContent = '×';
    del.addEventListener('click', () => {
      pushUndo();
      vars.splice(i, 1);
      changed();
      refreshEffectPanel();
    });
    row.appendChild(name);
    row.appendChild(base);
    row.appendChild(chk);
    row.appendChild(del);
    varsBox.appendChild(row);
  });
  const addVar = document.createElement('button');
  addVar.type = 'button';
  addVar.className = 'eff-layer-add';
  addVar.id = 'btn-var-add';
  addVar.textContent = '＋ ' + t('eff.layer.addVar');
  addVar.addEventListener('click', () => {
    pushUndo();
    vars.push({ name: '', expose: false });
    changed();
    refreshEffectPanel();
  });
  varsBox.appendChild(addVar);
  varsBody.appendChild(varsBox);
}

// —— 层列表（阶段 3 多层）：每层一行（启用 / 选中 / 上移 / 下移 / 删除）+ 添加按钮 ——
function renderLayerList(box, fx) {
  const body = effSection(box, 'layers', 'eff.layer.section', { open: true });
  const list = document.createElement('div');
  list.className = 'eff-layer-list';
  list.id = 'eff-layer-list';

  const layers = fx.layers || [];
  layers.forEach((layer, i) => {
    const row = document.createElement('div');
    row.className = 'eff-layer' + (i === layerSel ? ' active' : '');
    row.dataset.index = String(i);

    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.className = 'eff-layer-enable';
    chk.checked = layer.enabled !== false;
    chk.title = t('eff.layer.enable');
    chk.addEventListener('change', () => { pushUndo(); toggleLayer(fx, i, chk.checked); changed(); });

    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'eff-layer-name';
    name.textContent = layer.name || ('层 ' + (i + 1));
    name.addEventListener('click', () => { layerSel = i; state.selectedLayerIndex = i; refreshEffectPanel(); });

    const up = document.createElement('button');
    up.type = 'button';
    up.className = 'eff-layer-btn';
    up.textContent = '↑';
    up.title = t('eff.layer.up');
    up.disabled = i === 0;
    up.addEventListener('click', () => {
      pushUndo();
      if (moveLayer(fx, i, i - 1).ok) { layerSel = i - 1; refreshEffectPanel(); changed(); }
    });

    const down = document.createElement('button');
    down.type = 'button';
    down.className = 'eff-layer-btn';
    down.textContent = '↓';
    down.title = t('eff.layer.down');
    down.disabled = i === layers.length - 1;
    down.addEventListener('click', () => {
      pushUndo();
      if (moveLayer(fx, i, i + 1).ok) { layerSel = i + 1; refreshEffectPanel(); changed(); }
    });

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'eff-layer-btn';
    del.textContent = '×';
    del.title = t('eff.layer.delete');
    del.disabled = layers.length <= 1;
    del.addEventListener('click', () => {
      pushUndo();
      if (removeLayer(fx, i).ok) {
        if (layerSel >= fx.layers.length) layerSel = fx.layers.length - 1;
        refreshEffectPanel();
        changed();
      }
    });

    row.appendChild(chk);
    row.appendChild(name);
    row.appendChild(up);
    row.appendChild(down);
    row.appendChild(del);
    list.appendChild(row);
  });

  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'eff-layer-add';
  add.id = 'btn-layer-add';
  add.textContent = '＋ ' + t('eff.layer.add');
  add.addEventListener('click', () => {
    pushUndo();
    const r = addEmitterLayer(fx);
    if (r.ok) { layerSel = r.index; refreshEffectPanel(); changed(); }
  });
  list.appendChild(add);

  const addScript = document.createElement('button');
  addScript.type = 'button';
  addScript.className = 'eff-layer-add';
  addScript.id = 'btn-script-add';
  addScript.textContent = '＋ ' + t('eff.layer.addScript');
  addScript.addEventListener('click', () => {
    pushUndo();
    const r = addScriptLayer(fx);
    if (r.ok) { layerSel = r.index; refreshEffectPanel(); changed(); }
  });
  list.appendChild(addScript);

  body.appendChild(list);
}

// —— 排布缩略图选择器：10 种排布各画一小图，点即切换 ——
// 切换保留同名参数（半径/数量不丢），见 effect-layers.changePlacement。
function renderPlacementPicker(box, layer) {
  const body = effSection(box, 'placement', 'eff.placement.section');
  const bar = document.createElement('div');
  bar.className = 'eff-placement-bar';
  bar.id = 'eff-placement-bar';
  const cur = (layer.placement && layer.placement.type) || 'ring';
  for (const type of THUMB_TYPES) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'eff-placement' + (type === cur ? ' active' : '');
    item.dataset.placement = type;
    const cv = document.createElement('canvas');
    drawPlacementThumb(cv, type);
    item.appendChild(cv);
    const label = document.createElement('span');
    label.className = 'eff-placement-label';
    label.textContent = t('eff.placement.' + type);
    item.appendChild(label);
    item.addEventListener('click', () => {
      pushUndo();
      if (changePlacement(layer, type).ok) { changed(); refreshEffectPanel(); }
    });
    bar.appendChild(item);
  }
  body.appendChild(bar);
}

// —— 行为列表（列表式：同类型可重复，顺序 = 执行顺序）——
const bhvCollapsed = new Set();   // 记录「用户收起」的卡片下标；新加的卡默认收起

let bhvMenuEl = null;   // ＋添加行为 的类型菜单
let bhvPopEl = null;    // 行为卡片弹出的下拉层
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', () => {
    if (bhvMenuEl) { bhvMenuEl.hidden = true; bhvMenuEl = null; }
    if (bhvPopEl) { bhvPopEl.classList.remove('open'); bhvPopEl = null; }
  });
}

function appendBehaviorParams(body, layer, b, localT) {
  for (const def of behaviorParams(b.type)) {
    const target = 'bhv.' + b.type + '.' + def.key;
    const hasKf = effTrackExists(layer, target);
    const val = hasKf ? effTrackValueAt(layer, target, localT()) : (b.params ? b.params[def.key] : def.def);
    const write = (v) => {
      if (hasKf) effTrackWrite(layer, target, v, localT());
      else { b.params = b.params || {}; b.params[def.key] = v; }
    };
    // 曲线不单独在面板上选：行为参数的关键帧走时间轴轨道，面板 ◆ 建轨后编辑即打帧。
    body.appendChild(paramRow(def, val, write, {
      kf: true,
      kfOn: hasKf,
      kfToggle: () => {
        pushUndo();
        if (hasKf) effTrackRemove(layer, target);
        else {
          const base = b.params && b.params[def.key] !== undefined ? b.params[def.key] : def.def;
          effTrackSetKf(layer, target, quantizePreviewTime(localT()), Number.isFinite(Number(base)) ? Number(base) : base);
        }
        changed();
        refreshEffectPanel();
      },
    }));
  }
}

function renderBehaviorCard(layer, fx, b, i) {
  const localT = () => Math.max(0, (state.time || 0) - (Number(fx.start) || 0));
  const section = document.createElement('div');
  section.className = 'eff-bhv';
  section.dataset.behavior = b.type;
  section.dataset.index = String(i);

  const collapsed = bhvCollapsed.has(i);
  const expanded = !collapsed;
  const hd = document.createElement('div');
  hd.className = 'eff-bhv-head';
  const chk = document.createElement('input');
  chk.type = 'checkbox';
  chk.className = 'eff-bhv-chk';
  chk.checked = b.on !== false;
  chk.title = t('eff.layer.enable');
  const label = document.createElement('span');
  label.className = 'eff-bhv-label';
  label.textContent = t('bhv.' + b.type);
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'eff-bhv-del';
  del.textContent = '×';
  del.title = t('eff.layer.delete');
  const caret = document.createElement('button');
  caret.type = 'button';
  caret.className = 'eff-bhv-caret';
  caret.setAttribute('aria-expanded', String(expanded));
  caret.textContent = expanded ? '▾' : '▸';
  hd.appendChild(chk);
  hd.appendChild(label);
  hd.appendChild(del);
  hd.appendChild(caret);
  section.appendChild(hd);

  const body = document.createElement('div');
  body.className = 'eff-bhv-params';
  body.hidden = !(expanded && chk.checked);
  appendBehaviorParams(body, layer, b, localT());
  section.appendChild(body);

  // 开关：原地翻转可见性——不重建，滚动位置与输入焦点都不丢
  chk.addEventListener('change', () => {
    pushUndo();
    setBehaviorAt(layer, i, chk.checked);
    body.hidden = !(!bhvCollapsed.has(i) && chk.checked);
    changed();
  });
  caret.addEventListener('click', () => {
    if (bhvCollapsed.has(i)) bhvCollapsed.delete(i); else bhvCollapsed.add(i);
    const now = !bhvCollapsed.has(i);
    caret.textContent = now ? '▾' : '▸';
    caret.setAttribute('aria-expanded', String(now));
    body.hidden = !(now && chk.checked);
  });
  del.addEventListener('click', () => {
    pushUndo();
    const r = removeBehaviorAt(layer, i);
    if (r.ok) {
      bhvCollapsed.clear();   // 下标整体平移，收起记忆作废 → 全展开最不意外
      changed();
      refreshEffectPanel();
    }
  });
  return section;
}

function renderBehaviors(box, fx, layer) {
  const body = effSection(box, 'behaviors', 'eff.layer.behaviors');
  const behaviors = Array.isArray(layer.behaviors) ? layer.behaviors : (layer.behaviors = []);
  const host = document.createElement('div');
  host.className = 'eff-bhv-host';

  // 触发行：行为（N）▸ —— 行为卡列表是弹出的下拉层，不再常驻摊开在面板里
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'eff-bhv-trigger';
  trigger.id = 'btn-bhv-trigger';
  const trigLabel = document.createElement('span');
  trigLabel.className = 'eff-bhv-trigger-label';
  trigLabel.textContent = tf('eff.bhv.trigger', behaviors.length);
  const trigCaret = document.createElement('span');
  trigCaret.className = 'eff-bhv-trigger-caret';
  trigCaret.textContent = '▸';
  trigger.append(trigLabel, trigCaret);
  host.appendChild(trigger);

  const pop = document.createElement('div');
  pop.className = 'eff-bhv-pop';
  pop.id = 'eff-bhv-pop';
  const list = document.createElement('div');
  list.className = 'eff-bhv-list';
  list.id = 'eff-bhv-list';
  behaviors.forEach((b, i) => {
    list.appendChild(renderBehaviorCard(layer, fx, b, i));
  });

  // ＋ 添加行为：按钮 + 弹出菜单（点类型追加一条到尾部）
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'eff-bhv-add';
  add.id = 'btn-bhv-add';
  add.textContent = '＋ ' + t('eff.bhv.add');
  const menu = document.createElement('div');
  menu.className = 'eff-bhv-menu';
  menu.id = 'eff-bhv-menu';
  menu.hidden = true;
  for (const type of behaviorTypes()) {
    const mi = document.createElement('button');
    mi.type = 'button';
    mi.className = 'eff-bhv-menu-item';
    mi.dataset.type = type;
    mi.textContent = t('bhv.' + type);
    mi.addEventListener('click', () => {
      menu.hidden = true;
      bhvMenuEl = null;
      pushUndo();
      const r = addBehavior(layer, type);
      if (r.ok) {
        bhvCollapsed.add(layer.behaviors.length - 1);   // 新卡默认收起，列表不整片摊开
        changed();
        refreshEffectPanel();   // 结构变了才重建；滚动位置有快照还原，不跳顶
      }
    });
    menu.appendChild(mi);
  }
  add.addEventListener('pointerdown', (ev) => ev.stopPropagation());   // 别触发 document 的收起监听
  add.addEventListener('click', (ev) => {
    ev.stopPropagation();
    menu.hidden = !menu.hidden;
    bhvMenuEl = menu.hidden ? null : menu;
  });
  menu.addEventListener('pointerdown', (ev) => ev.stopPropagation());
  list.appendChild(add);
  list.appendChild(menu);
  pop.appendChild(list);
  host.appendChild(pop);
  body.appendChild(host);

  const setOpen = (open) => {
    pop.classList.toggle('open', open);
    trigCaret.textContent = open ? '▾' : '▸';
    trigger.setAttribute('aria-expanded', String(open));
    if (open) {
      // fixed 定位到触发行下方（分区体 overflow:hidden 会裁掉 absolute 的弹出层）
      const r = trigger.getBoundingClientRect();
      pop.style.left = r.left + 'px';
      pop.style.top = (r.bottom + 2) + 'px';
      pop.style.width = r.width + 'px';
    }
    bhvPopEl = open ? pop : null;
  };
  trigger.addEventListener('pointerdown', (ev) => ev.stopPropagation());
  trigger.addEventListener('click', (ev) => {
    ev.stopPropagation();
    setOpen(!pop.classList.contains('open'));
  });
  pop.addEventListener('pointerdown', (ev) => ev.stopPropagation());
}

// 面板滚动时关掉弹出层（fixed 定位跟不上滚动，挂着会错位）
if (typeof window !== 'undefined') {
  window.addEventListener('scroll', () => {
    if (bhvPopEl) { bhvPopEl.classList.remove('open'); bhvPopEl = null; }
  }, true);
}

// —— 关键帧轨道区：已建轨的目标 + 循环生成器（「呼吸」的替代工具） ——
function renderTrackSection(box, fx, layer) {
  const body = effSection(box, 'tracks', 'eff.kf.section', { open: false });
  const targets = layerTrackTargets(layer).filter(t => effTrackExists(layer, t.target));
  if (targets.length === 0) {
    hintRow(body, 'eff.kf.hint');
    return;
  }
  for (const target of targets) {
    const row = document.createElement('div');
    row.className = 'eff-track-row';
    row.dataset.track = target.target;
    const label = document.createElement('span');
    label.className = 'eff-track-label';
    label.textContent = t(target.labelKey) + (target.paramKey ? '.' + target.paramKey : '');
    row.appendChild(label);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'eff-layer-btn';
    del.textContent = '×';
    del.title = t('eff.kf.remove');
    del.addEventListener('click', () => {
      pushUndo();
      effTrackRemove(layer, target.target);
      changed();
      refreshEffectPanel();
    });
    row.appendChild(del);
    body.appendChild(row);
    // 循环生成（呼吸的替代工具）：周期 + 幅度 → 效果时长内铺正弦环
    const loop = document.createElement('div');
    loop.className = 'eff-loop-row';
    const mk = (phKey, defVal) => {
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.className = 'eff-loop-inp';
      inp.step = '0.1';
      inp.value = String(defVal);
      inp.placeholder = t(phKey);
      return inp;
    };
    const periodSec = Math.max(0.1, Math.round((fx.duration || 2000) / 100) / 10);   // 默认周期 = 效果时长 / 4
    const period = mk('eff.kf.loop.period', periodSec);
    const amp = mk('eff.kf.loop.amp', 0.3);
    const apply = document.createElement('button');
    apply.type = 'button';
    apply.className = 'eff-layer-add';
    apply.textContent = t('eff.kf.loop.apply');
    apply.addEventListener('click', () => {
      pushUndo();
      const base = effBaseValue(layer, target.target);
      const baseNum = Number.isFinite(Number(base)) ? Number(base) : 0;
      const ampNum = Number(amp.value) || 0;
      const kf = effLoopKeys(baseNum, ampNum, Math.max(50, (Number(period.value) || 1) * 1000), fx.duration || 2000);
      const tr = effTrackEnsure(layer, target.target);
      tr.kf = kf;
      changed();
      refreshEffectPanel();
    });
    loop.appendChild(period);
    loop.appendChild(amp);
    loop.appendChild(apply);
    body.appendChild(loop);
  }
}

// —— 场景上色点：点 + 影响半径 + 强度 + 混合方式；点在视口里可用移动工具拖 ——
function renderColorPoints(box, layer) {
  const body = effSection(box, 'colorpoints', 'eff.cp.section', { open: false });
  hintRow(body, 'eff.cp.hint');

  const list = document.createElement('div');
  list.className = 'eff-cp-list';
  list.id = 'eff-cp-list';
  const points = Array.isArray(layer.colorPoints) ? layer.colorPoints : (layer.colorPoints = []);
  points.forEach((cp, i) => {
    const row = document.createElement('div');
    row.className = 'eff-cp-row';
    row.dataset.cp = String(i);

    // 颜色：hex 文本 + 取色器（与参数行同一套控件）
    const cwrap = colorControl(cp.color, (v) => { cp.color = v; });
    cwrap.querySelector('.pp-color').classList.add('eff-cp-color');
    row.appendChild(/** @type {Node} */ (cwrap));

    const nums = document.createElement('div');
    nums.className = 'eff-cp-nums';
    const mk = (label, v, write) => {
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.className = 'eff-cp-num';
      inp.step = '0.05';
      inp.value = String(v);
      inp.title = label;
      inp.addEventListener('change', () => {
        pushUndo();
        const n = Number(inp.value);
        write(Number.isFinite(n) ? n : v);
        changed();
      });
      nums.appendChild(inp);
    };
    if (!Array.isArray(cp.pos)) cp.pos = [0, 0, 0];
    mk('X', cp.pos[0], (v) => { cp.pos[0] = v; });
    mk('Y', cp.pos[1], (v) => { cp.pos[1] = v; });
    mk('Z', cp.pos[2], (v) => { cp.pos[2] = v; });
    mk(t('eff.cp.radius'), cp.radius, (v) => { cp.radius = Math.max(0.001, v); });
    mk(t('eff.cp.strength'), cp.strength == null ? 1 : cp.strength, (v) => { cp.strength = Math.max(0, v); });
    const blend = document.createElement('select');
    blend.className = 'eff-cp-blend';
    for (const [bv, bl] of [['mix', 'eff.cp.blend.mix'], ['add', 'eff.cp.blend.add']]) {
      const op = document.createElement('option');
      op.value = bv;
      op.textContent = t(bl);
      if ((cp.blend || 'mix') === bv) op.selected = true;
      blend.appendChild(op);
    }
    blend.title = t('eff.cp.blend');
    blend.addEventListener('change', () => { pushUndo(); cp.blend = blend.value; changed(); });
    nums.appendChild(blend);
    row.appendChild(nums);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'eff-layer-btn';
    del.textContent = '×';
    del.title = t('eff.action.delete');
    del.addEventListener('click', () => {
      pushUndo();
      points.splice(i, 1);
      changed();
      refreshEffectPanel();
    });
    row.appendChild(del);
    list.appendChild(row);
  });
  if (points.length === 0) {
    hintRow(list, 'eff.cp.empty');
  }
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'eff-layer-add';
  add.id = 'btn-cp-add';
  add.textContent = t('eff.cp.add');
  add.addEventListener('click', () => {
    pushUndo();
    points.push({ pos: [0, 0, 0], color: '#ff8fd0', radius: 2, strength: 1, blend: 'mix' });
    changed();
    refreshEffectPanel();
  });
  list.appendChild(add);
  body.appendChild(list);
}

// —— 模板 ——
function renderTemplates(box) {
  const body = effSection(box, 'templates', 'eff.panel.templates', { open: true });
  const bar = document.createElement('div');
  bar.className = 'eff-tpl-bar';
  bar.id = 'eff-templates';
  for (const tpl of EFFECT_TEMPLATES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'eff-tpl';
    b.dataset.tpl = tpl.id;
    b.textContent = t(tpl.nameKey);
    b.title = t(tpl.descKey);
    b.addEventListener('click', () => {
      pushUndo();
      const r = insertEffectFromTemplate(state.effects, tpl.id);
      if (r.ok) { selectEffect(state, r.effect.id); refreshEffectPanel(); changed(); }
    });
    bar.appendChild(b);
  }
  const blank = document.createElement('button');
  blank.type = 'button';
  blank.className = 'eff-tpl';
  blank.dataset.tpl = 'blank';
  blank.textContent = t('eff.panel.blank');
  blank.addEventListener('click', () => {
    pushUndo();
    const r = insertBlankEffect(state.effects);
    if (r.ok) { selectEffect(state, r.effect.id); refreshEffectPanel(); changed(); }
  });
  bar.appendChild(blank);
  body.appendChild(bar);
}

/** 重绘整个面板（选中变化、语言切换都调它）；滚动位置接回，避免跳顶。 */
function scrollSnapshot() {
  const anchors = [];
  let el = host;
  while (el) {
    if (el.scrollTop > 0) anchors.push([el, el.scrollTop]);
    el = el.parentElement;
  }
  return anchors;
}
function scrollRestore(anchors) {
  for (const [el, top] of anchors) { try { el.scrollTop = top; } catch (_) { /* 忽略 */ } }
}

export function refreshEffectPanel() {
  if (!bound) return;
  if (!host) host = document.getElementById('pane-effects');
  if (!host) return;
  const saved = scrollSnapshot();
  const scroller = host.querySelector('.eff-panel');
  const savedTop = scroller ? scroller.scrollTop : 0;
  host.textContent = '';

  const wrap = document.createElement('div');
  wrap.className = 'eff-panel';
  renderTemplates(wrap);

  const fx = activeEffect(state);
  // 换效果时把选中层归零；选中层越界（层被删/导入不同工程）时夹回 0
  if (fx !== lastFx) { lastFx = fx; layerSel = 0; state.selectedLayerIndex = -1; }
  if (fx && layerSel >= (fx.layers || []).length) layerSel = 0;
  if (fx) {
    const head = effSection(wrap, 'effect', 'eff.panel.effect', { open: true });
    const nameRow = document.createElement('div');
    nameRow.className = 'eff-head-name';
    nameRow.textContent = fx.name;
    head.appendChild(nameRow);
    renderEffectTiming(head, fx);
    renderLayerList(wrap, fx);
    renderParams(wrap, fx, layerSel);

    // 导出效果包（导入移到了顶栏「导入」菜单，导出此效果走行/块右键菜单，作者指南已移除）
    const bar = document.createElement('div');
    bar.className = 'eff-export-bar';
    const pkBtn = document.createElement('button');
    pkBtn.type = 'button';
    pkBtn.id = 'btn-effect-pack-export';
    pkBtn.textContent = t('eff.pack.export');
    pkBtn.addEventListener('click', () => { if (typeof onExportPack === 'function') onExportPack(fx.id); });
    bar.appendChild(pkBtn);
    wrap.appendChild(bar);
  } else {
    hintRow(wrap, 'eff.panel.empty');
  }
  host.appendChild(wrap);
  if (savedTop > 0) wrap.scrollTop = savedTop;   // 新 .eff-panel 接回原滚动位置
  scrollRestore(saved);
}