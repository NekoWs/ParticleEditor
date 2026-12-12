import { color, isColor } from './color.js';
import { parseError } from './lexical.js';
import { isVec, vec2, vec3, vec4 } from './vec.js';

export function polar(r, theta, y) {
  return vec3(r * Math.cos(theta), y, r * Math.sin(theta));
}

export function spherical(r, theta, elevation) {
  const radial = r * Math.cos(elevation);
  return vec3(radial * Math.cos(theta), r * Math.sin(elevation), radial * Math.sin(theta));
}

function hsvChannel(shifted, s, v) {
  const k = shifted - Math.floor(shifted / 6) * 6;
  return v - v * s * Math.min(Math.max(Math.min(k, 4 - k), 0), 1);
}

export function hsv(h, s, v) {
  const hue = (h - Math.floor(h)) * 6;
  const saturation = Math.min(Math.max(s, 0), 1);
  const value = Math.min(Math.max(v, 0), 1);
  return vec3(
    hsvChannel(5 + hue, saturation, value),
    hsvChannel(3 + hue, saturation, value),
    hsvChannel(1 + hue, saturation, value),
  );
}

export function hypot(x, y, z) {
  const xy = x * x + y * y;
  return Math.sqrt(z === undefined ? xy : xy + z * z);
}

function vectorMagnitude(a, b) {
  const x = b ? a.x - b.x : a.x;
  const y = b ? a.y - b.y : a.y;
  let sum = x * x + y * y;
  if (a.t !== 'vec2') {
    const z = b ? a.z - b.z : a.z;
    sum += z * z;
    if (a.t === 'vec4') {
      const w = b ? a.w - b.w : a.w;
      sum += w * w;
    }
  }
  return Math.sqrt(sum);
}

export function length(a, node) {
  if (!isVec(a)) throw parseError('length requires one vector argument', node.line, node.col);
  return vectorMagnitude(a);
}

export function distance(a, b, node) {
  if (!isVec(a) || a.t !== b?.t) throw parseError('distance requires two matching vectors', node.line, node.col);
  return vectorMagnitude(a, b);
}

function mixChannel(a, b, t) {
  return a + (b - a) * t;
}

export function mix(a, b, t, node) {
  if (typeof a === 'number' && typeof b === 'number') return mixChannel(a, b, t);
  if (isVec(a) && a.t === b?.t) {
    const x = mixChannel(a.x, b.x, t);
    const y = mixChannel(a.y, b.y, t);
    if (a.t === 'vec2') return vec2(x, y);
    const z = mixChannel(a.z, b.z, t);
    return a.t === 'vec3' ? vec3(x, y, z) : vec4(x, y, z, mixChannel(a.w, b.w, t));
  }
  if (isColor(a) && isColor(b)) {
    return color(mixChannel(a.r, b.r, t), mixChannel(a.g, b.g, t), mixChannel(a.b, b.b, t), mixChannel(a.a, b.a, t));
  }
  throw parseError('mix requires two numbers, two matching vectors, or two colors', node.line, node.col);
}

function bezierChannel(p0, p1, p2, p3, w0, w1, w2, w3) {
  const sum = w0 * p0 + w1 * p1 + w2 * p2;
  return p3 === undefined ? sum : sum + w3 * p3;
}

export function bezier(args, t, node) {
  const cubic = args.length === 5;
  const p0 = args[0], p1 = args[1], p2 = args[2], p3 = cubic ? args[3] : undefined;
  const u = 1 - t;
  const w0 = cubic ? u * u * u : u * u;
  const w1 = cubic ? 3 * u * u * t : 2 * u * t;
  const w2 = cubic ? 3 * u * t * t : t * t;
  const w3 = cubic ? t * t * t : 0;

  if (typeof p0 === 'number' && typeof p1 === 'number' && typeof p2 === 'number' && (!cubic || typeof p3 === 'number')) {
    return bezierChannel(p0, p1, p2, p3, w0, w1, w2, w3);
  }
  if (isVec(p0) && p0.t === p1?.t && p0.t === p2?.t && (!cubic || p0.t === p3?.t)) {
    const x = bezierChannel(p0.x, p1.x, p2.x, p3?.x, w0, w1, w2, w3);
    const y = bezierChannel(p0.y, p1.y, p2.y, p3?.y, w0, w1, w2, w3);
    if (p0.t === 'vec2') return vec2(x, y);
    const z = bezierChannel(p0.z, p1.z, p2.z, p3?.z, w0, w1, w2, w3);
    return p0.t === 'vec3' ? vec3(x, y, z) : vec4(x, y, z, bezierChannel(p0.w, p1.w, p2.w, p3?.w, w0, w1, w2, w3));
  }
  throw parseError('bezier requires matching numeric or vector points', node.line, node.col);
}
