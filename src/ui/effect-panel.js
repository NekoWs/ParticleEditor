// 效果面板：列表 + 模板一键插入 + 参数滑块。
//
// 设计约束（都来自设计文档，别在这里破）：
// - 参数分「常用 / 高级」两层，常用区同屏不超过 12 个（`effect-params.js` 的 MAX_COMMON_PARAMS，
//   测试里有断言）。面板只按模式表渲染，不自己拼键名、不自己定范围。
// - 参数改动直接写回 `state.effects`，然后通知外部（main.js）刷新预览——**预览是唯一的反馈**，
//   所以每次改动都要让它立刻重算，而不是等下一次重绘。
// - 模板是「插入一个普通效果」：插入后它和手搭的效果完全一样（可以改、可以删、可以导出）。

import { t } from '../core/i18n.js';
import { state, setDirty } from '../core/constants.js';
import { modalAlert } from './ui.js';
import { EFFECT_TEMPLATES } from '../core/effects/effect-templates.js';
import { layerParamGroups, behaviorParams } from '../core/effects/effect-params.js';
import {
  insertEffectFromTemplate, insertBlankEffect, removeEffect, selectEffect, activeEffect,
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

let host = null;
let onChange = null;      // main.js 注入：刷新预览
let onExport = null;      // main.js 注入：导出这条效果
let onExportPack = null;  // main.js 注入：导出效果包
let onImportPack = null;  // main.js 注入：导入效果包
let bound = false;
let layerSel = 0;         // 当前在编辑哪一层（按索引）
let lastFx = null;        // 上次渲染的效果：换效果时把选中层归零

export function initEffectPanel(opts = {}) {
  host = document.getElementById('pane-effects');
  if (!host) return;
  if (opts.onChange) onChange = opts.onChange;
  if (opts.onExport) onExport = opts.onExport;
  bound = true;
  refreshEffectPanel();
}

/** 设置改动回调（main.js 用来刷新视口预览与标题） */
export function setEffectPanelChangeHandler(fn) { onChange = fn; }

/** 设置导出回调（main.js 接 io 的 exportEffectFile） */
export function setEffectPanelExportHandler(fn) { onExport = fn; }

/** 设置效果包回调（main.js 接 io 的 exportEffectPackFile / importEffectPackFile） */
export function setEffectPanelPackHandlers({ exportPack, importPack } = {}) {
  if (exportPack) onExportPack = exportPack;
  if (importPack) onImportPack = importPack;
}

function changed() {
  setDirty(true);
  if (typeof onChange === 'function') onChange();
}

// —— 参数控件 ——

function paramRow(def, value, write, opts = {}) {
  const row = document.createElement('label');
  row.className = 'eff-row';
  row.dataset.param = def.key;
  if (opts.kf) {
    row.classList.add('kf');
    const kfBtn = document.createElement('button');
    kfBtn.type = 'button';
    kfBtn.className = 'eff-kf-btn' + (opts.kfOn ? ' on' : '');
    kfBtn.textContent = '◆';
    kfBtn.title = t('eff.kf.hint');
    kfBtn.addEventListener('click', () => {
      if (typeof opts.kfToggle === 'function') opts.kfToggle(kfBtn);
    });
    row.appendChild(kfBtn);
  }

  const name = document.createElement('span');
  name.className = 'eff-label';
  name.textContent = t(def.labelKey);
  row.appendChild(name);

  if (def.type === 'color') {
    const inp = document.createElement('input');
    inp.type = 'color';
    inp.value = typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#ffffff';
    inp.addEventListener('input', () => { write(inp.value); changed(); });
    row.appendChild(inp);
    return row;
  }

  if (def.type === 'enum') {
    const sel = document.createElement('select');
    for (const o of def.options || []) {
      const op = document.createElement('option');
      op.value = o.value;
      op.textContent = t(o.labelKey);
      if (o.value === value) op.selected = true;
      sel.appendChild(op);
    }
    sel.addEventListener('change', () => { write(sel.value); changed(); });
    row.appendChild(sel);
    return row;
  }

  if (def.type === 'text') {
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.value = value == null ? '' : String(value);
    inp.addEventListener('change', () => { write(inp.value); changed(); });
    row.appendChild(inp);
    return row;
  }

  // 数值：滑块 + 数字框（滑块给手感，数字框给精确值）
  const range = document.createElement('input');
  range.type = 'range';
  const num = document.createElement('input');
  num.type = 'number';
  num.min = String(def.min);
  num.max = String(def.max);
  num.step = String(def.step || 1);
  num.value = String(value);
  num.className = 'eff-num';

  // 对数（三次方）映射：def.log 的参数（粒子数量这类跨几个数量级的整数）用滑块位置
  // t∈[0,1] 映射到值 = min + (max−min)·t³——低段细腻、高段加速。用户实测：
  // 线性 0..50000 的量程「随便一拖就是成百上千」，小数值根本没法用。
  const LOG = def.log === true;
  const clampV = (raw) => {
    let v = Number(raw);
    if (!Number.isFinite(v)) v = def.def;
    if (def.int) v = Math.round(v);
    return Math.min(def.max, Math.max(def.min, v));
  };
  if (LOG) {
    range.min = '0'; range.max = '1000'; range.step = '1';
    const v0 = clampV(value);
    range.value = String(Math.round(Math.cbrt((v0 - def.min) / (def.max - def.min)) * 1000));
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
  range.addEventListener('input', syncRange);
  num.addEventListener('change', syncNum);
  row.appendChild(range);
  row.appendChild(num);
  return row;
}

// 参数写回哪一段：排布参数进 layer.placement.params，其余（发射 + 观感）进 layer.emit
function writerFor(layer, def) {
  if (def.group === 'placement') return (v) => { layer.placement.params[def.key] = v; };
  return (v) => { layer.emit[def.key] = v; };
}

// 层级的两个「不是参数」的字段：贴图与混合模式。
// 它们不进参数模式表（是层的字段而不是数值参数），但用户必须能从面板改到——
// 否则「内置程序贴图」「加法混合」这两块能力在 UI 上就是不可达的。
function renderLayerFields(box, layer) {
  const texNames = Object.keys(state.textures || {});
  const mkRow = (labelKey, options, current, write) => {
    const row = document.createElement('label');
    row.className = 'eff-row';
    row.dataset.field = labelKey;
    const name = document.createElement('span');
    name.className = 'eff-label';
    name.textContent = t(labelKey);
    row.appendChild(name);
    const sel = document.createElement('select');
    for (const o of options) {
      const op = document.createElement('option');
      op.value = o.value;
      op.textContent = o.label;
      if (o.value === current) op.selected = true;
      sel.appendChild(op);
    }
    sel.addEventListener('change', () => { write(sel.value); changed(); });
    row.appendChild(sel);
    return row;
  };

  const texOptions = [{ value: '', label: t('eff.panel.none') }]
    .concat(texNames.map(n => ({ value: n, label: n })));
  box.appendChild(mkRow('eff.panel.texture', texOptions, layer.uv ? layer.uv.texture : '', (v) => {
    layer.uv = { ...(layer.uv || { mode: 'static', cols: 1, rows: 1, fps: 12 }), texture: v };
  }));

  box.appendChild(mkRow('eff.panel.blend', [
    { value: 'normal', label: t('eff.blend.normal') },
    { value: 'additive', label: t('eff.blend.additive') },
  ], layer.blend || 'normal', (v) => { layer.blend = v; }));
}

// 效果块在时间轴上的两个字段（起始/时长）+ 中心位置。它们是效果级字段而不是层参数，
// 但「拖时间轴块」的手感就靠它们；预览与播放端都用同一套门控（见 effect-preview）。
function renderEffectTiming(box, fx) {
  const mk = (labelKey, key, min, max, step) => {
    const row = document.createElement('label');
    row.className = 'eff-row';
    row.dataset.field = key;
    const name = document.createElement('span');
    name.className = 'eff-label';
    name.textContent = t(labelKey);
    row.appendChild(name);
    const num = document.createElement('input');
    num.type = 'number';
    num.className = 'eff-num';
    num.min = String(min); num.max = String(max); num.step = String(step);
    num.value = String(fx[key]);
    num.addEventListener('change', () => {
      let v = Number(num.value);
      if (!Number.isFinite(v)) v = fx[key];
      fx[key] = Math.min(max, Math.max(min, Math.round(v)));
      num.value = String(fx[key]);
      changed();
    });
    row.appendChild(num);
    return row;
  };
  box.appendChild(mk('eff.panel.start', 'start', 0, 600000, 50));
  box.appendChild(mk('eff.panel.duration', 'duration', 200, 600000, 100));

  // 中心位置（移动工具/面板改这里；导出映射成函数对象 center，预览同款偏移）
  const head = document.createElement('div');
  head.className = 'eff-sub';
  head.textContent = t('eff.panel.center');
  box.appendChild(head);
  if (!Array.isArray(fx.center)) fx.center = [0, 0, 0];
  for (const [i, key] of ['x', 'y', 'z'].entries()) {
    const row = document.createElement('label');
    row.className = 'eff-row';
    row.dataset.field = 'center-' + key;
    const name = document.createElement('span');
    name.className = 'eff-label';
    name.textContent = key.toUpperCase();
    row.appendChild(name);
    const num = document.createElement('input');
    num.type = 'number';
    num.className = 'eff-num';
    num.step = '0.05';
    num.value = String(fx.center[i]);
    num.addEventListener('change', () => {
      const v = Number(num.value);
      fx.center[i] = Number.isFinite(v) ? v : 0;
      changed();
    });
    row.appendChild(num);
    box.appendChild(row);
  }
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

function renderParams(box, fx, layerIndex) {
  const layer = (fx.layers || [])[layerIndex];
  if (!layer) {
    const p = document.createElement('div');
    p.className = 'eff-hint';
    p.textContent = t('eff.panel.noEmitterLayer');
    box.appendChild(p);
    return;
  }
  if (layer.kind !== 'emitter') {
    renderScriptEditor(box, layer);
    return;
  }
  const localT = () => Math.max(0, (state.time || 0) - (Number(fx.start) || 0));
  renderLayerFields(box, layer);
  renderPlacementPicker(box, layer);
  const { common, advanced } = layerParamGroups(layer);
  const cur = (def) => (def.group === 'placement' ? layer.placement.params[def.key] : layer.emit[def.key]);

  // 关键帧意识的行：有轨道时显示轨道在播放头时刻的值、编辑即打帧；◆ 建轨/删轨。
  const kfRow = (def, target) => {
    const hasKf = effTrackExists(layer, target);
    let val;
    if (def.type === 'color') val = hasKf ? hexOf(effTrackValueAt(layer, target, localT())) : cur(def);
    else if (def.type === 'number') {
      val = hasKf ? effTrackValueAt(layer, target, localT()) : cur(def);
    } else val = cur(def);
    const write = (v) => {
      if (hasKf) {
        effTrackWrite(layer, target, def.type === 'color' ? rgbOf(v) : v, localT());
      } else {
        writerFor(layer, def)(def.type === 'color' ? v : v);
      }
    };
    return paramRow(def, val, write, {
      kf: true,
      kfOn: hasKf,
      kfToggle: () => {
        if (hasKf) effTrackRemove(layer, target);
        else {
          const base = def.type === 'color' ? rgbOf(cur(def)) : (Number.isFinite(Number(cur(def))) ? Number(cur(def)) : cur(def));
          effTrackSetKf(layer, target, quantizePreviewTime(localT()), base);
        }
        changed();
        refreshEffectPanel();
      },
    });
  };

  const head = document.createElement('div');
  head.className = 'eff-sub';
  head.textContent = t('eff.panel.common');
  box.appendChild(head);
  for (const def of common) {
    if (def.key === 'life') { renderLifeRow(box, fx, layer); continue; }
    // 排布参数在 setup 里只算一次，编译链不支持它们的曲线 → 不提供 ◆ 建轨（别给用户假入口）
    if (def.group === 'placement') { box.appendChild(paramRow(def, cur(def), writerFor(layer, def))); continue; }
    box.appendChild(kfRow(def, 'emit.' + def.key));
  }

  if (advanced.length > 0) {
    const det = document.createElement('details');
    det.className = 'eff-adv';
    const sum = document.createElement('summary');
    sum.textContent = t('eff.panel.advanced') + '（' + advanced.length + '）';
    det.appendChild(sum);
    for (const def of advanced) {
      if (def.key === 'life') { renderLifeRow(det, fx, layer); continue; }
      if (def.group === 'placement') { det.appendChild(paramRow(def, cur(def), writerFor(layer, def))); continue; }
      det.appendChild(kfRow(def, 'emit.' + def.key));
    }
    box.appendChild(det);
  }
  renderBehaviors(box, fx, layer);
  renderTrackSection(box, fx, layer);
  renderColorPoints(box, layer);
}

// 寿命：秒（三位小数），上限 = 效果时长；-1 = 无限。
function renderLifeRow(box, fx, layer) {
  const row = document.createElement('label');
  row.className = 'eff-row';
  row.dataset.param = 'life';
  const name = document.createElement('span');
  name.className = 'eff-label';
  name.textContent = t('eff.param.life');
  row.appendChild(name);
  const lifeMs = Number.isFinite(Number(layer.emit.life)) ? Number(layer.emit.life) : -1;
  const durSec = Math.max(0.001, (Number(fx.duration) || 2000) / 1000);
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
  range.addEventListener('input', () => sync(range.value));
  num.addEventListener('change', () => sync(num.value));
  row.appendChild(range);
  row.appendChild(num);
  box.appendChild(row);
}

// —— 脚本层编辑器（阶段 4 接回）：源码 textarea + 语法校验 + 变量暴露 ——
// 校验只报语法错，**不改语义**（编辑器不重写用户的脚本）。
function renderScriptEditor(box, layer) {
  const head = document.createElement('div');
  head.className = 'eff-sub';
  head.textContent = t('eff.layer.source');
  box.appendChild(head);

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
    layer.source = ta.value;
    setErr(validateScriptSource(ta.value));
    changed();   // 预览实时刷新：脚本有错时预览会如实报错误条目
  });
  box.appendChild(ta);
  box.appendChild(err);

  // 变量（暴露给播放端；base 值编辑是阶段 5 API 的事）
  const vhead = document.createElement('div');
  vhead.className = 'eff-sub';
  vhead.textContent = t('eff.layer.vars');
  box.appendChild(vhead);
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
      v.name = name.value.trim();
      changed();
      refreshEffectPanel();
    });
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.className = 'eff-var-expose';
    chk.checked = v.expose === true;
    chk.title = t('eff.layer.varExpose');
    chk.addEventListener('change', () => { v.expose = chk.checked; changed(); });
    // 初始值（进容器的 vars.base；播放端 setParam 可运行时覆盖它）
    const base = document.createElement('input');
    base.type = 'number';
    base.className = 'eff-var-base';
    base.step = '0.1';
    base.title = t('eff.layer.varBase');
    base.value = String(Number(v.base) || 0);
    base.addEventListener('change', () => {
      v.base = Number(base.value) || 0;
      base.value = String(v.base);
      changed();
    });
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'eff-layer-btn';
    del.textContent = '×';
    del.addEventListener('click', () => {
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
    vars.push({ name: '', expose: false });
    changed();
    refreshEffectPanel();
  });
  varsBox.appendChild(addVar);
  box.appendChild(varsBox);
}

// —— 层列表（阶段 3 多层）：每层一行（启用 / 选中 / 上移 / 下移 / 删除）+ 添加按钮 ——

function renderLayerList(box, fx) {
  const head = document.createElement('div');
  head.className = 'eff-sub';
  head.textContent = t('eff.layer.section');
  box.appendChild(head);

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
    chk.addEventListener('change', () => { toggleLayer(fx, i, chk.checked); changed(); });

    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'eff-layer-name';
    name.textContent = layer.name || ('层 ' + (i + 1));
    name.addEventListener('click', () => { layerSel = i; refreshEffectPanel(); });

    const up = document.createElement('button');
    up.type = 'button';
    up.className = 'eff-layer-btn';
    up.textContent = '↑';
    up.title = t('eff.layer.up');
    up.disabled = i === 0;
    up.addEventListener('click', () => {
      if (moveLayer(fx, i, i - 1).ok) { layerSel = i - 1; refreshEffectPanel(); changed(); }
    });

    const down = document.createElement('button');
    down.type = 'button';
    down.className = 'eff-layer-btn';
    down.textContent = '↓';
    down.title = t('eff.layer.down');
    down.disabled = i === layers.length - 1;
    down.addEventListener('click', () => {
      if (moveLayer(fx, i, i + 1).ok) { layerSel = i + 1; refreshEffectPanel(); changed(); }
    });

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'eff-layer-btn';
    del.textContent = '×';
    del.title = t('eff.layer.delete');
    del.disabled = layers.length <= 1;
    del.addEventListener('click', () => {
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
    const r = addScriptLayer(fx);
    if (r.ok) { layerSel = r.index; refreshEffectPanel(); changed(); }
  });
  list.appendChild(addScript);

  box.appendChild(list);
}

// —— 排布缩略图选择器（阶段 3）：10 种排布各画一小图，点即切换 ——
// 切换保留同名参数（半径/数量不丢），见 effect-layers.changePlacement。
function renderPlacementPicker(box, layer) {
  const head = document.createElement('div');
  head.className = 'eff-sub';
  head.textContent = t('eff.placement.section');
  box.appendChild(head);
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
      if (changePlacement(layer, type).ok) { changed(); refreshEffectPanel(); }
    });
    bar.appendChild(item);
  }
  box.appendChild(bar);
}

// —— 行为列表（用户实测反馈「勾选式组合空间太小」后改为列表式）——
// 一个行为 = 一张卡片：头部（开关 + 名字 + 右侧删除与展开钮）压在强调底色上，
// 下方列参数；列表尾部一个「＋ 添加行为」按钮 → 弹出菜单选类型 → 追加一条。
// 同类型可以**重复添加**（两个 spin、重力+阻力……），顺序就是执行顺序。
// 开关 / 展开都在**原地改 DOM**，不整棵重建——重建会让面板滚动跳回顶部（实测 bug）。
const bhvCollapsed = new Set();   // 记录「用户收起」的卡片下标；默认全部展开

// 弹出的行为菜单（模块级唯一）：点别处收起，避免每次重建注册一份 document 监听。
let bhvMenuEl = null;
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
    // 曲线不再在面板上选（用户实测「＋曲线意义不明」）：行为参数的关键帧走时间轴轨道，
    // 面板 ◆ 建轨后编辑即打帧。参数行（数字/枚举）都走 kf 意识行。
    body.appendChild(paramRow(def, val, write, {
      kf: true,
      kfOn: hasKf,
      kfToggle: () => {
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
  const head = document.createElement('div');
  head.className = 'eff-sub';
  head.textContent = t('eff.layer.behaviors');
  box.appendChild(head);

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
      const r = addBehavior(layer, type);
      if (r.ok) {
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
  box.appendChild(list);
}

// —— 关键帧轨道区（第三轮重构）：◆ 建轨后在这里管理；循环生成器替代「呼吸」行为 ——
function renderTrackSection(box, fx, layer) {
  const head = document.createElement('div');
  head.className = 'eff-sub';
  head.textContent = t('eff.kf.section');
  box.appendChild(head);
  const targets = layerTrackTargets(layer).filter(t => effTrackExists(layer, t.target));
  if (targets.length === 0) {
    const p = document.createElement('div');
    p.className = 'eff-hint';
    p.textContent = t('eff.kf.hint');
    box.appendChild(p);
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
      effTrackRemove(layer, target.target);
      changed();
      refreshEffectPanel();
    });
    row.appendChild(del);
    box.appendChild(row);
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
    box.appendChild(loop);
  }
}

// —— 场景上色点（按位置上色的替代）：点 + 影响半径，粒子按距离线性混色 ——
function renderColorPoints(box, layer) {
  const head = document.createElement('div');
  head.className = 'eff-sub';
  head.textContent = t('eff.cp.section');
  box.appendChild(head);
  const hint = document.createElement('div');
  hint.className = 'eff-hint';
  hint.textContent = t('eff.cp.hint');
  box.appendChild(hint);

  const list = document.createElement('div');
  list.className = 'eff-cp-list';
  list.id = 'eff-cp-list';
  const points = Array.isArray(layer.colorPoints) ? layer.colorPoints : (layer.colorPoints = []);
  points.forEach((cp, i) => {
    const row = document.createElement('div');
    row.className = 'eff-cp-row';
    row.dataset.cp = String(i);
    const color = document.createElement('input');
    color.type = 'color';
    color.className = 'eff-cp-color';
    color.value = cp.color;
    color.addEventListener('input', () => { cp.color = color.value; changed(); });
    row.appendChild(color);
    const mk = (label, v, write) => {
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.className = 'eff-cp-num';
      inp.step = '0.05';
      inp.value = String(v);
      inp.title = label;
      inp.addEventListener('change', () => {
        const n = Number(inp.value);
        write(Number.isFinite(n) ? n : v);
        changed();
      });
      row.appendChild(inp);
    };
    if (!Array.isArray(cp.pos)) cp.pos = [0, 0, 0];
    mk('X', cp.pos[0], (v) => { cp.pos[0] = v; });
    mk('Y', cp.pos[1], (v) => { cp.pos[1] = v; });
    mk('Z', cp.pos[2], (v) => { cp.pos[2] = v; });
    mk(t('eff.cp.radius'), cp.radius, (v) => { cp.radius = Math.max(0.001, v); });
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'eff-layer-btn';
    del.textContent = '×';
    del.title = t('eff.action.delete');
    del.addEventListener('click', () => {
      points.splice(i, 1);
      changed();
      refreshEffectPanel();
    });
    row.appendChild(del);
    list.appendChild(row);
  });
  if (points.length === 0) {
    const p = document.createElement('div');
    p.className = 'eff-hint';
    p.textContent = t('eff.cp.empty');
    list.appendChild(p);
  }
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'eff-layer-add';
  add.id = 'btn-cp-add';
  add.textContent = t('eff.cp.add');
  add.addEventListener('click', () => {
    points.push({ pos: [0, 0, 0], color: '#ff8fd0', radius: 2 });
    changed();
    refreshEffectPanel();
  });
  list.appendChild(add);
  box.appendChild(list);
}

// —— 列表与模板 ——

function renderList(box) {
  const head = document.createElement('div');
  head.className = 'eff-sub';
  head.textContent = t('eff.panel.list');
  box.appendChild(head);

  const list = document.createElement('div');
  list.className = 'eff-list';
  list.id = 'eff-list';
  const active = activeEffect(state);
  for (const fx of state.effects || []) {
    const row = document.createElement('div');
    row.className = 'eff-item';
    row.dataset.id = fx.id;
    row.classList.toggle('active', !!active && fx.id === active.id);

    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'eff-name';
    name.textContent = fx.name + '（' + Math.round(fx.duration / 1000 * 10) / 10 + 's）';
    name.addEventListener('click', () => { selectEffect(state, fx.id); refreshEffectPanel(); changed(); });
    row.appendChild(name);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'eff-del';
    del.dataset.del = fx.id;
    del.title = t('eff.action.delete');
    del.textContent = '×';
    del.addEventListener('click', () => {
      removeEffect(state.effects, fx.id);
      if (state.selectedEffectId === fx.id) selectEffect(state, null);
      refreshEffectPanel();
      changed();
    });
    row.appendChild(del);
    list.appendChild(row);
  }
  if (!state.effects || state.effects.length === 0) {
    const p = document.createElement('div');
    p.className = 'eff-hint';
    p.id = 'eff-empty';
    p.textContent = t('eff.panel.empty');
    list.appendChild(p);
  }
  box.appendChild(list);
}

function renderTemplates(box) {
  const head = document.createElement('div');
  head.className = 'eff-sub';
  head.textContent = t('eff.panel.templates');
  box.appendChild(head);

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
    const r = insertBlankEffect(state.effects);
    if (r.ok) { selectEffect(state, r.effect.id); refreshEffectPanel(); changed(); }
  });
  bar.appendChild(blank);
  box.appendChild(bar);
}

/** 重绘整个面板（列表变化、选中变化、语言切换都调它） */
// 面板刷新会整棵重建 DOM：真正的滚动容器是**面板自己**（.eff-panel overflow-y:auto），
// 它是 host 的子元素、往祖先链上走根本碰不到——早先的快照只拍了祖先，重建后滚动跳回
// 顶部（用户实测抓到）。现在把 .eff-panel 的 scrollTop 单独记下，重建后写回新实例。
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
  renderList(wrap);

  const fx = activeEffect(state);
  // 换效果时把选中层归零；选中层越界（层被删/导入不同工程）时夹回 0
  if (fx !== lastFx) { lastFx = fx; layerSel = 0; }
  if (fx && layerSel >= (fx.layers || []).length) layerSel = 0;
  if (fx) {
    const head = document.createElement('div');
    head.className = 'eff-sub';
    head.textContent = fx.name;
    wrap.appendChild(head);
    renderEffectTiming(wrap, fx);
    renderLayerList(wrap, fx);
    renderParams(wrap, fx, layerSel);

    // 导出这一条效果（共识 10 的第二种粒度）。回调由 main.js 注入，面板不直接碰 io——
    // 面板只管画与点，导出/弹窗/写盘都是外部的责任。
    const bar = document.createElement('div');
    bar.className = 'eff-export-bar';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'eff-tpl';
    btn.id = 'btn-effect-export';
    btn.textContent = t('eff.export.button');
    btn.addEventListener('click', () => { if (typeof onExport === 'function') onExport(fx.id); });
    bar.appendChild(btn);
    // 效果包（.pdpack，共识 row 15）：可分享的分发形态
    const pkBtn = document.createElement('button');
    pkBtn.type = 'button';
    pkBtn.className = 'eff-tpl';
    pkBtn.id = 'btn-effect-pack-export';
    pkBtn.textContent = t('eff.pack.export');
    pkBtn.addEventListener('click', () => { if (typeof onExportPack === 'function') onExportPack(fx.id); });
    bar.appendChild(pkBtn);
    const impBtn = document.createElement('button');
    impBtn.type = 'button';
    impBtn.className = 'eff-tpl';
    impBtn.id = 'btn-effect-pack-import';
    impBtn.textContent = t('eff.pack.import');
    impBtn.addEventListener('click', () => { if (typeof onImportPack === 'function') onImportPack(); });
    bar.appendChild(impBtn);
    // 作者指南（阶段 5）：从 docs/author-guide.md 现读现开，不复制第二份文本进代码
    const guideBtn = document.createElement('button');
    guideBtn.type = 'button';
    guideBtn.className = 'eff-tpl';
    guideBtn.id = 'btn-author-guide';
    guideBtn.textContent = t('eff.guide.title');
    guideBtn.addEventListener('click', () => {
      void (async () => {
        // 现读现开：指南只有 docs/author-guide.md 一份事实源。错误也走同一路径呈现，
        // 不用「try 里 throw 再自己 catch」的绕法（WebStorm 会提示反模式）。
        const loaded = await fetch((window.__appUrl || ((p) => p))('/docs/author-guide.md'))
          .then(async (res) => (res.ok ? { text: await res.text() } : { err: 'HTTP ' + res.status }))
          .catch((e) => ({ err: String(e && e.message ? e.message : e) }));
        await modalAlert(t('eff.guide.title'), loaded.err ? t('eff.guide.failed') + '\n' + loaded.err : loaded.text);
      })();
    });
    bar.appendChild(guideBtn);
    wrap.appendChild(bar);
  }
  host.appendChild(wrap);
  if (savedTop > 0) wrap.scrollTop = savedTop;   // 新 .eff-panel 接回原滚动位置
  scrollRestore(saved);
}
