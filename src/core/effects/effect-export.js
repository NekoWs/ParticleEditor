// 效果 → .pdrawc 导出骨架。
//
// 设计出处：AGENT.md §3（一个效果导出成若干函数对象，每层一个）、
// §5.2（容器是纯二进制、没有未知字段容忍）、§7.3 硬规则 7（**绝不允许静默降级**）。
//
// 本阶段的边界：
// - 发射器层：排布 + 发射参数 + 行为 + 曲线 → `core/script/emit-compile.js` 编译成播放端脚本。
//   「效果块」的 start/duration 直接映射成函数对象的 st/duration（容器里每个函数对象自带这两个字段，
//   所以层在时间轴上的时间**不需要新字段**，见 AGENT.md §5.2 第 5 条）。
// - 脚本层：source 原样进容器（它本来就是 pdraw 脚本），空 source 直接报错。
// - **加法混合已可导出**：走函数对象 flags 的空闲位 bit7（`pdrawc.js` 编码/解码），不新增字节、
//   不动容器版本号；播放端已有 additive 管线，所以这里**不再给 warn**（历史注释说的「给 warn 提示」
//   已随播放端就位而删除）。
// - 层的贴图：uv 映射成容器的像素级字段（texSize/uvStart/uvSize/uvStep/fps/maxFrame），
//   贴图 PNG 字节随文件内嵌（`core/format/png.js` 纯计算编码，见 AGENT.md §5.2 第 4 条）。
//   引用了没提供的贴图 → 显式报 `texture-missing`，不允许悄悄变成「无贴图」。
// - **仍然表达不了的一律抛结构化错误并且不产出文件**：mesh 排布（未实现）。
//   宁可导出失败并说清原因，也不允许少导出一层还生成一个看起来正常的文件。

import { compileEmitter } from '../script/emit-compile.js';
import { blockingIssues, validateProject } from './effect-model.js';
import { buildPdrawc } from '../format/pdrawc.js';
import { encodePNG } from '../format/png.js';
import { validateScriptSource, varsToContainer } from './script-layer.js';

// 导出失败：issues 里每条都带 path/code/level（与 effect-model 的校验问题同一套形状）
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

// 层的发射器模型 → emit-compile 认的扁平形状。
// 顺序有讲究，与 emitters.js 的 defaultEmitter 一致：先发射参数，再让排布参数覆盖（grid 的 cols/rows 等）。
export function flatEmitterOf(layer, effect) {
  const out = { placement: layer.placement.type, ...layer.emit };
  for (const [k, v] of Object.entries(layer.placement.params || {})) out[k] = v;
  // duration 决定 bursts 模式的批数（见 emit-compile 的注释），必须给效果块的长度
  out.duration = effect.duration;
  return out;
}

// 曲线目前**只**能挂在行为的数值参数上：emit-compile 里唯一认曲线的入口是行为参数解析
// （`resolveNum`，emit-compile.js:373 附近的 num()），而发射器自身参数（含排布参数）走 `F()`
// ——`F()` 对非数字返回 '0'，也就是说把曲线塞进 `emit.*` 会**静默变成 0**。
// 因此这里显式拒绝，而不是让它烂在导出的脚本里（硬规则 7）。
// 阶段 2 给编译链加上发射器参数曲线后，把允许的键填进这个白名单即可。
export const CURVE_CAPABLE_EMIT_KEYS = new Set([]);

// 层的曲线：target 写 'emit.<参数名>'（发射器参数曲线，待编译链支持）或由行为参数自带曲线。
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

// 层的 uv（编辑器模型：texture/mode/cols/rows/fps）→ 容器的像素级 uv。
// 语义严格照 `core/constants.js` 的 defaultUV：
//   texSize = 贴图分辨率；uvStart/uvSize = [0,0]（uvSize 0 = 铺满整张贴图，渲染端与播放端同款约定）；
//   动画模式用 uvStep = 每帧格子的像素尺寸，maxFrame 留 1（= 自动帧数，按 uvStep 算满整张）。
// 这么做是为了让「编辑器预览的帧数」和「游戏里的帧数」由同一套规则算出来。
export function containerUv(layerUv, tex) {
  const mode = layerUv.mode || 'static';
  const cols = Math.max(1, Math.round(Number(layerUv.cols) || 1));
  const rows = Math.max(1, Math.round(Number(layerUv.rows) || 1));
  const animated = mode === 'animated';
  const stepX = animated ? Math.max(1, Math.floor(tex.width / cols)) : 0;
  const stepY = animated ? Math.max(1, Math.floor(tex.height / rows)) : 0;
  return {
    texture: layerUv.texture,
    mode,
    texSize: [tex.width, tex.height],
    uvStart: [0, 0],
    uvSize: [0, 0],
    uvStep: [stepX, stepY],
    fps: animated ? Math.max(0, Number(layerUv.fps) || 0) : 1,
    maxFrame: 1,
    loop: true,
  };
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
// 返回 { functions, issues }；issues 非空时调用方必须报错，不许照常导出。
export function compileEffectLayers(effect, ctx = {}) {
  const textures = ctx.textures || {};
  const issues = [];
  const functions = [];
  const layers = Array.isArray(effect && effect.layers) ? effect.layers : [];
  layers.forEach((layer, i) => {
    const path = 'effects[' + effect.id + '].' + LAYER_LABEL(layer, i);
    if (layer.enabled === false) return;   // 关掉的层不导出（这是明确的用户意图，不是静默降级）
    const errorsBefore = errorsOf(issues);
    if (layer.kind === 'script') {
      const source = String(layer.source || '');
      if (!source.trim()) {
        issues.push({ path, code: 'script-source-empty', level: 'error' });
        return;
      }
      // 语法解析告警（warn，不挡导出）：脚本有语法错时播放端必然跑不起来，提前告诉用户；
      // 但**不做语义改写**——解析由播放端做，编辑器只如实报「可能写错了」。
      const check = validateScriptSource(source);
      if (!check.ok) {
        issues.push({ path: path + '.source', code: 'script-parse-warning', level: 'warn', detail: check.error });
      }
      // 脚本层自带完整脚本：原样进容器（解析由播放端做，编辑器侧不重写语义）
      functions.push(functionObjectOf(effect, layer, i, source));
      return;
    }
    // 发射器层：先拦「现在的容器表达不了」的字段（additive 已由容器 bit7 + 播放端专用管线
    // 完整支持，不再需要提示；mesh 排布仍未实现，在下面拦）
    const t = textureOf(layer, textures);
    if (!t.ok) {
      issues.push({ path: path + '.uv.texture', code: t.code, level: 'error', detail: t.name });
    }
    if (layer.placement && layer.placement.type === 'mesh') {
      issues.push({ path: path + '.placement.type', code: 'placement-mesh-unimplemented', level: 'error' });
    }
    const flat = applyCurves(flatEmitterOf(layer, effect), layer.curves, path, issues);
    const behaviors = (layer.behaviors || []).filter(b => b && b.on !== false).map(b => ({ type: b.type, params: b.params }));
    const r = compileEmitter(flat, behaviors, {
      tracks: layer.tracks || {},
      colorPoints: layer.colorPoints || [],
      rot: layer.rot || [0, 0, 0],
      offset: layer.offset || [0, 0, 0],
      centerTracks: (effect && effect.tracks) || {},
      centerBase: (effect && effect.center) || [0, 0, 0],
    });
    if (!r || !r.ok) {
      issues.push({ path, code: 'emit-compile-failed', level: 'error', detail: (r && r.reason) || '未知原因' });
      return;
    }
    // 这一层有任何一个 **error 级**问题就不产出：导出入口会因此抛错，内部也不能留下半成品函数对象
    // （「少导出一层还生成文件」正是硬规则 7 禁止的）。注意只算 error——warn（例如 additive 需要
    // 较新播放端）不该把层丢掉。
    if (errorsOf(issues) > errorsBefore) return;
    functions.push(functionObjectOf(effect, layer, i, r.source, t.tex));
  });
  return { functions, issues };
}

// 函数对象字段与 io.js 的 serializeFunction 保持一致（测试里会用 parseFunction 反解校验）。
// blend 走容器 flags bit7（pdrawc.js 的编码/解码），播放端据此选加法管线；
// uv 只有在**有贴图**时才写（容器只在贴图表里有这个名字时才写 uv，见 pdrawc.js 的 hasUV）；
// vars 只对脚本层映射（暴露的、名字合法的变量），发射器层恒为空对象。
function functionObjectOf(effect, layer, i, source, tex) {
  const out = {
    id: effect.id + ':' + i,
    name: effect.name + ' · ' + (layer.name || ('层' + (i + 1))),
    // 效果中心 = 函数对象的 center：移动工具/面板改的就是这里，播放端原位渲染
    center: Array.isArray(effect.center) ? effect.center.slice(0, 3).map(Number) : [0, 0, 0],
    source,
    seed: 0,
    vars: layer.kind === 'script' ? varsToContainer(layer) : {},
    duration: effect.duration,
    st: effect.start || 0,
    blend: layer.blend === 'additive' ? 'additive' : 'normal',
  };
  if (tex) out.uv = containerUv(layer.uv, tex);
  return out;
}

// 导出用的最小 state：只要 buildPdrawc 读到的字段，粒子/轨道/组/相机全空
// （效果的粒子是运行期由函数对象生成的，不烘焙进文件——与物体导出同一条路）。
// textures = { 名: {width,height,data} }，texPngOf 把它们编成 PNG 字节内嵌进容器。
function exportStateOf(functions, key, textures) {
  const tex = textures || {};
  const records = {};
  for (const [name, t] of Object.entries(tex)) records[name] = { width: t.width, height: t.height, data: t.data };
  return {
    loop: false,
    key,
    functions,
    particles: [],
    tracks: [],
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

// 编译 + 把关 + 打包签名。issues 非空直接抛，不产出文件。
export async function exportEffectAsPdrawc(effect, opts = {}) {
  const project = { effects: [effect], timeline: { blocks: [] }, textures: [], meshes: [] };
  return exportProjectAsPdrawc(project, opts);
}

// 编译 + 收集问题（含 warn，给 UI 提示用），不抛异常、不产出字节
// opts.textures：{ 贴图名: {width,height,data} }（层 uv 引用的贴图必须在这里）
export function collectExportIssues(project, opts = {}) {
  const issues = validateProject(project).slice();
  const functions = [];
  for (const effect of (project && project.effects) || []) {
    const r = compileEffectLayers(effect, { textures: opts.textures });
    issues.push(...r.issues);
    functions.push(...r.functions);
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
  return { issues: deduped, functions };
}

export async function exportProjectAsPdrawc(project, opts = {}) {
  const key = opts.key;
  if (!key || !key.private) throw new Error('导出需要签名密钥（state.key）');
  const textures = opts.textures || {};
  const { issues, functions } = collectExportIssues(project, { textures });
  const blocking = blockingIssues(issues);
  if (blocking.length) throw new EffectExportError(blocking);
  return buildPdrawc(exportStateOf(functions, key, textures), (name) => {
    const t = textures[name];
    if (!t) return null;                 // 容器只会为表里存在的贴图要字节（defensive）
    return encodePNG(t.data, t.width, t.height);
  });
}
