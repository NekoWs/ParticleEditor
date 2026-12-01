// 发射器和脚本共用播放端的光照字段范围。
import { varKfValue } from './easing.js';

export const LIGHT_FALLOFFS = ['constant', 'linear', 'smooth', 'inverse', 'inverse_square'];
export const MAX_LIGHT_INTENSITY = 3.4028234663852886e38;
export const LIGHT_SHAPE_FIELDS = [
  { key: 'range', min: 0, max: 64 }, { key: 'outer', min: 0, max: 179 },
  { key: 'inner', min: 0, max: 179 }, { key: 'edge', min: 1 },
  { key: 'yaw' }, { key: 'pitch', min: -90, max: 90 },
];

export function activeLightFields(shape) {
  if (!Array.isArray(shape) || shape.length !== 7) return [];
  return shape[1] > 0 ? LIGHT_SHAPE_FIELDS : LIGHT_SHAPE_FIELDS.slice(0, 1);
}

// 与 JVM 的 IEEEremainder 相同，半圈时向偶数圈舍入。
function turnRemainder(angle) {
  const rem = angle % 720;
  const magnitude = Math.abs(rem);
  if (magnitude <= 180) return rem;
  return rem - Math.sign(rem) * (magnitude >= 540 ? 720 : 360);
}

const plainSegment = (a, b) => [a[1], b[1]];

// 光照缓动限制在两个端点之间。转向走短弧，软边的 0 按同刻外角的 60% 参与过渡。
export function lightSegment(key, shape, tracks) {
  if (key === 'yaw') return (a, b) => {
    const from = turnRemainder(a[1]);
    return [from, from + turnRemainder(turnRemainder(b[1]) - from)];
  };
  if (key !== 'inner') return plainSegment;
  const outer = tracks?.['lightShape.outer']?.kf;
  const effective = ([ms, angle]) => angle || 0.6 * (outer?.length ? varKfValue(outer, ms, plainSegment) : (shape?.[1] ?? 0));
  return (a, b) => a[1] || b[1] ? [effective(a), effective(b)] : [0, 0];
}

export function parseLightShape(value) {
  if (!Array.isArray(value)) throw new Error('lightShape requires an array');
  if (!value.length) return Object.freeze([]);
  if (value.length !== 7) throw new Error('lightShape requires [range, outer, inner, edge, yaw, pitch, falloff]');
  const [range, outer, inner, edge, yaw, pitch, falloff] = value;
  if (![range, outer, inner, edge, yaw, pitch].every(Number.isFinite)) {
    throw new Error('lightShape requires six finite numbers');
  }
  if (range < 0 || range > 64 || outer < 0 || outer > 179 || inner < 0 || inner > outer
      || edge < 1 || pitch < -90 || pitch > 90) {
    throw new Error('lightShape range, cone angles, edge or pitch is out of bounds');
  }
  if (!LIGHT_FALLOFFS.includes(falloff)) {
    throw new Error('lightShape falloff must be constant, linear, smooth, inverse or inverse_square');
  }
  return Object.freeze(value.slice());
}

export function parseLightIntensity(value) {
  if (!Number.isFinite(value) || value < 0 || value > MAX_LIGHT_INTENSITY) {
    throw new Error('lightIntensity requires a finite nonnegative num');
  }
  return value;
}
