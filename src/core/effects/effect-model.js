// 效果创作模型（v19）：工程 = effects[]；效果 = layers[]；层 = 参数化发射器 或 脚本层。
//
// 设计出处：AGENT.md §3（数据模型）与 §5.2（播放端硬约束）。
// 本文件是**纯数据层**：只做缺省值 / 归一化 / 校验，不碰 DOM、不碰全局 state、不编译。
// 它被 io.js（存读）、导出骨架、参数面板共用，所以必须保持可单测、无副作用。
//
// 与旧模型的关系：旧的「物体（object）」不再是主线，但旧工程字段仍由 io.js 原样读写；
// 本文件只描述新写的 `effects` 段，不负责迁移旧工程（旧版本一律直接拒绝，见 project-format.js）。

import { EMITTER_PARAMS, PLACEMENTS as BASE_PLACEMENTS, PLACEMENT_PARAMS } from '../script/emitters.js';

// 工程格式版本：19 起使用 effects/layers 模型。读旧版（<19）一律拒绝，不做迁移。
export const PROJECT_VERSION = 19;

export const LAYER_KINDS = ['emitter', 'script'];

// 排布：9 种现有排布 + 第 10 种「从导入网格采样」（网格采样本轮只登记，不实现）。
export const PLACEMENT_TYPES = [...BASE_PLACEMENTS, 'mesh'];

export const UV_MODES = ['static', 'fill', 'animated'];

// 混合模式：additive 需要播放端注册加法管线（AGENT.md §5.2 第 2 条）。
// 容器是纯二进制、无未知字段容忍，字段怎么塞必须与播放端一起决策，所以这里只登记取值。
export const BLEND_MODES = ['normal', 'additive'];

// 一层最多挂多少行为/曲线：防止工程里出现病态数据把面板拖死。
export const MAX_LAYERS = 32;
export const MAX_BEHAVIORS = 16;
export const MAX_CURVES = 32;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const str = (v, d) => (typeof v === 'string' && v.length > 0 ? v : d);
const oneOf = (v, list, d) => (list.includes(v) ? v : d);

// 取参数表里的缺省值（与 emitters.js 的 defaultEmitter 同一套，但按 placement/emit 两段拆开）
function pickDefaults(defs) {
  const out = {};
  for (const [k, d] of Object.entries(defs || {})) out[k] = d.def;
  return out;
}

// 发射参数（所有排布共用）+ 观感字段。
// size/color 不在 emitters.js 的参数表里（旧的粒子颜色/大小走轨道曲线），
// 但效果层必须能独立描述观感，所以在这里登记；导出时映射不上要**显式报错**（硬规则 7 的精神）。
export function defaultEmit() {
  return { ...pickDefaults(EMITTER_PARAMS), size: 1, color: '#ffffff', opacity: 1 };
}

export function defaultPlacement(type = 'ring') {
  const t = oneOf(type, PLACEMENT_TYPES, 'ring');
  const params = t === 'mesh'
    ? { meshId: '', mode: 'surface', count: 256 }
    : pickDefaults(PLACEMENT_PARAMS[t]);
  return { type: t, params };
}

export function defaultUv() {
  return { texture: '', mode: 'static', cols: 1, rows: 1, fps: 12 };
}

export function defaultEmitterLayer(name = '发射器') {
  return {
    kind: 'emitter',
    name: str(name, '发射器'),
    enabled: true,
    blend: 'normal',
    placement: defaultPlacement('ring'),
    emit: defaultEmit(),
    uv: defaultUv(),
    behaviors: [],
    curves: [],
    // 属性关键帧轨道（第三轮重构）：{ [目标]: { kf: [[ms, value, easing?], …] } }
    tracks: {},
    // 场景上色点（按位置上色的替代）：{ pos:[x,y,z], color:'#rrggbb', radius, strength, blend }[]
    colorPoints: [],
    // 层位移（offset.x/y/z 轨道写的就是它）
    offset: [0, 0, 0],
    // 层整体旋转（绕层中心，度）：rot.x/y/z 轨道与视口旋转工具写它
    rot: [0, 0, 0],
  };
}

export function defaultScriptLayer(name = '脚本') {
  return { kind: 'script', name: str(name, '脚本'), enabled: true, source: '', vars: [] };
}

// 效果：时间轴上就是一个块（start/duration，单位毫秒，与时间轴同一套）。
// center = 整体位移（移动工具/面板改它；导出映射成函数对象的 center，播放端原位渲染）。
// tracks = 效果级关键帧轨道（当前只有 center.x/y/z：中心点动画）。
export function defaultEffect(name = '效果', id = 'fx1') {
  return { id: str(id, 'fx1'), name: str(name, '效果'), start: 0, duration: 2000, center: [0, 0, 0], tracks: {}, layers: [defaultEmitterLayer()] };
}

export function defaultTimeline() {
  // 效果块由 effects[] 自己描述（start/duration），这里放关键帧等未来的时间轴数据
  return { blocks: [] };
}

export function defaultProject() {
  return { effects: [], timeline: defaultTimeline(), textures: [], meshes: [] };
}

// —— 归一化：把任意输入收成合法结构（缺字段补缺省、类型不对就回退），不抛异常 ——

// 关键帧轨道归一化（层轨道与效果级 center 轨道共用）：非法条目直接丢（不静默造轨道）；
// kf 元组 [ms, value, easing?]，easing 原样保留（缺省 undefined = 线性）。
// 按时间**排序**：求值路径（varKfValue）假设 kf 有序，编译路径（trackToCurve）会自己排，
// 载入乱序 kf 的工程时两条路会给出不同的值——排序统一放在这里，一处归一、处处一致。
export function normalizeTrackKfs(rawTracks) {
  return isObj(rawTracks)
    ? Object.fromEntries(Object.entries(rawTracks)
      .filter(([k, tr]) => k && isObj(tr) && Array.isArray(tr.kf))
      .map(([k, tr]) => [k, {
        kf: tr.kf.filter(x => Array.isArray(x) && x.length >= 2 && Number.isFinite(Number(x[0])))
          .map(x => [Number(x[0]), x[1], x[2]])
          .sort((a, b) => a[0] - b[0]),
      }])
      // 无帧的轨道直接丢：模型不变量「无帧不算有轨」（行/面板都按有帧判定）
      .filter(([, tr]) => tr.kf.length > 0))
    : {};
}

export function normalizeLayer(raw) {
  if (!isObj(raw)) return defaultEmitterLayer();
  if (raw.kind === 'script') {
    const out = defaultScriptLayer(raw.name);
    out.enabled = raw.enabled !== false;
    if (typeof raw.source === 'string') out.source = raw.source;
    out.vars = Array.isArray(raw.vars)
      ? raw.vars.filter(isObj).map(v => ({ name: str(v.name, 'v'), expose: v.expose === true, base: Number(v.base) || 0 }))
      : [];
    return out;
  }
  const out = defaultEmitterLayer(raw.name);
  out.enabled = raw.enabled !== false;
  out.blend = oneOf(raw.blend, BLEND_MODES, 'normal');
  const pl = isObj(raw.placement) ? raw.placement : {};
  out.placement = defaultPlacement(pl.type);
  if (isObj(pl.params)) {
    for (const k of Object.keys(out.placement.params)) {
      if (pl.params[k] !== undefined) out.placement.params[k] = pl.params[k];
    }
    if (out.placement.type === 'mesh') {
      out.placement.params.meshId = str(pl.params.meshId, '');
      out.placement.params.mode = oneOf(pl.params.mode, ['surface', 'edge', 'vertex'], 'surface');
      out.placement.params.count = Math.max(1, Math.round(num(pl.params.count, 256)));
    }
  }
  if (isObj(raw.emit)) {
    const defs = defaultEmit();
    for (const k of Object.keys(defs)) if (raw.emit[k] !== undefined) out.emit[k] = raw.emit[k];
  }
  if (isObj(raw.uv)) {
    out.uv = {
      texture: str(raw.uv.texture, ''),
      mode: oneOf(raw.uv.mode, UV_MODES, 'static'),
      cols: Math.max(1, Math.round(num(raw.uv.cols, 1))),
      rows: Math.max(1, Math.round(num(raw.uv.rows, 1))),
      fps: Math.max(0, num(raw.uv.fps, 12)),
    };
  }
  out.behaviors = Array.isArray(raw.behaviors)
    ? raw.behaviors.slice(0, MAX_BEHAVIORS).filter(isObj).map(b => ({
      type: str(b.type, 'wave'), on: b.on !== false, params: isObj(b.params) ? { ...b.params } : {},
    }))
    : [];
  out.curves = Array.isArray(raw.curves)
    ? raw.curves.slice(0, MAX_CURVES).filter(isObj).map(c => ({
      target: str(c.target, ''), curve: isObj(c.curve) ? { ...c.curve } : { type: 'const', v: 0 },
    })).filter(c => c.target)
    : [];
  // 属性关键帧轨道：{ 目标: { kf: [[ms, value, easing?]] } }，非法条目直接丢（不静默造轨道）
  out.tracks = normalizeTrackKfs(raw.tracks);
  // 场景上色点：{ pos:[x,y,z], color:'#rrggbb', radius, strength, blend }
  // （颜色必须是合法 hex，否则丢；strength = 影响强度 0..∞，blend = 覆盖(mix)/叠加(add)）
  out.colorPoints = Array.isArray(raw.colorPoints)
    ? raw.colorPoints.slice(0, 16).filter(isObj).filter(cp =>
      Array.isArray(cp.pos) && cp.pos.length >= 3 &&
      /^#[0-9a-fA-F]{6}$/.test(String(cp.color || '')))
      .map(cp => ({
        pos: cp.pos.slice(0, 3).map(Number),
        color: cp.color,
        radius: Math.max(0.001, Number(cp.radius) || 2),
        strength: Math.max(0, num(cp.strength, 1)),
        blend: oneOf(cp.blend, ['mix', 'add'], 'mix'),
      }))
    : [];
  out.offset = Array.isArray(raw.offset) && raw.offset.length >= 3
    ? raw.offset.slice(0, 3).map(Number)
    : [0, 0, 0];
  out.rot = Array.isArray(raw.rot) && raw.rot.length >= 3
    ? raw.rot.slice(0, 3).map(Number)
    : [0, 0, 0];
  return out;
}

export function normalizeEffect(raw, index = 0) {
  if (!isObj(raw)) return defaultEffect(undefined, 'fx' + (index + 1));
  const out = defaultEffect(raw.name, str(raw.id, 'fx' + ((index | 0) + 1)));
  out.start = Math.max(0, num(raw.start, 0));
  // 时长非法（缺失/NaN/<=0）一律回缺省 2000：不要用 max(1, x) 把 0 悄悄变成 1ms 的效果
  const dur = num(raw.duration, 0);
  out.duration = dur > 0 ? dur : 2000;
  out.center = Array.isArray(raw.center) && raw.center.length >= 3
    ? raw.center.slice(0, 3).map(Number)
    : [0, 0, 0];
  // 效果级轨道（中心点动画）：与层轨道同一套归一化
  out.tracks = normalizeTrackKfs(raw.tracks);
  const layers = Array.isArray(raw.layers)
    ? raw.layers.slice(0, MAX_LAYERS).map(normalizeLayer)
    : [defaultEmitterLayer()];
  // 模型不变量「至少一层」：空 layers 补一个缺省发射器层（否则载入后是空预览 + 导出必失败，
  // 而 effect-layers 的删除动作本来也不允许删到 0 层——归一化该与它一致）。
  out.layers = layers.length > 0 ? layers : [defaultEmitterLayer()];
  return out;
}

export function normalizeProject(raw) {
  const src = isObj(raw) ? raw : {};
  const effects = Array.isArray(src.effects) ? src.effects.map(normalizeEffect) : [];
  const timeline = isObj(src.timeline) ? src.timeline : defaultTimeline();
  return {
    effects,
    timeline,
    textures: Array.isArray(src.textures) ? src.textures.slice() : [],
    meshes: Array.isArray(src.meshes) ? src.meshes.slice() : [],
  };
}

// —— 校验：返回结构化问题列表（给面板/导出前置检查用），不抛异常 ——
// level: 'error' 会挡住导出；'warn' 只是提示。
export function validateProject(project) {
  const issues = [];
  const p = isObj(project) ? project : {};
  const effects = Array.isArray(p.effects) ? p.effects : null;
  if (!effects) {
    issues.push({ path: 'effects', code: 'effects-not-array', level: 'error' });
    return issues;
  }
  const seenIds = new Set();
  effects.forEach((fx, i) => {
    const at = 'effects[' + i + ']';
    if (!isObj(fx)) { issues.push({ path: at, code: 'effect-not-object', level: 'error' }); return; }
    if (!str(fx.id, '')) issues.push({ path: at + '.id', code: 'effect-id-missing', level: 'error' });
    else if (seenIds.has(fx.id)) issues.push({ path: at + '.id', code: 'effect-id-duplicate', level: 'error' });
    else seenIds.add(fx.id);
    if (!Number.isFinite(Number(fx.duration)) || Number(fx.duration) <= 0) {
      issues.push({ path: at + '.duration', code: 'effect-duration-invalid', level: 'error' });
    }
    const layers = Array.isArray(fx.layers) ? fx.layers : null;
    if (!layers || layers.length === 0) {
      issues.push({ path: at + '.layers', code: 'effect-has-no-layer', level: 'error' });
      return;
    }
    layers.forEach((ly, j) => {
      const lat = at + '.layers[' + j + ']';
      if (!isObj(ly)) { issues.push({ path: lat, code: 'layer-not-object', level: 'error' }); return; }
      if (!LAYER_KINDS.includes(ly.kind)) {
        issues.push({ path: lat + '.kind', code: 'layer-kind-unknown', level: 'error' });
        return;
      }
      if (ly.kind === 'emitter') {
        if (!PLACEMENT_TYPES.includes(ly.placement && ly.placement.type)) {
          issues.push({ path: lat + '.placement.type', code: 'placement-unknown', level: 'error' });
        } else if (ly.placement.type === 'mesh' && !str(ly.placement.params && ly.placement.params.meshId, '')) {
          // 网格采样本轮未实现：显式标出来，别让一个空 meshId 的效果静默变成空效果
          issues.push({ path: lat + '.placement.params.meshId', code: 'placement-mesh-unimplemented', level: 'error' });
        }
        if (!BLEND_MODES.includes(ly.blend)) {
          issues.push({ path: lat + '.blend', code: 'blend-unknown', level: 'error' });
        }
        // additive 已由容器 bit7 + 播放端专用管线完整支持（播放端 4c095cd），不再提示
        if (isObj(ly.uv) && ly.uv.texture && ly.uv.mode === 'animated' && Number(ly.uv.cols) * Number(ly.uv.rows) <= 1) {
          issues.push({ path: lat + '.uv', code: 'uv-animated-needs-frames', level: 'warn' });
        }
      }
      if (ly.kind === 'script' && !str(ly.source, '')) {
        issues.push({ path: lat + '.source', code: 'script-source-empty', level: 'error' });
      }
    });
  });
  return issues;
}

// 导出前置检查：有没有 error 级问题（warn 不挡）
export function blockingIssues(issues) {
  return (issues || []).filter(i => i.level === 'error');
}
