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
export const PLACEMENTS = ['grid', 'line', 'ring', 'disc', 'sphere', 'cube', 'volume', 'point', 'lattice'];

export const PLACEMENT_PARAMS = {
  grid: {
    cols: { def: 50, min: 1, max: 512, step: 1, int: true },
    rows: { def: 50, min: 1, max: 512, step: 1, int: true },
    spanX: { def: 8, min: 0, max: 256, step: 0.1 },
    spanZ: { def: 8, min: 0, max: 256, step: 0.1 },
  },
  line: {
    count: { def: 32, min: 1, max: 4096, step: 1, int: true, log: true },
    length: { def: 8, min: 0, max: 256, step: 0.1 },
  },
  ring: {
    count: { def: 64, min: 1, max: 4096, step: 1, int: true, log: true },
    radius: { def: 2, min: 0, max: 128, step: 0.05 },
    y: { def: 0, min: -128, max: 128, step: 0.1 },
  },
  disc: {
    count: { def: 128, min: 1, max: 4096, step: 1, int: true, log: true },
    radius: { def: 2, min: 0, max: 128, step: 0.05 },
  },
  sphere: {
    count: { def: 512, min: 1, max: 4096, step: 1, int: true, log: true },
    radius: { def: 2, min: 0, max: 128, step: 0.05 },
    // 球面上的分布方式：
    //   hash   —— 逐点 hash 均匀撒（默认；看起来最「随机」）
    //   spiral —— 黄金角螺旋（Fibonacci 球），点按序号沿球面绕行。
    //             于是「第 i 个点在哪」可预测，能复刻球面螺旋那种有序盘绕。
    place: { def: 'hash', type: 'enum', options: ['hash', 'spiral'] },
    // spiral 的绕行圈数。n 个点绕 turns 圈：i·2π·turns/n。
    // 1 圈是「一本正经的螺旋」；大圈数（如 n/8）会得到原始示例那种密集盘绕。
    turns: { def: 8, min: 1, max: 512, step: 1, int: true },
  },
  // 立方点阵：n×n×n 的规则格点（与 cube 的区别：cube 是内部随机撒点，lattice 是有序栅格）。
  // 「三色立方体」这类靠位置上色、要看出网格结构的效果必须用格点，随机撒点看不出行列。
  lattice: {
    n: { def: 8, min: 2, max: 64, step: 1, int: true },
    size: { def: 4, min: 0, max: 256, step: 0.05 },
  },
  cube: {
    count: { def: 512, min: 1, max: 4096, step: 1, int: true, log: true },
    size: { def: 2, min: 0, max: 128, step: 0.05 },
  },
  volume: {
    count: { def: 512, min: 1, max: 4096, step: 1, int: true, log: true },
    size: { def: 2, min: 0, max: 128, step: 0.05 },
  },
  point: {
    count: { def: 1, min: 1, max: 4096, step: 1, int: true, log: true },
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
  // 上限压到 4096 且标记 log：用户实测「随便一拖就是成百上千」——线性滑块 50000 的
  // 量程对小数值没有手感；面板对 log 参数用三次方映射，低段细腻、高段加速。
  count: { def: 2500, min: 1, max: 4096, step: 1, int: true, log: true },
  scale: { def: 1, min: 0.01, max: 32, step: 0.05 },
  glow: { def: false, type: 'bool' },
  light: { def: 0, min: 0, max: 15, step: 1, int: true },
  life: { def: -1, min: -1, max: 600000, step: 50, int: true },
  seed: { def: 0, min: -2147483648, max: 2147483647, step: 1, int: true },
  // bursts 模式：一批几个粒子、每批间隔多久
  burstCount: { def: 256, min: 1, max: 4096, step: 1, int: true, log: true },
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

// 该排布实际需要发射多少粒子（网格按行列相乘，点阵按边长立方）
export function emitterCount(em) {
  if (em.placement === 'grid') return Math.max(1, em.cols | 0) * Math.max(1, em.rows | 0);
  if (em.placement === 'lattice') {
    const side = Math.max(2, em.n | 0);
    return side * side * side;
  }
  return Math.max(1, em.count | 0);
}

// —— 行为 ——
// 每个行为编译成一句 process 里的循环体。表达式只准用运行时已有的内建。
//
// 原子化设计（用户实测反馈「行为做太多事、又不能叠加，组合空间太小」）：
// - 一个行为只干**一件事**：spin 只转、drift 只平移、gravity 只加向下的加速度、
//   drag 只按帧衰减速度、spray 只给径向初速、clampR 只把位置封顶在球内……
// - 「能做多件事」= 往列表里**叠多个行为**：重力 + 阻力、爆发 + 阻力 + 半径封顶，
//   列表顺序就是执行顺序（见 effect-behaviors.addBehavior，行为可重复添加）。
// 因此 spray 不再自带 damp/maxR、gravity 不再自带 drag，这三个参数独立成行为。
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
      // 原子化瘦身：底色固定 0.5（三个通道的波形相位来源不同：R/G 跟着位置与时间、
      // B 跟着高度），把 base/baseR/G/B 四个参数砍掉。要更深的底色控制就叠 axisColor。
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
  jitter: {
    label: 'bhv.jitter',
    params: {
      speed: { def: 0.6, min: 0, max: 64, step: 0.05 },
    },
  },
  gravity: {
    label: 'bhv.gravity',
    params: {
      // g 参数键与 spectrum/axisColor 的 g（通道 G）共用——标签必须按行为区分
      g: { def: -9.8, min: -256, max: 256, step: 0.1, label: 'bhv.gravity.g' },
    },
  },
  drag: {
    label: 'bhv.drag',
    params: {
      // 每秒衰减比例：velocity *= max(0, 1 − factor·dt/1000)。要与重力叠加时，
      // 把 drag 排在 gravity 后面（列表顺序 = 执行顺序）。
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
  clampR: {
    label: 'bhv.clampR',
    params: {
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
  // 按位置上色：颜色 = bias + gain · 各轴归一化位置（0..1 占比）。
  // 与 spectrum 的分工：spectrum 是**随时间**振荡（整团一起变色），
  // axisColor 是**随空间**变化（同一时刻不同位置不同色），三色立方体那种要后者。
  // r/g/b 是「该轴影响该通道的比重」，默认 1；想让某轴只影响一个通道就调这里。
  axisColor: {
    label: 'bhv.axisColor',
    params: {
      r: { def: 1, min: 0, max: 4, step: 0.05 },
      g: { def: 1, min: 0, max: 4, step: 0.05 },
      b: { def: 1, min: 0, max: 4, step: 0.05 },
      bias: { def: 0.6, min: 0, max: 1, step: 0.02 },
      gain: { def: 0.35, min: 0, max: 4, step: 0.02 },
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
