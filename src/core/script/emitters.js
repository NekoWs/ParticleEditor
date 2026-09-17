// 发射器与行为：可视化特效的参数定义与代码生成。
//
// 不写代码就要做出示例工程那种效果，关键是**发射器 + 行为**这两层：
// - 形状给点（图元/排布/网格排布）
// - 发射器决定「生多少、以什么初始状态生」
// - 行为决定「生出来之后每帧怎么走」
//
// 三者都编译成同一份 pdraw 脚本（setup 里 spawn、process 里逐帧改），
// 所以播放端一行都不用改。
//
// 硬约束：表达式的取子集必须落在播放端已有内建里——只用
// sin/cos/floor/abs/min/max/sqrt、四则运算与 this.time，不引入 random()。

import { coerceCurve, isCurve } from './curves.js';

// —— 参数模式 ——
// 每个参数 { def, min, max, step, int?, type }；面板按它生成控件，校验按它钳制。
export const PLACEMENTS = ['grid', 'line', 'ring', 'disc', 'sphere', 'ball', 'cube', 'volume', 'point', 'lattice'];

export const PLACEMENT_PARAMS = {
  grid: {
    // 上限 64×64 = 4096：与 EMITTER_PARAMS.count 的粒子数上限对齐。
    // 更大的行列会把粒子数推到 26 万（512×512），超过运行时的承受范围，
    // 面板却在明晃晃地卖一个必然报错/被截断的参数（踩过）。
    cols: { def: 50, min: 1, max: 64, step: 1, int: true },
    rows: { def: 50, min: 1, max: 64, step: 1, int: true },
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
  // 实心球体（用户实测反馈「排布里再加一个球体」）：与 sphere（球面）相对，
  // 点填满球内——方向均匀、半径按 cbrt 补偿（体积内均匀，不堆球心）。
  ball: {
    count: { def: 512, min: 1, max: 4096, step: 1, int: true, log: true },
    radius: { def: 2, min: 0, max: 128, step: 0.05 },
  },
  // 立方点阵：n×n×n 的规则格点（与 cube 的区别：cube 是内部随机撒点，lattice 是有序栅格）。
  // 「三色立方体」这类靠位置上色、要看出网格结构的效果必须用格点，随机撒点看不出行列。
  // 三轴间距独立（用户实测反馈「无法自定义顶点之间的距离」）：sizeX/sizeY/sizeZ 各管各的。
  lattice: {
    // 上限 16³ = 4096，同上与粒子数上限对齐（64³ = 26 万必然超限）
    n: { def: 8, min: 2, max: 16, step: 1, int: true },
    sizeX: { def: 4, min: 0, max: 256, step: 0.05 },
    sizeY: { def: 4, min: 0, max: 256, step: 0.05 },
    sizeZ: { def: 4, min: 0, max: 256, step: 0.05 },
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
// 用户实测反馈后只留一种：`all` = setup 一次性铺满。
// 「分批爆发」没有过渡动画、与数量关键帧重复；「持续补粒」看不出与一次铺满的差别——
// 两者都删掉，「随时间显示更多粒子」交给 emit.count 的关键帧轨道（编译成 p.ix < count(t) 的
// 逐粒子显隐门控，显示过程曲线完全自由）。
export const EMIT_MODES = ['all'];

// —— 发射参数（所有排布共用） ——
export const EMITTER_PARAMS = {
  mode: { def: 'all', type: 'enum', options: EMIT_MODES },
  // 上限压到 4096 且标记 log：用户实测「随便一拖就是成百上千」——线性滑块 50000 的
  // 量程对小数值没有手感；面板对 log 参数用三次方映射，低段细腻、高段加速。
  count: { def: 2500, min: 1, max: 4096, step: 1, int: true, log: true },
  // 倍率类滑块统一 -5..5（用户实测：过大的值在预览里没有意义）
  scale: { def: 1, min: -5, max: 5, step: 0.05 },
  glow: { def: false, type: 'bool' },
  light: { def: 0, min: 0, max: 15, step: 1, int: true },
  // 寿命：-1 = 无限。面板按秒显示（三位小数），滑块上限 = 当前效果的持续时间。
  life: { def: -1, min: -1, max: 600000, step: 50, int: true },
  seed: { def: 0, min: -2147483648, max: 2147483647, step: 1, int: true },
  // 逐粒子随机（确定性，用 hash 而不是 random）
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
// 行为集收敛（用户实测第二轮反馈）：
// - 时间性的东西不属于行为：漂移/呼吸/亮度衰减删掉——由**属性关键帧轨道**接管
//   （位移 = offset 轨道、呼吸 = 大小关键帧 + 循环生成器、淡出 = 透明度关键帧）。
// - 径向迸发与随机抖动观感几乎一致 → 抖动删除，只留 spray。
// - 半径封顶视觉像「圆被截掉一块」→ 删除；阻尼没调好就飞走的问题由用户自己调 drag。
// - 按位置上色改为**场景上色点**（layer.colorPoints，不是行为）。
// - 谱色可控属性太少 → 把 baseR/G/B 三个底色参数加回来。
// 剩下 6 种：wave/spin/gravity/drag/spray/spectrum。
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
  spectrum: {
    label: 'bhv.spectrum',
    params: {
      // 底色分通道（用户反馈「可控属性太少」后加回）：三个通道的节奏不同
      // （R/G 跟着位置与时间走、B 跟着高度走），底色自然也该分开。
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

// 排布用的归一化坐标：u/v 在 [0,1]，供 process 里的行为引用。
// 写成脚本时用粒子自定义字段 `p.u` / `p.v` 保存（spawn 时算好）。
// 约定：网格 → u 沿 X、v 沿 Z；线 → u 沿 X；环 → u 是角度比例。
export const AXIS_INDEX = { x: 0, y: 1, z: 2 };
