// 效果列表上的动作（新建/插入模板/删除/选中）。
//
// 为什么单独一层：这些动作要能**脱离 DOM 单测**——「插入模板后列表里多了一条合法效果」
// 「id 不重复」都属于数据层的事，面板只负责画与点。参数范围钳制不在这里：
// 归一化（缺省/类型回退）由 effect-model 收口，数值范围在编译侧 coerceEmitter 收口。
// 不在这里做撤销：旧的命令栈随物体线删除了，效果线的撤销要在阶段 3 与时间轴一起重做
// （现在如实不做，而不是挂一个坏掉的 undo）。

import { normalizeEffect, defaultEffect } from './effect-model.js';
import { buildFromTemplate, findTemplate, templateDefaults } from './effect-templates.js';

/** 在现有列表里挑一个没被占用的 id（fx1、fx2…） */
export function nextEffectId(effects) {
  const used = new Set((effects || []).map(e => e && e.id));
  for (let i = 1; i < 10000; i++) {
    const id = 'fx' + i;
    if (!used.has(id)) return id;
  }
  return 'fx' + Date.now();
}

/**
 * 按模板插入一条效果。
 * @returns {{ok:true, effect:object, index:number} | {ok:false, error:string}}
 */
export function insertEffectFromTemplate(effects, templateId, opts = {}) {
  const list = Array.isArray(effects) ? effects : null;
  if (!list) return { ok: false, error: '效果列表不可用' };
  const tpl = findTemplate(templateId);
  if (!tpl) return { ok: false, error: '没有这个模板：' + templateId };
  const built = buildFromTemplate(templateId, opts.params || {});
  if (!built) return { ok: false, error: '模板构建失败：' + templateId };
  const effect = normalizeEffect({ ...built, id: nextEffectId(list), name: opts.name || built.name });
  list.push(effect);
  return { ok: true, effect, index: list.length - 1 };
}

/** 插入一条空白效果（一个默认发射器层） */
export function insertBlankEffect(effects, opts = {}) {
  const list = Array.isArray(effects) ? effects : null;
  if (!list) return { ok: false, error: '效果列表不可用' };
  const effect = normalizeEffect({ ...defaultEffect(opts.name || '新效果'), id: nextEffectId(list) });
  list.push(effect);
  return { ok: true, effect, index: list.length - 1 };
}

/** 删除一条效果（按 id）。返回被删掉的那条，便于调用方提示/撤销。 */
export function removeEffect(effects, id) {
  const list = Array.isArray(effects) ? effects : null;
  if (!list) return null;
  const i = list.findIndex(e => e && e.id === id);
  if (i < 0) return null;
  return list.splice(i, 1)[0];
}

/** 重命名一条效果（空名不改，返回新名） */
export function renameEffect(effects, id, name) {
  const fx = (Array.isArray(effects) ? effects : []).find(e => e && e.id === id);
  if (!fx) return null;
  const v = String(name == null ? '' : name).trim();
  if (!v) return fx.name;
  fx.name = v.slice(0, 64);
  return fx.name;
}

/** 复制一条效果：深拷贝 + 新 id + 名字加「副本」后缀；找不到/列表不可用返回 {ok:false} */
export function duplicateEffect(effects, id, opts = {}) {
  const list = Array.isArray(effects) ? effects : null;
  if (!list) return { ok: false, error: '效果列表不可用' };
  const src = list.find(e => e && e.id === id);
  if (!src) return { ok: false, error: '没有这个效果：' + id };
  const copy = normalizeEffect(JSON.parse(JSON.stringify(src)));
  copy.id = nextEffectId(list);
  // suffix 缺省时不留「名字 undefined」的尾巴（唯一调用方传了后缀，这里防直调）
  copy.name = String(opts.name == null ? (src.name || src.id) + (opts.suffix != null ? ' ' + opts.suffix : '') : opts.name).slice(0, 64);
  const at = list.indexOf(src);
  list.splice(at + 1, 0, copy);
  return { ok: true, effect: copy, index: at + 1 };
}

/** 模板参数的缺省值（面板首次渲染用；模板不存在时给空对象） */
export function templateParamDefaults(templateId) {
  const tpl = findTemplate(templateId);
  return tpl ? templateDefaults(tpl) : {};
}

/**
 * 选中一条效果（只动 state 上的选中字段，不碰 DOM）。
 * 选中效果与其它类型（函数对象/摄像机/文字/音频/组/粒子）是**互斥单选**：
 * 这里统一清掉其它选中，选效果不再残留函数对象等的高亮（左轨单选不变量的唯一收口）。
 * `selectedEffectId` 为 null 表示「没选中」——预览会退回列表里的第一条。
 */
export function selectEffect(state, id) {
  state.selectedEffectId = id || null;
  state.selected.clear();
  state.selectedGroup = null;
  state.selectedFunction = null;
  state.selectedCamera = null;
  state.selectedText = null;
  state.selectedAudio = null;
  return state.selectedEffectId;
}

/** 当前该预览哪条效果：优先选中的，其次列表第一条 */
export function activeEffect(state) {
  const list = (state && state.effects) || [];
  if (state && state.selectedEffectId) {
    const hit = list.find(e => e && e.id === state.selectedEffectId);
    if (hit) return hit;
  }
  return list[0] || null;
}
