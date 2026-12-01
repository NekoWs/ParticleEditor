// 发射器与行为：可视化特效的参数定义与代码生成。形状给点、发射器决定初始状态、行为决定逐帧变化，
// 全部编译成同一份 pdraw 脚本（setup 里 spawn、process 里逐帧改）。硬性规定：表达式只用播放端内建（sin/cos/floor/abs/min/max/sqrt、四则与 this.time），不引入 random()。

import { coerceCurve, isCurve } from './curves.js';
import { MAX_LIGHT_INTENSITY } from './particle-light.js';
import { EASINGS } from '../state/constants.js';

// 参数模式：每个参数 { def, min, max, step, int?, type }；面板按它生成控件，校验按它钳制。
export const PLACEMENTS = ['grid', 'line', 'ring', 'disc', 'sphere', 'ball', 'cube', 'volume', 'point', 'lattice'];

// 单个发射器的粒子数上限（所有排布共用；预览/运行时上限也取它，见 effect-preview 与 preview-runtime）。
export const EMITTER_COUNT_MAX = 100000;

export const PLACEMENT_PARAMS = {
  grid: {
    // 上限 316×316≈10 万：与 count 的粒子数上限对齐
    cols: { def: 50, min: 1, max: 316, step: 1, int: true },
    rows: { def: 50, min: 1, max: 316, step: 1, int: true },
    spanX: { def: 8, min: 0, max: 256, step: 0.1 },
    spanZ: { def: 8, min: 0, max: 256, step: 0.1 },
  },
  line: {
    count: { def: 32, min: 1, max: EMITTER_COUNT_MAX, step: 1, int: true, log: true },
    length: { def: 8, min: 0, max: 256, step: 0.1 },
  },
  ring: {
    count: { def: 64, min: 1, max: EMITTER_COUNT_MAX, step: 1, int: true, log: true },
    radius: { def: 2, min: 0, max: 128, step: 0.05 },
    y: { def: 0, min: -128, max: 128, step: 0.1 },
  },
  disc: {
    count: { def: 128, min: 1, max: EMITTER_COUNT_MAX, step: 1, int: true, log: true },
    radius: { def: 2, min: 0, max: 128, step: 0.05 },
  },
  sphere: {
    count: { def: 512, min: 1, max: EMITTER_COUNT_MAX, step: 1, int: true, log: true },
    radius: { def: 2, min: 0, max: 128, step: 0.05 },
    // 球面分布：hash = 逐点 hash 均匀撒（默认）；spiral = 黄金角螺旋（Fibonacci 球），
    // 点按序号沿球面绕行，「第 i 个点在哪」可预测。
    place: { def: 'hash', type: 'enum', options: ['hash', 'spiral'] },
    // spiral 绕行圈数：i·2π·turns/n。1 圈是普通螺旋，大圈数（如 n/8）得密集盘绕。
    turns: { def: 8, min: 1, max: 512, step: 1, int: true },
  },
  // 实心球体（与球面的 sphere 相对）：方向均匀、半径按 cbrt 补偿（体积内均匀，不堆球心）。
  ball: {
    count: { def: 512, min: 1, max: EMITTER_COUNT_MAX, step: 1, int: true, log: true },
    radius: { def: 2, min: 0, max: 128, step: 0.05 },
  },
  // 立方点阵：n×n×n 规则格点（cube 是随机撒点）。靠位置上色、要看出网格结构的效果必须用格点。
  // 三轴间距独立：sizeX/sizeY/sizeZ 各管各的。
  lattice: {
    // 上限 46³≈9.7 万：与 count 的粒子数上限对齐
    n: { def: 8, min: 2, max: 46, step: 1, int: true },
    sizeX: { def: 4, min: 0, max: 256, step: 0.05 },
    sizeY: { def: 4, min: 0, max: 256, step: 0.05 },
    sizeZ: { def: 4, min: 0, max: 256, step: 0.05 },
  },
  cube: {
    count: { def: 512, min: 1, max: EMITTER_COUNT_MAX, step: 1, int: true, log: true },
    size: { def: 2, min: 0, max: 128, step: 0.05 },
  },
  volume: {
    count: { def: 512, min: 1, max: EMITTER_COUNT_MAX, step: 1, int: true, log: true },
    size: { def: 2, min: 0, max: 128, step: 0.05 },
  },
  point: {
    count: { def: 1, min: 1, max: EMITTER_COUNT_MAX, step: 1, int: true, log: true },
  },
};

// 发射器按排布顺序生成。staggerTicks 控制出生间隔，数量轨道控制已生成粒子的显隐。
export const EMIT_MODES = ['all'];

// —— 发射参数（所有排布共用） ——
export const EMITTER_PARAMS = {
  mode: { def: 'all', type: 'enum', options: EMIT_MODES },
  // 上限 EMITTER_COUNT_MAX 且标记 log：面板对 log 参数用三次方映射（线性量程对小数值没手感）。
  count: { def: 2500, min: 1, max: EMITTER_COUNT_MAX, step: 1, int: true, log: true },
  // 倍率类滑块统一 -5..5：过大的值在预览里没有意义。
  scale: { def: 1, min: -5, max: 5, step: 0.05 },
  glow: { def: false, type: 'bool' },
  light: { def: 0, min: 0, max: 15, step: 1, int: true },
  lightIntensity: { def: 1, min: 0, max: MAX_LIGHT_INTENSITY, step: 0.05 },
  staggerTicks: { def: 0, min: 0, max: 2147483646, step: 1, int: true },
  enterStyle: { def: 'none', type: 'enum', options: ['none', 'fade', 'grow', 'fade_grow'] },
  enterTicks: { def: 8, min: 1, max: 2147483647, step: 1, int: true },
  enterEase: { def: 'ease_out_quad', type: 'enum', options: ['none', ...EASINGS.map(([name]) => name.toLowerCase())] },
  exitTicks: { def: 0, min: 0, max: 2147483647, step: 1, int: true },
  // 寿命：-1 = 无限。面板按秒显示（三位小数），滑块上限 = 当前效果的持续时间。
  life: { def: -1, min: -1, max: 600000, step: 50, int: true },
  seed: { def: 0, min: -2147483648, max: 2147483647, step: 1, int: true },
  // 逐粒子随机（同样的种子给同样的结果，用 hash 而不是 random）
  scaleJitter: { def: 0, min: 0, max: 1, step: 0.02 },
  lifeJitter: { def: 0, min: 0, max: 1, step: 0.02 },
  speed: { def: 0, min: 0, max: 256, step: 0.1 },
  speedJitter: { def: 0, min: 0, max: 1, step: 0.02 },
  // 初始位置随机偏移半径（球面/立方体排布用；0 = 严格贴合形状）
  jitter: { def: 0, min: 0, max: 64, step: 0.05 },
};

export function defaultEmitter(placement = 'grid') {
  const out = { placement, ...pickDefaults(EMITTER_PARAMS) };
  for (const [k, v] of Object.entries(pickDefaults(PLACEMENT_PARAMS[placement] || {}))) out[k] = v;
  return out;
}

function pickDefaults(defs) {
  const out = {};
  for (const [k, d] of Object.entries(defs)) out[k] = d.def;
  return out;
}

// 数值参数统一钳制：字面量钳到 [min,max] 并取整；曲线对象透传、只钳制取值
// （否则曲线会被当成 NaN 抹成默认值——踩过）。
function clampNumParam(n, d) {
  if (!Number.isFinite(n)) n = d.def;
  if (d.int) n = Math.round(n);
  if (d.min != null) n = Math.max(d.min, n);
  if (d.max != null) n = Math.min(d.max, n);
  return n;
}
function coerceNumParam(value, d) {
  if (isCurve(value)) {
    const c = coerceCurve(value);
    const clamp = (v) => clampNumParam(Number(v), d);
    if (c.type === 'sine') {
      return { type: 'sine', base: clamp(c.base), amp: clamp(c.amp), periodMs: c.periodMs, phase: c.phase };
    }
    return { type: c.type, v: c.v, keys: c.keys ? c.keys.map(([t, v]) => [t, clamp(v)]) : undefined };
  }
  return clampNumParam(Number(value), d);
}

// 钳制并取整（与图元参数同一套规则）；曲线参数透传给 coerceNumParam 处理取值
export function coerceEmitter(raw) {
  const placement = PLACEMENTS.includes(raw && raw.placement) ? raw.placement : 'grid';
  const defs = { ...EMITTER_PARAMS, ...(PLACEMENT_PARAMS[placement] || {}) };
  const out = { placement };
  for (const [k, d] of Object.entries(defs)) {
    const v = raw && raw[k] !== undefined ? raw[k] : d.def;
    if (d.type === 'bool') { out[k] = !!v; continue; }
    if (d.type === 'enum') { out[k] = d.options.includes(v) ? v : d.def; continue; }
    out[k] = coerceNumParam(v, d);
  }
  return out;
}

// 该排布实际需要发射多少粒子（网格按行列相乘，点阵按边长立方）
export function emitterCount(em) {
  if (em.placement === 'grid') return Math.max(1, em.cols | 0) * Math.max(1, em.rows | 0);
  if (em.placement === 'lattice') {
    const side = Math.max(2, em.n | 0);
    return side * side * side;
  }
  return Math.max(1, em.count | 0);
}

// 行为：每个编译成一句 process 循环体语句。表达式只准用运行时已有的内建。
export const BEHAVIORS = {
  wave: {
    label: 'bhv.wave',
    params: {
      axis: { def: 'y', type: 'enum', options: ['x', 'y', 'z'] },
      amp: { def: 1.2, min: -64, max: 64, step: 0.05 },
      freq: { def: 4, min: 0, max: 64, step: 0.1 },
      speed: { def: 1, min: -32, max: 32, step: 0.05 },
    },
  },
  spin: {
    label: 'bhv.spin',
    params: {
      axis: { def: 'y', type: 'enum', options: ['x', 'y', 'z'] },
      speed: { def: 90, min: -3600, max: 3600, step: 5 },
    },
  },
  gravity: {
    label: 'bhv.gravity',
    params: {
      // g 参数键与 spectrum 的 g（通道 G）共用——标签必须按行为区分
      g: { def: -9.8, min: -256, max: 256, step: 0.1, label: 'bhv.gravity.g' },
    },
  },
  drag: {
    label: 'bhv.drag',
    params: {
      // 每秒衰减比例：velocity *= max(0, 1 − factor·dt/1000)。要与重力叠加时把 drag 排在 gravity 后（列表顺序 = 执行顺序）。
      factor: { def: 0.6, min: 0, max: 8, step: 0.05 },
    },
  },
  spray: {
    label: 'bhv.spray',
    params: {
      speed: { def: 8, min: 0, max: 256, step: 0.1 },
      spread: { def: 0.25, min: 0, max: 2, step: 0.02 },
    },
  },
  spectrum: {
    label: 'bhv.spectrum',
    params: {
      // 底色分通道：R/G 跟位置与时间、B 跟高度，节奏不同，底色自然分开。
      baseR: { def: 0.5, min: 0, max: 1, step: 0.02 },
      baseG: { def: 0.5, min: 0, max: 1, step: 0.02 },
      baseB: { def: 0.7, min: 0, max: 1, step: 0.02 },
      r: { def: 0.5, min: 0, max: 1, step: 0.05 },
      g: { def: 0.5, min: 0, max: 1, step: 0.05 },
      b: { def: 0.3, min: 0, max: 1, step: 0.05 },
      // 波形疏密：位置 → 相位的倍率（4 ≈ 每 1/4 个排布宽度一个完整波形）
      spatial: { def: 4, min: 0, max: 64, step: 0.1 },
      // 整体相位偏移（弧度）：用来对齐「第 0 个粒子是什么颜色」
      phase: { def: 0, min: -64, max: 64, step: 0.05 },
      speed: { def: 1, min: -32, max: 32, step: 0.05 },
    },
  },
};

export function defaultBehavior(type) {
  const def = BEHAVIORS[type];
  if (!def) return null;
  const params = {};
  for (const [k, d] of Object.entries(def.params)) params[k] = d.def;
  return { type, params };
}

export function coerceBehavior(raw) {
  const def = BEHAVIORS[raw && raw.type];
  if (!def) return null;
  const params = {};
  for (const [k, d] of Object.entries(def.params)) {
    const v = raw.params && raw.params[k] !== undefined ? raw.params[k] : d.def;
    if (d.type === 'enum') { params[k] = d.options.includes(v) ? v : d.def; continue; }
    params[k] = coerceNumParam(v, d);
  }
  return { type: raw.type, params };
}

// 排布用的坐标（缩到 0..1）：u/v 在 [0,1]，供 process 里的行为引用。
// 写成脚本时用粒子自定义字段 `p.u` / `p.v` 保存（spawn 时算好）。
// 约定：网格 → u 沿 X、v 沿 Z；线 → u 沿 X；环 → u 是角度比例。
export const AXIS_INDEX = { x: 0, y: 1, z: 2 };
