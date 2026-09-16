// 曲线预设（阶段 3）：把「先慢后快」「呼吸起伏」这类常用时序曲线做成一键可选的东西。
//
// 设计要点（都是踩过或预判过的坑）：
// - 预设是**相对当前数值**生成的：渐强曲线以用户当前调的值为终点，而不是把值覆盖成
//   预设写死的目标——不然选个预设会把用户刚调好的参数抹掉。
// - 曲线只能挂在**行为参数**上（编译链唯一认曲线的入口），所以本模块只在行为参数上被使用。
// - 「取消曲线」必须能把曲线塌回一个数字（面板的✕按钮用），规则见 curveToNumber。

import { isCurve, compileCurve } from '../script/curves.js';

export const CURVE_PRESETS = [
  {
    id: 'rampUp', nameKey: 'eff.curve.rampUp', descKey: 'eff.curve.rampUp.desc',
    make(value, def, opts = {}) {
      const v = num(value, def);
      const ms = opts.ms || 1000;
      return { type: 'keys', keys: [[0, r(v * 0.2)], [Math.round(ms * 0.4), r(v * 0.5)], [ms, r(v)]] };
    },
  },
  {
    id: 'rampDown', nameKey: 'eff.curve.rampDown', descKey: 'eff.curve.rampDown.desc',
    make(value, def, opts = {}) {
      const v = num(value, def);
      const ms = opts.ms || 1000;
      return { type: 'keys', keys: [[0, r(v)], [Math.round(ms * 0.6), r(v * 0.5)], [ms, r(v * 0.2)]] };
    },
  },
  {
    id: 'sineSoft', nameKey: 'eff.curve.sineSoft', descKey: 'eff.curve.sineSoft.desc',
    make(value, def, opts = {}) {
      const v = num(value, def);
      return { type: 'sine', base: r(v), amp: r(Math.abs(v) * 0.3), periodMs: opts.periodMs || 2000, phase: 0 };
    },
  },
  {
    id: 'flicker', nameKey: 'eff.curve.flicker', descKey: 'eff.curve.flicker.desc',
    make(value, def, opts = {}) {
      const v = num(value, def);
      const ms = opts.ms || 1200;
      return {
        type: 'keys',
        keys: [
          [0, r(v)], [Math.round(ms * 0.16), r(v * 0.3)], [Math.round(ms * 0.3), r(v)],
          [Math.round(ms * 0.5), r(v * 0.5)], [Math.round(ms * 0.66), r(v)],
          [Math.round(ms * 0.83), r(v * 0.4)], [ms, r(v)],
        ],
      };
    },
  },
];

const num = (v, def) => {
  const n = Number(v);
  if (Number.isFinite(n)) return n;
  const d = Number(def && def.def);
  return Number.isFinite(d) ? d : 1;
};
const r = (v) => Math.round(v * 1000) / 1000;

export function findCurvePreset(id) {
  return CURVE_PRESETS.find(p => p.id === id) || null;
}

/**
 * 给一个行为参数挂上预设曲线（就地写回 behavior.params[key]）。
 * @returns {{ok:boolean, curve?:object, error?:string}}
 */
export function applyCurvePreset(behavior, paramKey, presetId, def, opts = {}) {
  const preset = findCurvePreset(presetId);
  if (!preset) return { ok: false, error: '没有这个曲线预设：' + presetId };
  if (!behavior || !behavior.params) return { ok: false, error: '行为不可用' };
  if (!(paramKey in behavior.params)) return { ok: false, error: '行为没有这个参数：' + paramKey };
  // 参数当前已是曲线时，先塌回数字再作为新基准——链式换预设不该把用户的数值弄丢
  // （直接拿曲线对象当 Number 用会变 NaN，回退到 def.def，用户刚调的值就没了）。
  const current = curveToNumber(behavior.params[paramKey], num(behavior.params[paramKey], def));
  const curve = preset.make(current, def, opts);
  behavior.params[paramKey] = curve;
  return { ok: true, curve };
}

/** 曲线塌回一个数字（✕ 取消曲线用）：keys 取末值、sine 取 base、smooth 取 to、const 取 v。 */
export function curveToNumber(curve, fallback) {
  const fb = Number(fallback);
  const f = Number.isFinite(fb) ? fb : 0;
  if (!isCurve(curve)) return f;
  if (curve.type === 'const') return Number.isFinite(Number(curve.v)) ? Number(curve.v) : f;
  if (curve.type === 'sine') return Number.isFinite(Number(curve.base)) ? Number(curve.base) : f;
  if (curve.type === 'smooth') return Number.isFinite(Number(curve.to)) ? Number(curve.to) : f;
  if (curve.type === 'keys' && Array.isArray(curve.keys) && curve.keys.length > 0) {
    const last = curve.keys[curve.keys.length - 1];
    return Number.isFinite(Number(last[1])) ? Number(last[1]) : f;
  }
  return f;
}

/** 面板用：这个参数当前是不是曲线。 */
export function isCurveParam(value) {
  return isCurve(value);
}

/** 生成的曲线必须真的能被编译链求值（与 compileCurve 同一套）——测试里逐条过。 */
export function compilePreset(presetId, value, def, opts = {}) {
  const preset = findCurvePreset(presetId);
  if (!preset) return null;
  return compileCurve(preset.make(value, def, opts), 'this.time', null);
}