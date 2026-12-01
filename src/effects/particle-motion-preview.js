import { PREVIEW_TIME_STEP_MS } from '../script/emitter-preview.js';
import { DEFAULT_RENDER_OPTIONS, DEFAULT_TRAIL_STYLE, trailLifetimeMs } from '../state/particle-render-options.js';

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

function makeTrailVertices(rows, shift, length, sides, style, vertexLimit = MAX_TRAIL_VERTICES) {
  const positions = [], tangents = [], widths = [], colors = [], pathUV = [], spans = [];
  const result = { positions, tangents, widths, colors, pathUV, spans, truncated: false };
  const angles = Array.from({ length: sides }, (_, i) => 2 * Math.PI * i / sides);
  function append(point, tangent, width, color, u, v) {
    positions.push(point[0] + shift[0], point[1] + shift[1], point[2] + shift[2]);
    tangents.push(...tangent);
    widths.push(width);
    colors.push(...color);
    pathUV.push(u, v);
  }
  const { tailWidth, headWidth, tailColor, headColor } = style;
  const byDistance = tailWidth !== 0 || headWidth !== 1 || tailColor != null || headColor != null;
  for (const { points, halfWidth, color, uvHost, opacity = 1, partialTick = 1 } of rows) {
    const head = headColor || color, tail = tailColor || [color[0], color[1], color[2], 0];
    if (points.length < 2 || halfWidth <= 0 || !(opacity > 0) || !(head[3] || tail[3]) || !(tailWidth || headWidth)) continue;
    const distances = byDistance ? [0] : null;
    if (distances) for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      distances.push(distances[i - 1] + Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
    }
    const pathLength = distances?.at(-1);
    let edge = null;
    let normal = null;
    let forward = null;
    const first = widths.length;
    for (let i = 0; i < points.length; i++) {
      const point = points[i];
      const before = points[Math.max(0, i - 1)];
      const after = points[Math.min(points.length - 1, i + 1)];
      const tangent = [before[0] - after[0], before[1] - after[1], before[2] - after[2]];
      const progress = pathLength ? 1 - distances[i] / pathLength : 1 - (i === 0 ? 0 : i - 1 + partialTick) / length;
      const radius = halfWidth * (tailWidth + (headWidth - tailWidth) * progress);
      const tint = tail.map((v, axis) => v + (head[axis] - v) * progress);
      tint[3] *= opacity;
      const next = { point, tangent, radius, tint, progress };
      if (sides > 0) {
        forward = normalize(tangent) || forward;
        if (!forward) continue;
        const projected = normal && normalize(normal.map((v, a) => v - forward[a] * dot(normal, forward)));
        const up = Math.abs(forward[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
        normal = projected || normalize(cross(forward, up));
        const binormal = cross(forward, normal);
        next.ring = angles.map(angle => point.map((v, a) => v + radius *
          (normal[a] * Math.cos(angle) + binormal[a] * Math.sin(angle))));
      }
      if (edge && point.some((value, axis) => value !== edge.point[axis])) {
        if (positions.length / 3 + 6 * Math.max(1, sides) > vertexLimit) {
          if (widths.length > first) spans.push({ first, count: widths.length - first, uvHost });
          result.truncated = true;
          return result;
        }
        if (sides > 0) {
          for (let j = 0; j < sides; j++) {
            const k = j + 1;
            for (const [section, side] of [[edge, k], [edge, j], [next, j], [edge, k], [next, j], [next, k]]) {
              append(section.ring[side % sides], section.tangent, 0, section.tint, section.progress, side / sides);
            }
          }
        } else {
          for (const [sample, side] of [[edge, 1], [edge, -1], [next, -1], [edge, 1], [next, -1], [next, 1]]) {
            append(sample.point, sample.tangent, sample.radius * side, sample.tint, sample.progress, side > 0 ? 1 : 0);
          }
        }
      }
      edge = next;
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
      trailTicks, trailSides, { ...DEFAULT_TRAIL_STYLE, ...options.trailStyle }, vertexLimit);
  }
  return { aligned, trail };
}

// 既保留可见粒子的刻级历史，也保留粒子消失后冻结的最后一条路径。
export function createMotionPreview(options, captureUvHost) {
  if (!options || (!options.alignVelocity && options.trailTicks === 0)) return null;
  const step = PREVIEW_TIME_STEP_MS, length = options.trailTicks;
  const linger = trailLifetimeMs(options);
  const style = { ...DEFAULT_TRAIL_STYLE, ...options.trailStyle };
  let sampledAt = -Infinity;
  let live = new Map();
  let detached = [];
  let clippedUntil = -Infinity;
  const retainedLimit = Math.floor(MAX_TRAIL_VERTICES / (6 * Math.max(1, options.trailSides)));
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
      const result = makeTrailVertices(rows, shift, length, options.trailSides, style, vertexLimit);
      result.truncated ||= clippedUntil > now;
      return result;
    },
  };
}
