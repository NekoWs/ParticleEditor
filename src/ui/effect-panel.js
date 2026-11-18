import { DEFAULT_RENDER_OPTIONS, RENDER_OPTION_LIMITS } from '../state/particle-render-options.js';
// 效果面板：当前效果的层/参数/轨道/上色点编辑。
// 约定：常用区 ≤ MAX_COMMON_PARAMS（有测试断言）；参数写 state.effects 后通知 main.js 刷预览；模型改动走撤销栈；效果列表唯一入口在时间轴左轨。

import { t } from '../i18n/i18n.js';
import { state, setDirty } from '../state/constants.js';
import { rgbaToHex, hexToRgba } from './ui.js';
import { openColorPicker } from './color-picker.js';
import { layerParamGroups, behaviorParams } from '../effects/effect-params.js';
import {
  insertBlankEffect, selectEffect, activeEffect,
} from '../effects/effect-actions.js';
import { changePlacement } from '../effects/effect-layers.js';
import { validateScriptSource } from '../effects/script-layer.js';
import { createScriptEditor } from './script-editor.js';
import { THUMB_TYPES, drawPlacementThumb } from '../effects/placement-thumbs.js';
import { behaviorTypes, addBehavior, removeBehaviorAt, setBehaviorAt } from '../effects/effect-behaviors.js';
import {
  layerTrackTargets, effTrackExists, effTrackEnsure, effTrackRemove, effTrackValueAt,
  effTrackWrite, effTrackSetKf, effLoopKeys, effBaseValue,
} from '../effects/effect-kf.js';
import { quantizePreviewTime } from '../script/emitter-preview.js';
import { consoleKey, consoleLines, consoleRev, consolePush, consoleClear, consoleHasError } from '../effects/script-console.js';
import { refreshPropPanel } from './prop-panel.js';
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

/** 新建一条空白效果并选中（新建菜单入口；模板已从效果面板移除） */
export function createBlankEffect() {
  pushUndo();
  const r = insertBlankEffect(state.effects);
  if (!r.ok) return null;
  selectEffect(state, r.effect.id);
  state.selectedLayerIndex = -1;
  refreshEffectPanel();
  // 新建后时间轴行已选中，属性面板也要立刻显示该效果的属性（否则要再点一次）
  refreshPropPanel();
  changed();
  import('./timeline-tree.js').then(m => m.refreshTimelineTree(true)).catch(() => {});
  import('./timeline-layers.js').then(m => m.drawTimelineLayers()).catch(() => {});
  return r.effect;
}

// —— 分区（与属性面板同一套折叠分区观感；状态存 localStorage，面板每帧可能重建） ——
const EFF_SEC_KEY = 'pdraw-eff-sections';
const EFF_SEC_DEFAULT_OPEN = new Set(['layers', 'common']);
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

// 参数行：有轨道时显示播放头时刻的值、编辑即打帧；◆ 建轨/删轨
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

// —— 层字段：贴图 / 混合（位置/旋转已统一到属性面板） ——
function renderLayerFields(box, layer) {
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
  box.appendChild(mkSel('eff.panel.blend', [
    { value: 'normal', label: t('eff.blend.normal') },
    { value: 'additive', label: t('eff.blend.additive') },
  ], layer.blend || 'normal', (v) => { layer.blend = v; }));

  const look = { ...DEFAULT_RENDER_OPTIONS, ...layer.renderOptions };
  const set = (key, value) => { layer.renderOptions = { ...DEFAULT_RENDER_OPTIONS, ...layer.renderOptions, [key]: value }; };
  box.appendChild(mkSel('eff.panel.alignVelocity', [
    { value: 'off', label: t('eff.panel.alignVelocity.off') },
    { value: 'on', label: t('eff.panel.alignVelocity.on') },
  ], look.alignVelocity ? 'on' : 'off', (value) => set('alignVelocity', value === 'on')));
  const sides = Array.from({ length: 10 }, (_, i) => ({ value: String(i + 3), label: String(i + 3) }));
  box.appendChild(mkSel('eff.panel.trailSides', [{ value: '0', label: t('eff.panel.trailSides.flat') }, ...sides],
    String(look.trailSides), (value) => set('trailSides', Number(value))));
  for (const [key, { min, max, step }] of Object.entries(RENDER_OPTION_LIMITS)) {
    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'eff-num';
    input.required = true;
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(look[key]);
    input.addEventListener('change', () => {
      if (!input.reportValidity()) {
        input.value = String(layer.renderOptions?.[key] ?? DEFAULT_RENDER_OPTIONS[key]);
        return;
      }
      pushUndo();
      set(key, input.valueAsNumber);
      changed();
    });
    box.appendChild(effRow(t('eff.renderOption.' + key), input, null));
  }
}

// —— 效果块字段：起始/时长（位置/旋转已统一到属性面板） ——
function renderEffectTiming(box, fx) {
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
}

function renderParams(box, fx, layerIndex) {
  const layer = (fx.layers || [])[layerIndex];
  if (!layer) {
    hintRow(box, 'eff.panel.noEmitterLayer');
    return;
  }
  if (layer.kind !== 'emitter') {
    renderLayerFields(box, layer);   // 脚本层同样可选混合模式（导出走同一容器 bit7）
    renderScriptEditor(box, fx, layer, layerIndex);
    return;
  }
  const localT = () => Math.max(0, (state.time || 0) - (Number(fx.start) || 0));
  renderLayerFields(box, layer);
  renderPlacementPicker(box, layer);
  const { common, advanced } = layerParamGroups(layer);
  const cur = (def) => (def.group === 'placement' ? layer.placement.params[def.key] : layer.emit[def.key]);

  // 带关键帧的行：有轨道时显示轨道在播放头时刻的值、编辑即打帧；◆ 建轨/删轨。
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

// —— 脚本层编辑器：CodeMirror 源码 + 语法校验 + 变量行（◆ 建轨，与发射器参数同规则） ——

// 编辑框高度：固定高度 + 下沿拖拽调整（内容超出在框内滚动，面板不会被源码撑长）。
// 高度存 localStorage（全局一个值，所有脚本层共用），会话内即时生效。
const SCRIPT_ED_H_KEY = 'pdraw-script-editor-h';
const SCRIPT_ED_H_MIN = 120;
const SCRIPT_ED_H_MAX = 900;
function scriptEditorHeight() {
  try {
    const v = parseFloat(localStorage.getItem(SCRIPT_ED_H_KEY));
    if (Number.isFinite(v)) return Math.min(SCRIPT_ED_H_MAX, Math.max(SCRIPT_ED_H_MIN, Math.round(v)));
  } catch (_) { /* 存不了就用默认高度 */ }
  return 220;
}
function saveScriptEditorHeight(px) {
  const h = Math.min(SCRIPT_ED_H_MAX, Math.max(SCRIPT_ED_H_MIN, Math.round(px)));
  try { localStorage.setItem(SCRIPT_ED_H_KEY, String(h)); } catch (_) { /* 忽略 */ }
  return h;
}

// 控制台展开状态（全局一个值，与分区折叠同一个存法）
const CONSOLE_OPEN_KEY = 'pdraw-eff-console-open';
function consoleOpenDefault() {
  try { return localStorage.getItem(CONSOLE_OPEN_KEY) === '1'; } catch (_) { return false; }
}
function saveConsoleOpen(open) {
  try { localStorage.setItem(CONSOLE_OPEN_KEY, open ? '1' : '0'); } catch (_) { /* 忽略 */ }
}

function renderScriptEditor(box, fx, layer, layerIndex) {
  const srcBody = effSection(box, 'script', 'eff.layer.source', { open: true });
  // 补全/诊断闭包按需读 fx.source / fx.vars：给一个随层同步的包装对象
  const editorFx = { source: layer.source || '', vars: {} };
  for (const v of (layer.vars || [])) if (v && v.name) editorFx.vars[v.name] = { base: Number(v.base) || 0, kf: [] };
  const err = document.createElement('div');
  err.className = 'eff-script-err';
  err.id = 'eff-script-err';
  const setErr = (check) => {
    err.textContent = check.ok ? '' : t('eff.layer.sourceError') + ' ' + (check.error || '');
  };
  const host = document.createElement('div');
  host.className = 'eff-script-editor';
  host.style.height = scriptEditorHeight() + 'px';
  srcBody.appendChild(host);
  const view = createScriptEditor(host, {
    fx: editorFx,
    rows: 8,
    height: scriptEditorHeight(),   // 固定高度（下沿可拖），内容超出在框内滚动
    onChange: (text) => {
      view._contTok = beginContinuous(view._contTok);
      layer.source = text;
      editorFx.source = text;
      setErr(validateScriptSource(text));
      changed();   // 预览实时刷新：脚本有错时预览会如实报错误条目
    },
  });
  // 拖下沿改高度：CodeMirror 要重测，高度顺便记住；宿主被换掉时自动停观察
  try {
    const ro = new ResizeObserver(() => {
      if (!host.isConnected) { ro.disconnect(); return; }
      try { view.requestMeasure(); } catch (_) { /* 已销毁 */ }
      const h = host.getBoundingClientRect().height;
      if (h >= SCRIPT_ED_H_MIN) saveScriptEditorHeight(h);
    });
    ro.observe(host);
  } catch (_) { /* 老浏览器没有 ResizeObserver：只是不记忆高度 */ }
  view.contentDOM.addEventListener('blur', () => endContinuous(view._contTok));
  setErr(validateScriptSource(layer.source || ''));
  srcBody.appendChild(err);

  // 控制台：代码块底部可展开收起；print(...) 输出与脚本错误都在这里
  const conKey = consoleKey(fx.id, layerIndex);
  const con = document.createElement('div');
  con.className = 'eff-script-console' + (consoleOpenDefault() ? ' open' : '');
  con.dataset.consoleKey = conKey;
  const conHead = document.createElement('button');
  conHead.type = 'button';
  conHead.className = 'eff-console-head';
  const caret = document.createElement('span');
  caret.className = 'eff-console-caret';
  const conTitle = document.createElement('span');
  conTitle.className = 'eff-console-title';
  conTitle.textContent = t('eff.layer.console');
  const badge = document.createElement('span');
  badge.className = 'eff-console-badge';
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'eff-console-clear';
  clearBtn.textContent = t('eff.layer.consoleClear');
  clearBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    consoleClear(conKey);
    con._rev = -1;          // 强制重画
    syncScriptConsole();
  });
  conHead.append(caret, conTitle, badge, clearBtn);
  const conBody = document.createElement('div');
  conBody.className = 'eff-console-body';
  con.append(conHead, conBody);
  conHead.addEventListener('click', () => {
    const open = !con.classList.contains('open');
    con.classList.toggle('open', open);
    saveConsoleOpen(open);
    if (open) conBody.scrollTop = conBody.scrollHeight;
    con._rev = -1;          // 展开后立刻把最新的行画出来
    syncScriptConsole();
  });
  srcBody.appendChild(con);

  const varsBody = effSection(box, 'vars', 'eff.layer.vars', { open: true });
  const varsBox = document.createElement('div');
  varsBox.className = 'eff-var-list';
  varsBox.id = 'eff-var-list';
  const vars = Array.isArray(layer.vars) ? layer.vars : (layer.vars = []);
  const localT = () => Math.max(0, (state.time || 0) - (Number(fx.start) || 0));
  vars.forEach((v, i) => {
    const row = document.createElement('div');
    row.className = 'eff-var-row';
    const name = document.createElement('input');
    name.type = 'text';
    name.className = 'eff-var-name';
    name.placeholder = t('eff.layer.varName');
    name.value = v.name || '';
    name.addEventListener('change', () => {
      const before = v.name || '';
      const after = name.value.trim();
      if (before === after) return;
      pushUndo();
      v.name = after;
      // 改名把旧轨道搬到新名字下面（有冲突时保留旧轨道不动）
      if (before && after && layer.tracks && layer.tracks['vars.' + before] && !layer.tracks['vars.' + after]) {
        layer.tracks['vars.' + after] = layer.tracks['vars.' + before];
        delete layer.tracks['vars.' + before];
      }
      changed();
      refreshEffectPanel();
    });
    const target = 'vars.' + v.name;
    const hasKf = !!v.name && effTrackExists(layer, target);
    // 初始值（进容器的 vars.base；有轨道时显示播放头时刻的值、编辑即打帧）
    const base = document.createElement('input');
    base.type = 'number';
    base.className = 'eff-var-base';
    base.step = '0.1';
    base.title = t('eff.layer.varBase');
    base.value = String(hasKf ? effTrackValueAt(layer, target, localT()) : (Number(v.base) || 0));
    base.addEventListener('input', () => {
      base._contTok = beginContinuous(base._contTok);
      const val = Number(base.value);
      if (!Number.isFinite(val)) return;
      if (effTrackExists(layer, target)) effTrackWrite(layer, target, val, localT());
      else v.base = val;
      changed();
    });
    base.addEventListener('change', () => endContinuous(base._contTok));
    // 变量「暴露」改为与参数一致的 ◆ 关键帧按钮：建轨/删轨，帧在时间轴菱形上编辑
    const kf = kfButton(hasKf, () => {
      pushUndo();
      if (effTrackExists(layer, target)) effTrackRemove(layer, target);
      else effTrackSetKf(layer, target, quantizePreviewTime(localT()), Number.isFinite(Number(v.base)) ? Number(v.base) : 0);
      // 轨道行在时间轴左轨的效果行下面：确保展开
      import('./timeline-tree.js').then(m => { if (m.ensureExpanded) m.ensureExpanded('eff:' + fx.id); }).catch(() => {});
      changed();
      refreshEffectPanel();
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
    row.appendChild(kf);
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
    vars.push({ name: '', base: 0 });
    changed();
    refreshEffectPanel();
  });
  varsBox.appendChild(addVar);
  varsBody.appendChild(varsBox);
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
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', () => {
    if (bhvMenuEl) { bhvMenuEl.hidden = true; bhvMenuEl = null; }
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
  const list = document.createElement('div');
  list.className = 'eff-bhv-list';
  list.id = 'eff-bhv-list';
  const behaviors = Array.isArray(layer.behaviors) ? layer.behaviors : (layer.behaviors = []);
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
        refreshEffectPanel();   // 结构变了才重建；滚动位置有记录会还原，不跳顶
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
  body.appendChild(list);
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
    label.textContent = (target.raw ? target.labelKey : t(target.labelKey)) + (target.paramKey ? '.' + target.paramKey : '');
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

// 模板已从面板移除：新建效果走视口/时间轴左轨右键的「新建」菜单（add-menu.js → createBlankEffect）。

/** 控制台重画：只在有新输出（rev 变了）时动 DOM——播放期每帧调用也不怕。 */
export function syncScriptConsole() {
  const nodes = document.querySelectorAll('.eff-script-console');
  for (const node of nodes) {
    const key = node.dataset.consoleKey;
    const rev = consoleRev(key);
    if (node._rev === rev) continue;
    node._rev = rev;
    const lines = consoleLines(key);
    const head = node.querySelector('.eff-console-head');
    const badge = node.querySelector('.eff-console-badge');
    const body = node.querySelector('.eff-console-body');
    if (badge) badge.textContent = lines.length ? String(lines.length) : '';
    if (head) head.classList.toggle('has-error', consoleHasError(key));
    if (!body) continue;
    body.textContent = '';
    if (lines.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'eff-console-empty';
      empty.textContent = t('eff.layer.consoleEmpty');
      body.appendChild(empty);
    } else {
      for (const l of lines) {
        const row = document.createElement('div');
        row.className = 'eff-console-line' + (l.kind === 'error' ? ' err' : '');
        row.textContent = l.text + (l.count > 1 ? ' (x' + l.count + ')' : '');
        body.appendChild(row);
      }
    }
    // 展开状态下有新输出就跟到最新一行（收起时不动 DOM 尺寸）
    if (node.classList.contains('open')) body.scrollTop = body.scrollHeight;
  }
}

/** 记下宿主链上的滚动位置（重绘后接回，避免跳顶） */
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

  const fx = activeEffect(state);
  if (fx !== lastFx) { lastFx = fx; layerSel = 0; }
  if (fx) {
    // 层的选择现在在时间轴左轨：面板只负责编辑当前选中层的参数
    const li = Number.isInteger(state.selectedLayerIndex) && state.selectedLayerIndex >= 0 ? state.selectedLayerIndex : 0;
    layerSel = Math.max(0, Math.min(li, (fx.layers || []).length - 1));
    const head = effSection(wrap, 'effect', 'eff.panel.effect', { open: true });
    const nameRow = document.createElement('div');
    nameRow.className = 'eff-head-name';
    nameRow.textContent = fx.name;
    head.appendChild(nameRow);
    renderEffectTiming(head, fx);
    renderParams(wrap, fx, layerSel);

    // 导出效果包（导入入口在顶栏「导入」菜单）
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
  syncScriptConsole();   // 重绘后立刻把已有输出画上（控制台不空着）
}