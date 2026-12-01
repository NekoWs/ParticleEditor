// 效果 → .pdrawc 导出：每层编译成一个函数对象（发射器层走 emit-compile；脚本层 source 原样进容器）。
// 表达不了的一律报错、不产出文件（绝不允许悄悄降级，硬规则 7）。

import { enabledRenderOptions, validRenderOptions } from '../state/particle-render-options.js';
import { tf } from '../i18n/i18n.js';
import { compileEmitter } from '../script/emit-compile.js';
import { blockingIssues, legacyAtlasCell, validateProject } from './effect-model.js';
import { buildPdrawc } from '../export/pdrawc.js';
import { encodePNG } from '../export/png.js';
import { scriptTransformTracks, validateScriptSource, varsToContainer } from './script-layer.js';

// 导出失败：issues 里每条都带 path/code/level（跟 effect-model 的校验问题同一种结构）
export class EffectExportError extends Error {
  constructor(issues, message) {
    super(message || ('导出失败：' + issues.map(i => i.path + ' (' + i.code + ')').join('；')));
    this.name = 'EffectExportError';
    this.issues = issues;
  }
}

const LAYER_LABEL = (layer, i) => 'layers[' + i + ']' + (layer && layer.name ? '（' + layer.name + '）' : '');

// 数一数 error 级问题（warn 不参与「这层能不能产出」的判定）
const errorsOf = (issues) => issues.reduce((n, i) => n + (i.level === 'error' ? 1 : 0), 0);

// 把层的发射器模型铺平成 emit-compile 认的字段。
// 字段顺序要和 emitters.js 的 defaultEmitter 一致：先放发射参数，再让排布参数覆盖（grid 的 cols/rows 等）。
export function flatEmitterOf(layer, effect) {
  const out = { placement: layer.placement.type, ...layer.emit };
  for (const [k, v] of Object.entries(layer.placement.params || {})) out[k] = v;
  if (layer.placement.type === 'pointset') out.pointSet = layer.placement.pointSet;
  if (layer.formation !== undefined) out.formation = layer.formation;
  // duration 决定 bursts 模式的批数（见 emit-compile 的注释），必须给效果块的长度
  out.duration = effect.duration;
  return out;
}

// 曲线只认行为参数入口；发射器/排布参数走 F()，塞曲线会被悄悄当成 0，这里明确拒绝（允许名单见下）。
export const CURVE_CAPABLE_EMIT_KEYS = new Set([]);

// 层的曲线：target 写 'emit.<参数名>'（允许名单见 CURVE_CAPABLE_EMIT_KEYS）或由行为参数自带曲线。
export function applyCurves(flat, curves, path, issues) {
  for (const c of curves || []) {
    const target = String(c.target || '');
    const m = /^emit\.([A-Za-z0-9_]+)$/.exec(target);
    if (!m || flat[m[1]] === undefined) {
      issues.push({ path: path + '.curves', code: 'curve-target-unknown', level: 'error', detail: target });
      continue;
    }
    if (!CURVE_CAPABLE_EMIT_KEYS.has(m[1])) {
      issues.push({ path: path + '.curves', code: 'curve-target-unsupported', level: 'error', detail: target });
      continue;
    }
    flat[m[1]] = c.curve;
  }
  return flat;
}

// 层的 uv（编辑器模型）→ 容器 uv：字段与 UV 面板/粒子 UV 同一套（uvStart/uvSize/uvStep/fps/maxFrame/loop）。
// 旧工程/旧面板只写过 cols/rows：动画模式没给 uvStep 时按 cols/rows 回推出每帧格子（兼容不丢数据）。
export function containerUv(layerUv, tex) {
  const u = layerUv || {};
  const pair = (v, fallback) => (Array.isArray(v) && v.length >= 2 ? v.slice(0, 2).map(Number) : fallback);
  const mode = u.mode === 'animated' || u.mode === 'fill' ? u.mode : 'static';
  const cell = legacyAtlasCell(u, tex.width, tex.height);
  const result = {
    texture: u.texture || null,
    mode,
    texSize: pair(u.texSize, [tex.width, tex.height]),
    uvStart: pair(u.uvStart, [0, 0]),
    uvSize: pair(u.uvSize, cell || [0, 0]),
    uvStep: pair(u.uvStep, cell || [0, 0]),
    fps: mode === 'animated' && Number.isFinite(Number(u.fps)) ? Number(u.fps) : 1,
    maxFrame: Number.isFinite(Number(u.maxFrame)) && Number(u.maxFrame) > 1 ? Number(u.maxFrame) : 1,
    loop: u.loop !== false,
  };
  for (const key of ['uvStartExpr', 'uvSizeExpr', 'uvStepExpr']) {
    if (u[key]?.some(Boolean)) result[key] = u[key].slice(0, 2);
  }
  for (const key of ['fpsExpr', 'maxFrameExpr']) if (u[key]) result[key] = u[key];
  return result;
}

// 该层引用的贴图记录（{name,width,height,data}）。没提供就是明确的错误，不是「当没有贴图」。
function textureOf(layer, textures) {
  const name = layer.uv && layer.uv.texture;
  if (!name) return { ok: true, tex: null };
  const tex = textures && textures[name];
  if (!tex) return { ok: false, code: 'texture-missing', name };
  const w = Math.round(Number(tex.width) || 0), h = Math.round(Number(tex.height) || 0);
  if (w <= 0 || h <= 0 || !tex.data || tex.data.length !== w * h * 4) {
    return { ok: false, code: 'texture-invalid', name };
  }
  return { ok: true, tex: { name, width: w, height: h, data: tex.data } };
}

// 把一条效果编译成函数对象数组（每层一个）。
// ctx.textures：{ 贴图名: {width,height,data} }，层的 uv 引用必须在这里找得到。
// 返回 functions、tracks 与校验信息，错误级别的问题会阻止导出。
export function compileEffectLayers(effect, ctx = {}) {
  const textures = ctx.textures || {};
  const issues = [];
  const functions = [];
  const tracks = [];
  const layers = Array.isArray(effect && effect.layers) ? effect.layers : [];
  layers.forEach((layer, i) => {
    const path = 'effects[' + effect.id + '].' + LAYER_LABEL(layer, i);
    if (layer.enabled === false) return;   // 关掉的层不导出（这是用户明确关掉的，不是悄悄降级）
    const errorsBefore = errorsOf(issues);
    if (!validRenderOptions(layer.renderOptions)) {
      issues.push({ path, code: 'render-options-invalid', level: 'error' });
      return;
    }
    const t = textureOf(layer, textures);
    if (!t.ok) {
      issues.push({ path: path + '.uv.texture', code: t.code, level: 'error', detail: t.name });
      return;
    }
    if (layer.kind === 'script') {
      const source = String(layer.source || '');
      if (!source.trim()) {
        issues.push({ path, code: 'script-source-empty', level: 'error' });
        return;
      }
      // 语法解析告警（warn，不挡导出）：脚本有语法错时播放端必然跑不起来，提前告诉用户；
      // 但**不改脚本含义**——解析由播放端做，编辑器只如实报「可能写错了」。
      const check = validateScriptSource(source);
      if (!check.ok) {
        issues.push({ path: path + '.source', code: 'script-parse-warning', level: 'warn', detail: check.error });
      }
      // 脚本层自带完整脚本：原样进容器（解析由播放端做，编辑器不改脚本含义）
      const fx = functionObjectOf(effect, layer, i, source, t.tex);
      functions.push(fx);
      tracks.push(...scriptTransformTracks(effect, layer, fx.id));
      return;
    }
    // 工程导入时会还原有资产的网格，此处剩下的是未解析的引用。
    if (layer.placement && layer.placement.type === 'mesh') {
      issues.push({ path: path + '.placement.type', code: 'placement-mesh-unimplemented', level: 'error',
        detail: tf('sampling.meshMissing', layer.placement.params?.meshId || 'mesh') });
      return;
    }
    const flat = applyCurves(flatEmitterOf(layer, effect), layer.curves, path, issues);
    const behaviors = (layer.behaviors || []).filter(b => b && b.on !== false).map(b => ({ type: b.type, params: b.params }));
    const r = compileEmitter(flat, behaviors, {
      tracks: layer.tracks || {},
      colorPoints: layer.colorPoints || [],
      pos: layer.pos || [0, 0, 0],
      rot: layer.rot || [0, 0, 0],
      centerTracks: (effect && effect.tracks) || {},
      centerBase: (effect && effect.center) || [0, 0, 0],
    });
    if (!r || !r.ok) {
      issues.push({ path, code: 'emit-compile-failed', level: 'error', detail: (r && r.reason) || '未知原因' });
      return;
    }
    // 本层出现任何 error 级问题就不产出（少导出一层还生成文件 = 硬规则 7 禁止）；warn 不丢层。
    if (errorsOf(issues) > errorsBefore) return;
    functions.push(functionObjectOf(effect, layer, i, r.source, t.tex));
  });
  return { functions, tracks, issues };
}

// 函数对象的字段跟 io.js 的 serializeFunction 一致（测试会用 parseFunction 解回来比对）。
// blend 走容器 flags bit7（pdrawc.js 的编码/解码），播放端据此选加法管线；
// uv 只有在**有贴图**时才写（容器只在贴图表里有这个名字时才写 uv，见 pdrawc.js 的 hasUV）；
// vars 只映射脚本层（暴露的、名字合法的变量），发射器层永远是空对象。
function functionObjectOf(effect, layer, i, source, tex) {
  const out = {
    id: effect.id + ':' + i,
    name: effect.name + ' · ' + (layer.name || ('层' + (i + 1))),
    // 效果中心 = 函数对象的 center：移动工具/面板改的就是这里，播放端原位渲染
    center: Array.isArray(effect.center) ? effect.center.slice(0, 3).map(Number) : [0, 0, 0],
    source,
    seed: layer.kind === 'script' ? (layer.seed ?? 0) : 0,
    vars: layer.kind === 'script' ? varsToContainer(layer, effect.start) : {},
    duration: effect.duration,
    st: effect.start || 0,
    blend: layer.blend === 'additive' ? 'additive' : 'normal',
  };
  const renderOptions = enabledRenderOptions(layer.renderOptions);
  if (layer.kind === 'script') out.spinSpace = layer.spinSpace === 'world' ? 'world' : 'local';
  if (renderOptions) out.renderOptions = renderOptions;
  if (tex) out.uv = containerUv(layer.uv, tex);
  return out;
}

// 单独导出效果时只写函数对象、它们的变换轨道及引用的贴图。
// textures = { 名: {width,height,data} }，导出时编成 PNG 字节内嵌进容器。
function exportStateOf(functions, tracks, key, textures) {
  const tex = textures || {};
  const records = {};
  for (const [name, t] of Object.entries(tex)) records[name] = { width: t.width, height: t.height, data: t.data };
  return {
    loop: false,
    key,
    functions,
    particles: [],
    tracks,
    groups: {},
    groupUV: {},
    groupSpinSpace: {},
    groupRotSpace: {},
    textures: records,
    texts: [],
    audios: [],
    cameras: [],
  };
}

// 编译 + 检查 + 打包签名。issues 非空直接抛，不产出文件。
export async function exportEffectAsPdrawc(effect, opts = {}) {
  const project = { effects: [effect], timeline: { blocks: [] }, textures: [], meshes: [] };
  return exportProjectAsPdrawc(project, opts);
}

// 编译 + 收集问题（含 warn，给 UI 提示用），不抛异常、不产出字节
// opts.textures：{ 贴图名: {width,height,data} }（层 uv 引用的贴图必须在这里）
export function collectExportIssues(project, opts = {}) {
  const issues = validateProject(project).slice();
  const functions = [];
  const tracks = [];
  for (const effect of (project && project.effects) || []) {
    const r = compileEffectLayers(effect, { textures: opts.textures });
    issues.push(...r.issues);
    functions.push(...r.functions);
    tracks.push(...r.tracks);
  }
  // 同一处问题可能被校验与编译各报一次，按 path+code 去重（UI 不该显示两遍同样的话）
  const seen = new Set();
  const deduped = [];
  for (const i of issues) {
    const k = i.path + '|' + i.code;
    if (seen.has(k)) continue;
    seen.add(k);
    deduped.push(i);
  }
  return { issues: deduped, functions, tracks };
}

export async function exportProjectAsPdrawc(project, opts = {}) {
  const key = opts.key;
  if (!key || !key.private) throw new Error('导出需要签名密钥（state.key）');
  const textures = opts.textures || {};
  const { issues, functions, tracks } = collectExportIssues(project, { textures });
  const blocking = blockingIssues(issues);
  if (blocking.length) throw new EffectExportError(blocking);
  return buildPdrawc(exportStateOf(functions, tracks, key, textures), (name) => {
    const t = textures[name];
    if (!t) return null;                 // 容器只会为表里存在的贴图要字节（defensive）
    return encodePNG(t.data, t.width, t.height);
  });
}
