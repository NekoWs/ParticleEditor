// 效果创作模型（v19）：工程 = effects[]；效果 = layers[]；层 = 参数化发射器或脚本层。
// 纯数据层：缺省值/规整/校验，不碰 DOM/state/编译；旧版工程（<19）一律拒绝，不做迁移。

import { validRenderOptions } from '../state/particle-render-options.js';
import { EMITTER_PARAMS, PLACEMENTS as BASE_PLACEMENTS, PLACEMENT_PARAMS } from '../script/emitters.js';

// 工程格式版本：19 起使用 effects/layers 模型。读旧版（<19）一律拒绝，不做迁移。
export const PROJECT_VERSION = 20;

export const LAYER_KINDS = ['emitter', 'script'];

// 网格采样后使用 pointset，mesh 用于读取已有工程对内嵌网格的引用。
export const PLACEMENT_TYPES = [...BASE_PLACEMENTS, 'pointset', 'mesh'];

export const UV_MODES = ['static', 'fill', 'animated'];

// 混合模式：只登记取值；字段编码与播放端一起定（见 effect-export）。
export const BLEND_MODES = ['normal', 'additive'];

// 一层最多挂多少行为/曲线：防止工程里出现离谱数据把面板拖死。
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

// 发射参数 + 观感字段。size/color 不在 emitters.js 参数表（旧粒子颜色/大小走轨道），
// 效果层要能独立描述观感，故在此登记；导出映射不上要显式报错（硬规则 7）。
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

function normalizeLayerUv(uv) {
  const result = {
    texture: str(uv.texture, ''), mode: oneOf(uv.mode, UV_MODES, 'static'),
    cols: Math.max(1, Math.round(num(uv.cols, 1))), rows: Math.max(1, Math.round(num(uv.rows, 1))),
    fps: Math.max(0, num(uv.fps, 12)),
  };
  for (const key of ['texSize', 'uvStart', 'uvSize', 'uvStep', 'uvStartExpr', 'uvSizeExpr', 'uvStepExpr']) {
    if (Array.isArray(uv[key])) result[key] = uv[key].slice(0, 2);
  }
  for (const key of ['maxFrame', 'loop', 'fpsExpr', 'maxFrameExpr']) {
    if (uv[key] != null) result[key] = uv[key];
  }
  return result;
}

// 老工程只存图集行列；有像素字段时以 UV 面板的设置为准，零步长也是有效设置。
export function legacyAtlasCell(uv, width, height) {
  if (uv?.mode !== 'animated' || uv.uvStep || !(uv.cols > 1 || uv.rows > 1)) return null;
  return [Math.max(1, Math.floor(width / (uv.cols || 1))), Math.max(1, Math.floor(height / (uv.rows || 1)))];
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
    // 属性关键帧轨道：{ [目标]: { kf: [[ms, value, easing?], …] } }
    tracks: {},
    // 场景上色点：{ pos:[x,y,z], color:'#rrggbb', radius, strength, blend }[]
    colorPoints: [],
    // 层位移（pos.x/y/z 轨道与视口移动工具写它）
    pos: [0, 0, 0],
    // 层整体旋转（绕层中心，度）：rot.x/y/z 轨道与视口旋转工具写它
    rot: [0, 0, 0],
  };
}

export function defaultScriptLayer(name = '脚本') {
  // blend 与发射器层同款：脚本层导出的函数对象同样走容器 bit7 加法管线（播放端已支持）
  // vars = [{ name, base }]：关键帧不在变量上，而是挂在层轨道 tracks['vars.<name>']（与发射器参数同规则）
  return { kind: 'script', name: str(name, '脚本'), enabled: true, blend: 'normal', source: '', vars: [], tracks: {}, rot: [0, 0, 0] };
}

// 效果：时间轴上就是一个块（start/duration，单位毫秒，与时间轴同一套）。
// center = 整体位移（移动工具/面板改它；导出映射成函数对象的 center，播放端原位渲染）。
// tracks = 效果级关键帧轨道（当前只有 center.x/y/z：中心点动画）。
export function defaultEffect(name = '效果', id = 'fx1') {
  return { id: str(id, 'fx1'), name: str(name, '效果'), start: 0, duration: 2000, center: [0, 0, 0], tracks: {}, layers: [defaultEmitterLayer()] };
}

export function defaultTimeline() {
  // 效果块信息都在 effects[] 里（start/duration），blocks 留给时间轴扩展数据
  return { blocks: [] };
}

export function defaultProject() {
  return { effects: [], timeline: defaultTimeline(), textures: [], meshes: [] };
}

// —— 规整：把任意输入收成合法结构（缺字段补缺省、类型不对就回退），不抛异常 ——

// 关键帧轨道规整（层轨道与效果级 center 轨道共用）：非法条目直接丢（不悄悄造轨道）；
// kf 元组 [ms, value, easing?]，easing 原样保留（缺省 undefined = 线性）。
// 按时间**排序**：求值路径（varKfValue）假设 kf 有序，编译路径（trackToCurve）会自己排，
// 载入乱序 kf 的工程时两条路会给出不同的值——排序统一放在这里，一处规整、处处一致。
export function normalizeTrackKfs(rawTracks) {
  return isObj(rawTracks)
    ? Object.fromEntries(Object.entries(rawTracks)
      .filter(([k, tr]) => k && isObj(tr) && Array.isArray(tr.kf))
      .map(([k, tr]) => [k, {
        kf: tr.kf.filter(x => Array.isArray(x) && x.length >= 2 && Number.isFinite(Number(x[0])))
          .map(x => [Number(x[0]), x[1], x[2]])
          .sort((a, b) => a[0] - b[0]),
      }])
      // 没帧的轨道直接丢：模型规定「没帧不算有轨」（行/面板都按有帧判定）
      .filter(([, tr]) => tr.kf.length > 0))
    : {};
}

export function normalizeLayer(raw) {
  if (!isObj(raw)) return defaultEmitterLayer();
  if (raw.kind === 'script') {
    const out = defaultScriptLayer(raw.name);
    if (Number.isInteger(raw.seed)) out.seed = raw.seed;
    out.enabled = raw.enabled !== false;
    out.blend = oneOf(raw.blend, BLEND_MODES, 'normal');
    if (raw.renderOptions != null) out.renderOptions = structuredClone(raw.renderOptions);
    if (typeof raw.source === 'string') out.source = raw.source;
    if (Array.isArray(raw.rot) && raw.rot.length >= 3) out.rot = raw.rot.slice(0, 3).map(Number);
    if (raw.spinSpace === 'world') out.spinSpace = 'world';
    if (isObj(raw.uv)) out.uv = normalizeLayerUv(raw.uv);
    // 变量只有名字 + 初始值；旧工程的 expose 字段不再存在（进容器与否由「名字合法」决定）
    out.vars = Array.isArray(raw.vars)
      ? raw.vars.filter(isObj).map(v => ({ name: str(v.name, ''), base: Number(v.base) || 0 }))
      : [];
    // 变量关键帧与发射器参数同规则：挂在层轨道 tracks['vars.<name>'] 上
    out.tracks = normalizeTrackKfs(raw.tracks);
    return out;
  }
  const out = defaultEmitterLayer(raw.name);
  out.enabled = raw.enabled !== false;
  out.blend = oneOf(raw.blend, BLEND_MODES, 'normal');
  if (raw.renderOptions != null) out.renderOptions = structuredClone(raw.renderOptions);
  const pl = isObj(raw.placement) ? raw.placement : {};
  out.placement = defaultPlacement(pl.type);
  if (pl.type === 'pointset' && pl.pointSet !== undefined) out.placement.pointSet = structuredClone(pl.pointSet);
  if (raw.formation !== undefined) out.formation = structuredClone(raw.formation);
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
    if (raw.emit.lightShape !== undefined) {
      out.emit.lightShape = Array.isArray(raw.emit.lightShape) ? raw.emit.lightShape.slice() : raw.emit.lightShape;
    }
  }
  if (isObj(raw.uv)) out.uv = normalizeLayerUv(raw.uv);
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
  // 属性关键帧轨道：{ 目标: { kf: [[ms, value, easing?]] } }，非法条目直接丢（不悄悄造轨道）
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
  out.pos = Array.isArray(raw.pos) && raw.pos.length >= 3
    ? raw.pos.slice(0, 3).map(Number)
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
  // 效果级轨道（中心点动画）：与层轨道同一套规整
  out.tracks = normalizeTrackKfs(raw.tracks);
  const layers = Array.isArray(raw.layers)
    ? raw.layers.slice(0, MAX_LAYERS).map(normalizeLayer)
    : [defaultEmitterLayer()];
  // 模型规定「至少一层」：空 layers 补一个缺省发射器层（否则载入后是空预览 + 导出必失败，
  // 而 effect-layers 的删除动作本来也不允许删到 0 层——规整该与它一致）。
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
      if (!validRenderOptions(ly.renderOptions)) {
        issues.push({ path: lat + '.renderOptions', code: 'render-options-invalid', level: 'error' });
      }
      if (ly.kind === 'emitter') {
        if (!PLACEMENT_TYPES.includes(ly.placement && ly.placement.type)) {
          issues.push({ path: lat + '.placement.type', code: 'placement-unknown', level: 'error' });
        } else if (ly.placement.type === 'mesh' && !str(ly.placement.params && ly.placement.params.meshId, '')) {
          // 无资产引用，无法恢复点集快照。
          issues.push({ path: lat + '.placement.params.meshId', code: 'placement-mesh-unimplemented', level: 'error' });
        }
        if (!BLEND_MODES.includes(ly.blend)) {
          issues.push({ path: lat + '.blend', code: 'blend-unknown', level: 'error' });
        }
      }
      const uv = ly.uv;
      if (uv?.texture && uv.mode === 'animated' && !uv.uvStepExpr?.some(Boolean) &&
          !(uv.uvStep ? uv.uvStep.some(v => v > 0) : uv.cols > 1 || uv.rows > 1)) {
        issues.push({ path: lat + '.uv', code: 'uv-animated-needs-frames', level: 'warn' });
      }
      if (ly.kind === 'script') {
        if (!BLEND_MODES.includes(ly.blend)) {
          issues.push({ path: lat + '.blend', code: 'blend-unknown', level: 'error' });
        }
        if (!str(ly.source, '')) {
          issues.push({ path: lat + '.source', code: 'script-source-empty', level: 'error' });
        }
      }
    });
  });
  return issues;
}

// 导出前置检查：有没有 error 级问题（warn 不挡）
export function blockingIssues(issues) {
  return (issues || []).filter(i => i.level === 'error');
}
