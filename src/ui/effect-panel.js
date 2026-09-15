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
import { EFFECT_TEMPLATES } from '../core/effect-templates.js';
import { layerParamGroups } from '../core/effect-params.js';
import {
  insertEffectFromTemplate, insertBlankEffect, removeEffect, selectEffect, activeEffect,
} from '../core/effect-actions.js';

let host = null;
let onChange = null;      // main.js 注入：刷新预览
let bound = false;

export function initEffectPanel(opts = {}) {
  host = document.getElementById('pane-effects');
  if (!host) return;
  if (opts.onChange) onChange = opts.onChange;
  bound = true;
  refreshEffectPanel();
}

/** 设置改动回调（main.js 用来刷新视口预览与标题） */
export function setEffectPanelChangeHandler(fn) { onChange = fn; }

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
  range.min = String(def.min);
  range.max = String(def.max);
  range.step = String(def.step || 1);
  range.value = String(value);
  const num = document.createElement('input');
  num.type = 'number';
  num.min = String(def.min);
  num.max = String(def.max);
  num.step = String(def.step || 1);
  num.value = String(value);
  num.className = 'eff-num';
  const sync = (raw) => {
    let v = Number(raw);
    if (!Number.isFinite(v)) v = def.def;
    if (def.int) v = Math.round(v);
    v = Math.min(def.max, Math.max(def.min, v));
    range.value = String(v);
    num.value = String(v);
    write(v);
    changed();
  };
  range.addEventListener('input', () => sync(range.value));
  num.addEventListener('change', () => sync(num.value));
  row.appendChild(range);
  row.appendChild(num);
  return row;
}

// 参数写回哪一段：排布参数进 layer.placement.params，其余（发射 + 观感）进 layer.emit
function writerFor(layer, def) {
  if (def.group === 'placement') return (v) => { layer.placement.params[def.key] = v; };
  return (v) => { layer.emit[def.key] = v; };
}

function renderParams(box, fx) {
  const layer = (fx.layers || []).find(l => l && l.kind === 'emitter');
  if (!layer) {
    const p = document.createElement('div');
    p.className = 'eff-hint';
    p.textContent = t('eff.panel.noEmitterLayer');
    box.appendChild(p);
    return;
  }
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
export function refreshEffectPanel() {
  if (!bound) return;
  if (!host) host = document.getElementById('pane-effects');
  if (!host) return;
  host.textContent = '';

  const wrap = document.createElement('div');
  wrap.className = 'eff-panel';
  renderTemplates(wrap);
  renderList(wrap);

  const fx = activeEffect(state);
  if (fx) {
    const head = document.createElement('div');
    head.className = 'eff-sub';
    head.textContent = fx.name;
    wrap.appendChild(head);
    renderParams(wrap, fx);
  }
  host.appendChild(wrap);
}
