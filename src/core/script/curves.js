// 时序曲线：参数随时间变化。
//
// 为什么需要它：发射器参数写死就只能是静态效果。好看的粒子特效几乎都靠
// 「参数随时间变」——爆炸的力度先大后小、护盾的半径呼吸、颜色的渐变。
//
// 与预设（presets.js）的分工：预设是**形状/颜色后处理**的代码生成；曲线是
// **参数取值**的时间函数，编译出来是一段表达式，直接嵌进行为里。
//
// 编译产物只用播放端已有内建：四则运算 + 比较 + 三元，必要时用 sin 做周期。

// —— 数据模型 ——
// { type:'const', v }            常量（曲线系统里的退化形态）
// { type:'keys', keys:[[t,v,easing?],…] } 关键帧插值（easing 缺省 = 线性；-1 = 阶跃保持）
// { type:'smooth', keys:[[t,v],…] } 关键帧平滑插值（smoothstep）
// { type:'sine', base, amp, periodMs, phase } 正弦
export const CURVE_TYPES = ['const', 'keys', 'smooth', 'sine'];

import { EASINGS, EASING_NONE } from '../constants.js';
import { cubicBezier } from './easing.js';

export function isCurve(x) {
  return !!x && typeof x === 'object' && CURVE_TYPES.includes(x.type);
}

// 参数取值：既可能是数字，也可能是曲线对象
export function curveValue(x) {
  return isCurve(x) ? x : { type: 'const', v: Number(x) || 0 };
}

export function defaultCurve(type = 'const') {
  if (type === 'keys' || type === 'smooth') return { type, keys: [[0, 0], [1000, 1]] };
  if (type === 'sine') return { type, base: 0, amp: 1, periodMs: 1000, phase: 0 };
  return { type: 'const', v: 0 };
}

/**
 * 曲线「看起来有多长」（毫秒）：关键帧曲线取最后一个关键帧的时刻，正弦取一个周期。
 *
 * 给编辑器当横轴用——曲线本身不带时长（时长属于函数对象/动画），所以这里只回答
 * 「至少要把轴画到多长才看得全」。返回值一定 > 0，调用方可以直接拿去做分母。
 */
export function curveDurationOf(raw) {
  const c = coerceCurve(raw);
  if (c.type === 'const') return 1000;
  if (c.type === 'sine') return Math.max(1, c.periodMs);
  const last = c.keys[c.keys.length - 1];
  return Math.max(1, last ? last[0] : 1000);
}

// 钳制并排序关键帧：时间必须是非负有限数、严格递增；至少保留两个（否则退化成常量）。
// 第三位 easing 原样保留（undefined = 线性，见 compileCurve）。
export function coerceCurve(raw) {
  const type = isCurve(raw) ? raw.type : 'const';
  if (type === 'const') return { type: 'const', v: numOr(raw.v, 0) };
  if (type === 'sine') {
    return {
      type: 'sine',
      base: numOr(raw.base, 0),
      amp: numOr(raw.amp, 1),
      periodMs: Math.max(1, numOr(raw.periodMs, 1000)),
      phase: numOr(raw.phase, 0),
    };
  }
  const keys = (Array.isArray(raw.keys) ? raw.keys : [])
    .filter(k => Array.isArray(k) && k.length >= 2)
    .map(k => [Math.max(0, numOr(k[0], 0)), numOr(k[1], 0), k[2]])
    .sort((a, b) => a[0] - b[0]);
  // 时间去重（同刻只留最后一个）
  const dedup = [];
  for (const k of keys) {
    if (dedup.length && dedup[dedup.length - 1][0] === k[0]) dedup[dedup.length - 1] = k;
    else dedup.push(k);
  }
  if (dedup.length < 2) {
    const v = dedup.length ? dedup[0][1] : 0;
    return { type: 'const', v };
  }
  return { type, keys: dedup };
}

function numOr(v, def) {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

/**
 * 数值字面量的紧凑写法（与 emit-compile 的 F 同规则）
 */
function F(v) {
  if (!Number.isFinite(v)) return '0';
  if (Number.isInteger(v)) return String(v);
  return String(Number(v.toFixed(4)));
}

/**
 * 把曲线编译成一段**表达式字符串**（求值得到随时间变化的数值）。
 *
 * `timeExpr` 由调用方给：生成程序的 `process` 里用 `this.time`。
 * 关键帧曲线展开成嵌套三元；段内归一化参数按 1000 缩放（毫秒），
 * 于是 `t/1000` 只写一次、每段复用。
 *
 * 段缓动：key 第三位 easing（EASINGS 下标 / 自定义贝塞尔 / EASING_NONE = 阶跃保持；
 * 缺省 = 线性）。非线性的缓动展开成 33 样本查表 + 线性插值——
 * 生成程序里没有求解贝塞尔的循环，查表只用 floor/min/四则（两端内建都有），
 * 且编辑器预览与游戏跑的是同一段程序，逐位一致。
 *
 * @param {object} raw 曲线或数字
 * @param {string} timeExpr 取时间的表达式
 * @param {string|null} [tVar] 若给定（非 null），则在前面用该变量承接 `timeExpr/1000`（避免重复长表达式）；
 *   null = 时间表达式内联进三元
 * @param {(base:string)=>string} [nameFor] 生成 LUT 变量名（调用方保证唯一，缺省 '__lut'）
 * @returns {{pre:string[], expr:string}}
 */
export function compileCurve(raw, timeExpr = 'this.time', tVar = 'tt', nameFor = null) {
  const c = coerceCurve(raw);
  let lutSeq = 0;
  // 曲线内部几种缓动就几个变量：base、base2、base3…（名字由调用方的命名器保证唯一）
  const unique = () => {
    const base = nameFor ? nameFor('__lut') : '__lut';
    const seq = lutSeq++;
    return seq === 0 ? base : base + (seq + 1);
  };
  if (c.type === 'const') return { pre: [], expr: F(c.v) };

  if (c.type === 'sine') {
    // base + amp · sin(2π·(t/period + phase))
    const phase = Number.isFinite(c.phase) ? c.phase : 0;
    return {
      pre: [],
      expr: `${F(c.base)} + ${F(c.amp)} * sin(6.2831853 * (${timeExpr} / ${F(c.periodMs)} + ${F(phase)}))`,
    };
  }

  const keys = c.keys;
  const pre = tVar ? [`let ${tVar} = ${timeExpr} / 1000`] : [];
  const t = tVar || `(${timeExpr} / 1000)`;
  const n = keys.length;
  // 关键帧时刻统一换成秒，与 t 同量纲（否则每段都要写一遍 /1000）
  const tt = keys.map(k => k[0] / 1000);

  // 缓动 → 查表变量名（同一种缓动只发一张表）
  const luts = new Map();
  const lutOf = (easing) => {
    const key = Array.isArray(easing) ? easing.join(',') : String(easing);
    if (luts.has(key)) return luts.get(key);
    const name = unique('__lut');
    const p = Array.isArray(easing) ? easing.slice(0, 4) : (EASINGS[easing] || EASINGS[0]).slice(1);
    const N = 32;
    const vals = [];
    for (let i = 0; i <= N; i++) vals.push(F(cubicBezier(i / N, p[0], p[1], p[2], p[3])));
    pre.push(`let ${name} = [${vals.join(',')}]`);
    luts.set(key, name);
    return name;
  };

  // 由后往前套三元，得到「区间内插值、超出端点取端点值」；段的缓动看**右端点** key 的 easing
  // （与 varKfValue 一致：b[2] 控制 a→b 段的形状）
  let expr = F(keys[n - 1][1]);
  for (let i = n - 2; i >= 0; i--) {
    const [t0, v0] = keys[i];
    const [t1, v1] = keys[i + 1];
    const easing = keys[i + 1][2];
    const span = (t1 - t0) / 1000;
    let local = span > 0 ? `((${t} - ${F(tt[i])}) / ${F(span)})` : '0';
    if (easing === EASING_NONE) {
      local = '0';   // 阶跃保持：段内恒取左端点值
    } else {
      const p = Array.isArray(easing) ? easing.slice(0, 4) : (EASINGS[easing] || EASINGS[0]).slice(1);
      const linear = p[0] === p[1] && p[2] === p[3];
      if (!linear && !(easing === undefined || easing === 0)) {
        const lut = lutOf(easing);
        const idx = `min(31, floor(${local} * 32))`;
        local = `(${lut}[${idx}] + (${lut}[${idx} + 1] - ${lut}[${idx}]) * (${local} * 32 - floor(${local} * 32)))`;
      }
      if (c.type === 'smooth') local = `(${local} * ${local} * (3 - 2 * ${local}))`;
    }
    const seg = `${F(v0)} + (${F(v1)} - ${F(v0)}) * ${local}`;
    expr = `${t} < ${F(tt[i + 1])} ? ${seg} : (${expr})`;
  }
  // 第一段之前取首值
  expr = `${t} < ${F(tt[0])} ? ${F(keys[0][1])} : (${expr})`;
  return { pre, expr };
}

/**
 * 曲线在某时刻的取值（编辑器侧求值，用于面板回显与预览）。
 * 必须与 compileCurve 的语义一致——这是「所见即所得」的前提，测试会逐点对账。
 */
export function curveValueAt(raw, ms) {
  // 裸数字也走一遍 curveValue：面板上「常量」和「曲线」是同一个输入框，两种写法都会进来
  const c = coerceCurve(curveValue(raw));
  if (c.type === 'const') return c.v;
  if (c.type === 'sine') {
    // phase 缺省兜底：coerceCurve 会补，但从别处直接构造曲线对象时不会，
    // ms/periodMs + undefined → NaN（踩过）
    const phase = Number.isFinite(c.phase) ? c.phase : 0;
    return c.base + c.amp * Math.sin(2 * Math.PI * (ms / c.periodMs + phase));
  }
  const keys = c.keys;
  if (ms <= keys[0][0]) return keys[0][1];
  const last = keys[keys.length - 1];
  if (ms >= last[0]) return last[1];
  for (let i = 0; i < keys.length - 1; i++) {
    const [t0, v0] = keys[i];
    const [t1, v1] = keys[i + 1];
    if (ms >= t0 && ms <= t1) {
      const span = t1 - t0;
      let u = span > 0 ? (ms - t0) / span : 0;
      if (c.type === 'smooth') u = u * u * (3 - 2 * u);
      return v0 + (v1 - v0) * u;
    }
  }
  return last[1];
}
