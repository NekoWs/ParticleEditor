// 发射器与行为：可视化特效的参数定义与代码生成（设计依据 docs/editor-v18-design.md §4/§5）。
//
// 不写代码就要做出示例工程那种效果，关键是**发射器 + 行为**这两层：
// - 形状给点（几何体/图元/网格排布）
// - 发射器决定「生多少、以什么初始状态生」
// - 行为决定「生出来之后每帧怎么走」
//
// 三者都编译成同一份 pdraw 脚本（setup 里 spawn、process 里逐帧改），
// 所以播放端一行都不用改。
//
// 硬约束（§6.4）：表达式的取子集必须落在播放端已有内建里——只用
// sin/cos/floor/abs/min/max/sqrt、四则运算与 this.time，不引入 random()。

import { coerceCurve, isCurve } from './curves.js';

// —— 参数模式 ——
// 每个参数 { def, min, max, step, int?, type }；面板按它生成控件，校验按它钳制。
export const PLACEMENTS = ['grid', 'line', 'ring', 'disc', 'sphere', 'cube', 'volume', 'point'];

export const PLACEMENT_PARAMS = {
  grid: {
    cols: { def: 50, min: 1, max: 512, step: 1, int: true },
    rows: { def: 50, min: 1, max: 512, step: 1, int: true },
    spanX: { def: 8, min: 0, max: 256, step: 0.1 },
    spanZ: { def: 8, min: 0, max: 256, step: 0.1 },
  },
  line: {
    count: { def: 32, min: 1, max: 50000, step: 1, int: true },
    length: { def: 8, min: 0, max: 256, step: 0.1 },
  },
  ring: {
    count: { def: 64, min: 1, max: 50000, step: 1, int: true },
    radius: { def: 2, min: 0, max: 128, step: 0.05 },
    y: { def: 0, min: -128, max: 128, step: 0.1 },
  },
  disc: {
    count: { def: 128, min: 1, max: 50000, step: 1, int: true },
    radius: { def: 2, min: 0, max: 128, step: 0.05 },
  },
  sphere: {
    count: { def: 512, min: 1, max: 50000, step: 1, int: true },
    radius: { def: 2, min: 0, max: 128, step: 0.05 },
  },
  cube: {
    count: { def: 512, min: 1, max: 50000, step: 1, int: true },
    size: { def: 2, min: 0, max: 128, step: 0.05 },
  },
  volume: {
    count: { def: 512, min: 1, max: 50000, step: 1, int: true },
    size: { def: 2, min: 0, max: 128, step: 0.05 },
  },
  point: {
    count: { def: 1, min: 1, max: 50000, step: 1, int: true },
  },
};

// —— 发射方式 ——
// `all`     ：setup 一次性铺满（静态网格、波形这类）
// `bursts`  ：tick 里按 `burstMs` 分批爆发（烟花、连击），每批粒子共享同一批心 → 真正的径向迸发
// `spawn`   ：process 里按帧持续补粒（粒子流、灰烬）
export const EMIT_MODES = ['all', 'bursts', 'spawn'];

// —— 发射参数（所有排布共用） ——
export const EMITTER_PARAMS = {
  mode: { def: 'all', type: 'enum', options: EMIT_MODES },
  count: { def: 2500, min: 1, max: 50000, step: 1, int: true },
  scale: { def: 1, min: 0.01, max: 32, step: 0.05 },
  glow: { def: false, type: 'bool' },
  light: { def: 0, min: 0, max: 15, step: 1, int: true },
  life: { def: -1, min: -1, max: 600000, step: 50, int: true },
  seed: { def: 0, min: -2147483648, max: 2147483647, step: 1, int: true },
  // bursts 模式：一批几个粒子、每批间隔多久
  burstCount: { def: 256, min: 1, max: 50000, step: 1, int: true },
  burstMs: { def: 800, min: 1, max: 600000, step: 50, int: true },
  // spawn 模式：每隔多少毫秒补粒（0 = 每帧）
  intervalMs: { def: 0, min: 0, max: 60000, step: 10, int: true },
  // 逐粒子随机（确定性，用 hash 而不是 random——§6.4）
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

// 数值参数的统一钳制：字面量钳到 [min,max] 并取整；**曲线对象要透传**，
// 只钳制它的取值（否则曲线会被当成 NaN 抹成默认值——踩过）。
function coerceNumParam(value, d) {
  if (isCurve(value)) {
    const c = coerceCurve(value);
    const clamp = (v) => {
      let n = Number(v);
      if (!Number.isFinite(n)) n = d.def;
      if (d.int) n = Math.round(n);
      if (d.min != null) n = Math.max(d.min, n);
      if (d.max != null) n = Math.min(d.max, n);
      return n;
    };
    if (c.type === 'sine') {
      return { type: 'sine', base: clamp(c.base), amp: clamp(c.amp), periodMs: c.periodMs, phase: c.phase };
    }
    return { type: c.type, v: c.v, keys: c.keys ? c.keys.map(([t, v]) => [t, clamp(v)]) : undefined };
  }
  let n = Number(value);
  if (!Number.isFinite(n)) n = d.def;
  if (d.int) n = Math.round(n);
  if (d.min != null) n = Math.max(d.min, n);
  if (d.max != null) n = Math.min(d.max, n);
  return n;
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

// 该排布实际需要发射多少粒子（网格按行列相乘）
export function emitterCount(em) {
  if (em.placement === 'grid') return Math.max(1, em.cols | 0) * Math.max(1, em.rows | 0);
  return Math.max(1, em.count | 0);
}

// —— 行为 ——
// 每个行为编译成一句 process 里的循环体。表达式只准用运行时已有的内建。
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
  drift: {
    label: 'bhv.drift',
    params: {
      x: { def: 0, min: -64, max: 64, step: 0.05 },
      y: { def: 0.5, min: -64, max: 64, step: 0.05 },
      z: { def: 0, min: -64, max: 64, step: 0.05 },
    },
  },
  pulse: {
    label: 'bhv.pulse',
    params: {
      amt: { def: 0.3, min: -4, max: 4, step: 0.05 },
      speed: { def: 2, min: -32, max: 32, step: 0.05 },
    },
  },
  spectrum: {
    label: 'bhv.spectrum',
    params: {
      r: { def: 0.5, min: 0, max: 1, step: 0.05 },
      g: { def: 0.5, min: 0, max: 1, step: 0.05 },
      b: { def: 0.7, min: 0, max: 1, step: 0.05 },
      speed: { def: 1, min: -32, max: 32, step: 0.05 },
    },
  },
  jitter: {
    label: 'bhv.jitter',
    params: {
      speed: { def: 0.6, min: 0, max: 64, step: 0.05 },
    },
  },
  gravity: {
    label: 'bhv.gravity',
    params: {
      g: { def: -9.8, min: -256, max: 256, step: 0.1 },
      drag: { def: 0.6, min: 0, max: 8, step: 0.05 },
    },
  },
  spray: {
    label: 'bhv.spray',
    params: {
      speed: { def: 8, min: 0, max: 256, step: 0.1 },
      spread: { def: 0.25, min: 0, max: 2, step: 0.02 },
      damp: { def: 0.8, min: 0, max: 4, step: 0.02 },
      maxR: { def: 32, min: 0, max: 512, step: 0.5 },
    },
  },
  fade: {
    label: 'bhv.fade',
    params: {
      period: { def: 2400, min: 1, max: 600000, step: 50 },
      floor: { def: 0, min: 0, max: 0.95, step: 0.01 },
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

// 排布用的归一化坐标：u/v 在 [0,1]，供 process 里的行为引用。
// 写成脚本时用粒子自定义字段 `p.u` / `p.v` 保存（spawn 时算好）。
// 约定：网格 → u 沿 X、v 沿 Z；线 → u 沿 X；环 → u 是角度比例。
export const AXIS_INDEX = { x: 0, y: 1, z: 2 };
