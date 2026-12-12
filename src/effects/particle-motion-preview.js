import { PREVIEW_TIME_STEP_MS } from '../script/emitter-preview.js';
import { DEFAULT_RENDER_OPTIONS, DEFAULT_TRAIL_STYLE, DEFAULT_TRAIL_GEOMETRY, trailLifetimeMs } from '../state/particle-render-options.js';

export const MAX_TRAIL_VERTICES = 196608;
const ZERO_SHIFT = [0, 0, 0];

function velocityQuaternion(dx, dy, dz) {
  const yaw = Math.atan2(-dz, Math.hypot(dx, dy)) / 2;
  const roll = Math.atan2(dy, dx) / 2;
  const sy = Math.sin(yaw), cy = Math.cos(yaw);
  const sr = Math.sin(roll), cr = Math.cos(roll);
  return [-sy * sr, sy * cr, cy * sr, cy * cr];
}

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scale = (v, factor) => v.map(x => x * factor);
const normalize = (v) => {
  const len = Math.hypot(...v);
  return len < 1e-4 ? null : scale(v, 1 / len);
};
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const axisFor = v => Math.abs(v[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];

const strip = { points: [[-1, 0], [1, 0]], edges: 1, v: [0, 1] };
const tubes = Array.from({ length: 13 }, (_, sides) => sides < 3 ? null : {
  points: Array.from({ length: sides }, (_, i) => {
    const angle = 2 * Math.PI * i / sides;
    return [Math.cos(angle), Math.sin(angle)];
  }),
  edges: sides,
  v: Array.from({ length: sides + 1 }, (_, i) => i / sides),
});

function trailProfile(sides, geometry) {
  if (!geometry.profile) return tubes[sides] || (geometry.twistDegrees ? strip : null);
  const { points, closed } = geometry.profile;
  const edges = closed ? points.length : points.length - 1;
  const v = [0];
  for (let i = 0; i < edges; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    v.push(v[i] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const perimeter = v[edges];
  return { points, edges, v: v.map(length => length / perimeter) };
}

function pathLength(points, limit) {
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    length += distance(points[i], points[i - 1]);
    if (limit > 0 && length >= limit) return limit;
  }
  return length;
}

function makeTrailVertices(rows, shift, length, profile, style, geometry, vertexLimit = MAX_TRAIL_VERTICES) {
  const positions = [], tangents = [], widths = [], colors = [], pathUV = [], spans = [];
  const result = { positions, tangents, widths, colors, pathUV, spans, truncated: false };
  const cost = 6 * (profile?.edges ?? 1);
  function append(point, tangent, width, color, u, v) {
    positions.push(point[0] + shift[0], point[1] + shift[1], point[2] + shift[2]);
    tangents.push(...tangent);
    widths.push(width);
    colors.push(...color);
    pathUV.push(u, v);
  }
  const { tailWidth, headWidth, tailColor, headColor } = style;
  const { profile: custom, twistDegrees, maxLength } = geometry;
  const twist = twistDegrees * Math.PI / 180;
  const byDistance = tailWidth !== 0 || headWidth !== 1 || tailColor != null || headColor != null || custom || twist !== 0 || maxLength > 0;
  for (const { points, halfWidth, color, uvHost, opacity = 1, partialTick = 1 } of rows) {
    const head = headColor || color, tail = tailColor || [color[0], color[1], color[2], 0];
    if (points.length < 2 || halfWidth <= 0 || !(opacity > 0) || !(head[3] || tail[3]) || !(tailWidth || headWidth)) continue;
    const total = byDistance ? pathLength(points, maxLength) : 0;
    let travelled = 0;
    let previous = points[0];
    let edge = null;
    let normal = null;
    let forward = null;
    const first = widths.length;
    for (let i = 0; i < points.length; i++) {
      let point = points[i];
      if (total > 0 && i > 0) {
        const step = distance(previous, point);
        if (maxLength > 0 && travelled + step > maxLength) {
          const fraction = (maxLength - travelled) / step;
          point = Array.from(previous, (v, axis) => v + (point[axis] - v) * fraction);
          travelled = maxLength;
        } else travelled += step;
      }
      const atLimit = maxLength > 0 && travelled >= maxLength;
      const older = !atLimit && i + 1 < points.length ? points[i + 1] : point;
      const tangent = normalize(sub(previous, older));
      const moved = point.some((value, axis) => value !== previous[axis]);
      previous = point;
      const age = i === 0 ? 0 : i - 1 + partialTick;
      const progress = Math.max(0, Math.min(1, total > 0 ? 1 - travelled / total : 1 - age / length));
      const radius = halfWidth * (tailWidth + (headWidth - tailWidth) * progress);
      const tint = tail.map((v, axis) => v + (head[axis] - v) * progress);
      tint[3] *= opacity;
      const next = { point, tangent: tangent || ZERO_SHIFT, radius, tint, progress };
      if (profile) {
        forward = tangent || forward;
        if (!forward) {
          if (atLimit) break;
          continue;
        }
        const along = normal ? dot(normal, forward) : 0;
        const projected = normal && normalize(normal.map((v, a) => v - forward[a] * along));
        normal = projected || normalize(cross(forward, axisFor(forward)));
        const binormal = cross(forward, normal);
        const angle = twist * (1 - progress);
        const c = Math.cos(angle), s = Math.sin(angle);
        next.ring = profile.points.map(([x, y]) => {
          const side = (x * c - y * s) * radius;
          const up = (x * s + y * c) * radius;
          return point.map((v, a) => v + normal[a] * side + binormal[a] * up);
        });
      }
      if (edge && moved) {
        if (widths.length + cost > vertexLimit) {
          if (widths.length > first) spans.push({ first, count: widths.length - first, uvHost });
          result.truncated = true;
          return result;
        }
        if (profile) {
          for (let j = 0; j < profile.edges; j++) {
            const k = j + 1;
            for (const [section, side] of [[edge, k], [edge, j], [next, j], [edge, k], [next, j], [next, k]]) {
              append(section.ring[side % profile.points.length], ZERO_SHIFT, 0, section.tint, section.progress, profile.v[side]);
            }
          }
        } else {
          for (const [sample, side] of [[edge, 1], [edge, -1], [next, -1], [edge, 1], [next, -1], [next, 1]]) {
            append(sample.point, sample.tangent, sample.radius * side, sample.tint, sample.progress, side > 0 ? 1 : 0);
          }
        }
      }
      edge = next;
      if (atLimit) break;
    }
    if (widths.length > first) spans.push({ first, count: widths.length - first, uvHost });
  }
  return result;
}

function alignToMotion(chunk, i, point, previous, stretch, orientation) {
  const dx = point[0] - previous[0], dy = point[1] - previous[1], dz = point[2] - previous[2];
  const speed = Math.hypot(dx, dy, dz);
  if (speed >= 1e-4) orientation = velocityQuaternion(dx, dy, dz);
  if (orientation) {
    chunk.sizes[i * 3] *= Math.min(12, 1 + stretch * speed);
    chunk.sizes[i * 3 + 2] = 0;
    chunk.quats.set(orientation, i * 4);
  }
  return orientation;
}

// 上一个世界刻或本粒子的出生时刻。在非整刻死亡时冻结到最后一次有效采样。
export function lastTrailSample(end, start) {
  return Math.max(start, (Math.ceil(end / PREVIEW_TIME_STEP_MS) - 1) * PREVIEW_TIME_STEP_MS);
}

// 普通粒子由轨道直接求历史坐标；离体时用最后一刻的宽色，完全不依赖播放方向。
export function previewTrackedMotion(options, chunk, i, now, start, positionAt, vertexLimit, frozen = null) {
  const { alignVelocity, stretch, trailTicks, trailSides } = { ...DEFAULT_RENDER_OPTIONS, ...options };
  const style = { ...DEFAULT_TRAIL_STYLE, ...options.trailStyle };
  const geometry = { ...DEFAULT_TRAIL_GEOMETRY, ...style.geometry };
  const point = frozen ? positionAt(now) : chunk.positions.subarray(i * 3, i * 3 + 3);
  const points = [point];
  const count = Math.max(trailTicks, alignVelocity ? 1 : 0);
  let previous = lastTrailSample(now, start);
  while (points.length <= count && previous < now) {
    points.push(positionAt(previous));
    if (previous === start) break;
    previous = Math.max(start, previous - PREVIEW_TIME_STEP_MS);
  }
  const aligned = !!(!frozen && alignVelocity && points.length > 1 && alignToMotion(chunk, i, point, points[1], stretch));
  let trail = null;
  if (trailTicks && points.length > 1) {
    const halfWidth = frozen?.halfWidth ?? chunk.sizes[i * 3 + 1] * 0.5;
    const color = frozen?.color ?? chunk.colors.subarray(i * 4, i * 4 + 4);
    const partialTick = frozen ? 1 : ((now % PREVIEW_TIME_STEP_MS) / PREVIEW_TIME_STEP_MS || 1);
    trail = makeTrailVertices([{ points, halfWidth, color, partialTick, opacity: frozen?.opacity }], ZERO_SHIFT,
      trailTicks, trailProfile(trailSides, geometry), style, geometry, vertexLimit);
  }
  if (!frozen && trailTicks && geometry.hideHead) chunk.sizes.fill(0, i * 3, i * 3 + 2);
  return { aligned, trail };
}

// 既保留可见粒子的刻级历史，也保留粒子消失后冻结的最后一条路径。
export function createMotionPreview(options, captureUvHost) {
  if (!options || (!options.alignVelocity && options.trailTicks === 0)) return null;
  const step = PREVIEW_TIME_STEP_MS, length = options.trailTicks;
  const linger = trailLifetimeMs(options);
  const style = { ...DEFAULT_TRAIL_STYLE, ...options.trailStyle };
  const geometry = { ...DEFAULT_TRAIL_GEOMETRY, ...style.geometry };
  const profile = trailProfile(options.trailSides, geometry);
  let sampledAt = -Infinity;
  let live = new Map();
  let detached = [];
  let clippedUntil = -Infinity;
  const retainedLimit = Math.floor(MAX_TRAIL_VERTICES / (6 * (profile?.edges ?? 1)));
  const pathMoved = points => points.some(p => p.some((v, a) => v !== points[0][a]));

  function record(particles, chunk, time) {
    const next = new Map();
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      const point = Array.from(chunk.positions.subarray(i * 3, i * 3 + 3));
      const prev = live.get(p.index);
      const points = [point, ...(prev ? prev.points.slice(0, Math.max(1, length)) : [])];
      let orientation = prev?.orientation;
      if (options.alignVelocity && points.length > 1) {
        const dx = point[0] - points[1][0], dy = point[1] - points[1][1], dz = point[2] - points[1][2];
        if (Math.hypot(dx, dy, dz) >= 1e-4) orientation = velocityQuaternion(dx, dy, dz);
      }
      next.set(p.index, { points, orientation, uvHost: captureUvHost?.(p, point, time), end: p.life >= 0 ? time + p.life : Infinity,
        color: Array.from(chunk.colors.subarray(i * 4, i * 4 + 4)), halfWidth: chunk.sizes[i * 3 + 1] * 0.5 });
    }
    if (linger) {
      detached = detached.filter(row => row.end + linger > time);
      for (const [id, row] of live) if (!next.has(id) && pathMoved(row.points)) {
        const end = Math.min(row.end, time);
        if (end + linger <= time) continue;
        if (detached.length >= retainedLimit) { clippedUntil = Math.max(clippedUntil, end + linger); continue; }
        detached.push({ ...row, end });
      }
    }
    live = next;
    sampledAt = time;
  }

  return {
    linger,
    // 跨很长的空段直接推进脚本；只为最终可能显示的采样点和离体轨迹保留历史。
    sampleUntil(time, start, duration, sample) {
      const activeEnd = duration > 0 && time >= duration ? lastTrailSample(start + duration, start) - start : time;
      const firstWorldTick = Math.max(start, Math.floor((start + activeEnd - linger) / step) * step - (length + 1) * step);
      const first = firstWorldTick - start;
      if (sampledAt > time || sampledAt < first - step) {
        live = new Map(); detached = []; clippedUntil = -Infinity; sampledAt = -Infinity;
      }
      for (let at = sampledAt === -Infinity ? first : (Math.floor((start + sampledAt) / step) + 1) * step - start;
           at <= activeEnd; at = (Math.floor((start + at) / step) + 1) * step - start) {
        const { r, chunk } = sample(at);
        record(r.particles, chunk, at);
      }
    },

    draw(particles, chunk, now, shift, duration, vertexLimit) {
      const rows = [];
      const visible = new Set();
      const sampled = now === sampledAt;
      for (let i = 0; i < particles.length; i++) {
        const id = particles[i].index;
        visible.add(id);
        const prev = live.get(id);
        if (!prev) continue;
        const point = Array.from(chunk.positions.subarray(i * 3, i * 3 + 3));
        const history = sampled ? prev.points.slice(1) : prev.points;
        if (options.alignVelocity && history.length) alignToMotion(chunk, i, point, history[0], options.stretch, prev.orientation);
        if (length && history.length) {
          rows.push({ points: [point, ...history.slice(0, length)], halfWidth: chunk.sizes[i * 3 + 1] * 0.5,
            uvHost: captureUvHost?.(particles[i], point, now),
            color: chunk.colors.subarray(i * 4, i * 4 + 4), partialTick: sampled ? 1 : Math.min(1, (now - sampledAt) / step) });
        }
      }
      if (length && geometry.hideHead) {
        // UV 与拖尾宽度仍取原始粒子数据，拾取缓冲也保留原位置。
        for (let i = 0; i < particles.length; i++) chunk.sizes.fill(0, i * 3, i * 3 + 2);
      }
      if (linger) {
        const append = (row, end) => {
          const opacity = 1 - (now - end) / linger;
          if (opacity > 0 && now >= end) rows.push({ ...row, opacity });
        };
        for (const row of detached) append(row, row.end);
        for (const [id, row] of live) if (!visible.has(id)) {
          append(row, Math.min(now, row.end, duration > 0 ? duration : Infinity));
        }
      }
      if (!rows.length && !(clippedUntil > now)) return null;
      const result = makeTrailVertices(rows, shift, length, profile, style, geometry, vertexLimit);
      result.truncated ||= clippedUntil > now;
      return result;
    },
  };
}
