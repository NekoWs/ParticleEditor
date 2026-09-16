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
import { CURVE_PRESETS, applyCurvePreset, curveToNumber, isCurveParam } from '../core/effects/curve-presets.js';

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

function paramRow(def, value, write) {
  const row = document.createElement('label');
  row.className = 'eff-row';
  row.dataset.param = def.key;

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

// 效果块在时间轴上的两个字段（起始/时长）。它们是效果级字段而不是层参数，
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
  renderLayerFields(box, layer);
  renderPlacementPicker(box, layer);
  const { common, advanced } = layerParamGroups(layer);
  const cur = (def) => (def.group === 'placement' ? layer.placement.params[def.key] : layer.emit[def.key]);

  const head = document.createElement('div');
  head.className = 'eff-sub';
  head.textContent = t('eff.panel.common');
  box.appendChild(head);
  for (const def of common) box.appendChild(paramRow(def, cur(def), writerFor(layer, def)));

  if (advanced.length > 0) {
    const det = document.createElement('details');
    det.className = 'eff-adv';
    const sum = document.createElement('summary');
    sum.textContent = t('eff.panel.advanced') + '（' + advanced.length + '）';
    det.appendChild(sum);
    for (const def of advanced) det.appendChild(paramRow(def, cur(def), writerFor(layer, def)));
    box.appendChild(det);
  }
  renderBehaviors(box, layer);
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

function appendBehaviorParams(body, b) {
  for (const def of behaviorParams(b.type)) {
    const val = b.params ? b.params[def.key] : def.def;
    const write = (v) => {
      b.params = b.params || {};
      b.params[def.key] = v;
    };
    if (def.type !== 'number') {
      body.appendChild(paramRow(def, val, write));
      continue;
    }
    // 数值行为参数：参数行 + 曲线预设（曲线只支持行为参数，def.curve 必为 true）
    const wrap = document.createElement('div');
    wrap.className = 'eff-bhv-param';
    wrap.dataset.bhvParam = def.key;
    wrap.appendChild(paramRow(def, val, write));

    const curveSel = document.createElement('select');
    curveSel.className = 'eff-curve-sel';
    curveSel.title = t('eff.curve.add');
    const ph = document.createElement('option');
    ph.value = '';
    ph.textContent = '＋ ' + t('eff.curve.add');
    curveSel.appendChild(ph);
    for (const p of CURVE_PRESETS) {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = t(p.nameKey);
      curveSel.appendChild(o);
    }
    curveSel.addEventListener('change', () => {
      if (!curveSel.value) return;
      applyCurvePreset(b, def.key, curveSel.value, def);
      changed();
      refreshEffectPanel();
    });
    wrap.appendChild(curveSel);

    if (isCurveParam(val)) {
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'eff-curve-rm';
      rm.textContent = '✕';
      rm.title = t('eff.curve.remove');
      rm.addEventListener('click', () => {
        b.params[def.key] = curveToNumber(b.params[def.key], def.def);
        changed();
        refreshEffectPanel();
      });
      wrap.appendChild(rm);
    }
    body.appendChild(wrap);
  }
}

function renderBehaviorCard(layer, b, i) {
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
  appendBehaviorParams(body, b);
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

function renderBehaviors(box, layer) {
  const head = document.createElement('div');
  head.className = 'eff-sub';
  head.textContent = t('eff.layer.behaviors');
  box.appendChild(head);

  const list = document.createElement('div');
  list.className = 'eff-bhv-list';
  list.id = 'eff-bhv-list';
  const behaviors = Array.isArray(layer.behaviors) ? layer.behaviors : (layer.behaviors = []);
  behaviors.forEach((b, i) => {
    list.appendChild(renderBehaviorCard(layer, b, i));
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
