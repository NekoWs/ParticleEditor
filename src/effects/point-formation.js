import { createExpressionRunner } from '../script/script-lang.js';
import { checkPoints, MAX_SET_POINTS } from '../project/point-sets.js';
import { formationDurationMs } from '../script/morph.js';
import { t, tf } from '../i18n/i18n.js';

// 公式与脚本层使用同一个解释器；每次操作只解析一次公式。
export function samplePointFormula(count, expression, input, filter = false) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_SET_POINTS) {
    throw new Error(tf('sampling.countRange', MAX_SET_POINTS));
  }
  const runner = createExpressionRunner(expression);
  const result = [];
  for (let i = 0; i < count; i++) {
    const [x, y, z] = input ? input[i] : [0, 0, 0];
    const value = runner.evalValue({ vars: { x, y, z, i, n: count, u: count === 1 ? 0 : i / (count - 1) } });
    if (filter) {
      if (typeof value !== 'boolean' && !Number.isFinite(value)) throw new Error(tf('points.predicateInvalid', i));
      if (value) result.push([x, y, z]);
    } else {
      if (value?.t !== 'vec3') throw new Error(tf('points.vectorInvalid', i));
      result.push([value.x, value.y, value.z]);
    }
  }
  return checkPoints(result, filter);
}

// Kotlin Random(Long) 的 XorWow 序列。每次交换使用相同的有界整数抽样。
function shuffleDraw(seed) {
  const valid = typeof seed === 'bigint' || Number.isSafeInteger(seed) ||
    (typeof seed === 'string' && /^[+-]?\d+$/.test(seed.trim()));
  if (!valid) {
    throw new Error(t('points.seedInvalid'));
  }
  const bits = BigInt(seed);
  if (BigInt.asIntN(64, bits) !== bits) throw new Error(t('points.seedInvalid'));
  let x = Number(BigInt.asIntN(32, bits)), y = Number(bits >> 32n);
  let z = 0, w = 0, v = ~x, addend = (x << 10) ^ (y >>> 4);
  const next = () => {
    const shifted = x ^ (x >>> 2);
    x = y; y = z; z = w; w = v;
    v = shifted ^ (shifted << 1) ^ v ^ (v << 4);
    addend = (addend + 362437) | 0;
    return (v + addend) | 0;
  };
  for (let i = 0; i < 64; i++) next();
  return bound => {
    if ((bound & (bound - 1)) === 0) return next() >>> (Math.clz32(bound) + 1);
    let sample, remainder;
    do {
      sample = next() >>> 1;
      remainder = sample % bound;
    } while (sample - remainder + bound - 1 > 0x7fffffff);
    return remainder;
  };
}

export function orderPoints(points, order, seed = 0) {
  const out = [...points];
  if (order === 'shuffle') {
    const draw = shuffleDraw(seed);
    for (let i = out.length - 1; i > 0; i--) {
      const j = draw(i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
  } else if (order !== 'index') {
    const axis = ['x', 'y', 'z'].indexOf(order);
    if (axis < 0) throw new Error('Unknown sort axis');
    // Kotlin 的 Double 比较会把 -0 排在 +0 前面。
    out.sort((a, b) => a[axis] - b[axis] || Number(Object.is(b[axis], -0)) - Number(Object.is(a[axis], -0)));
  }
  return out;
}

export const MORPH_ALLOCATIONS = ['index', 'nearest', 'angle'];
export const MORPH_EASINGS = ['linear', 'in_quad', 'out_quad', 'in_out_quad', 'out_cubic', 'in_out_cubic', 'out_back'];

export function pointFormationEffect(from, to, options = {}) {
  const name = to ? from.name + ' → ' + to.name : from.name;
  const snapshot = set => ({ name: set.name, points: checkPoints(set.points).map(p => [...p]) });
  const layer = { kind: 'emitter', name, emit: { scale: 0.25 },
    placement: { type: 'pointset', pointSet: snapshot(from), params: {} } };
  let duration = 5000;
  if (to) {
    const { ticks = 40, stagger = 0, loop = 0, allocation = 'index', easing = 'in_out_quad' } = options;
    if (![ticks, stagger, loop].every(Number.isSafeInteger) || ticks < 0 || stagger < 0 || loop < -1 ||
        !MORPH_ALLOCATIONS.includes(allocation) || !MORPH_EASINGS.includes(easing)) {
      throw new Error(t('points.optionsInvalid'));
    }
    layer.formation = { target: snapshot(to), options: { ...options, ticks, stagger, loop, allocation, easing } };
    duration = formationDurationMs(from.points, to.points, layer.formation.options);
    if (!Number.isSafeInteger(duration) || duration > 2147483647) throw new Error(t('points.durationInvalid'));
  }
  return { name, duration, layers: [layer] };
}
