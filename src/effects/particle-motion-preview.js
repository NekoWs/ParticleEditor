import { PREVIEW_TIME_STEP_MS } from '../script/emitter-preview.js';

const MAX_TRAIL_VERTICES = 196608;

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

function makeTrailVertices(rows, shift, length, sides) {
  const positions = [], tangents = [], widths = [], colors = [];
  const angles = Array.from({ length: sides }, (_, i) => 2 * Math.PI * i / sides);
  function append(point, tangent, width, color, progress) {
    positions.push(point[0] + shift[0], point[1] + shift[1], point[2] + shift[2]);
    tangents.push(...tangent);
    widths.push(width);
    colors.push(color[0], color[1], color[2], color[3] * progress);
  }
  for (const { points, halfWidth, color } of rows) {
    if (!points.length || halfWidth <= 0 || color[3] <= 0) continue;
    let edge = null;
    let normal = null;
    let forward = null;
    for (let i = 0; i < points.length; i++) {
      const point = points[i];
      const before = points[Math.max(0, i - 1)];
      const after = points[Math.min(points.length - 1, i + 1)];
      const tangent = [before[0] - after[0], before[1] - after[1], before[2] - after[2]];
      const progress = 1 - i / length;
      const next = { point, tangent, progress };
      if (sides > 0) {
        forward = normalize(tangent) || forward;
        if (!forward) continue;
        const projected = normal && normalize(normal.map((v, a) => v - forward[a] * dot(normal, forward)));
        const up = Math.abs(forward[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
        normal = projected || normalize(cross(forward, up));
        const binormal = cross(forward, normal);
        next.ring = angles.map(angle => point.map((v, a) => v + halfWidth * progress *
          (normal[a] * Math.cos(angle) + binormal[a] * Math.sin(angle))));
      }
      if (edge && point.some((value, axis) => value !== edge.point[axis])) {
        if (positions.length / 3 + 6 * Math.max(1, sides) > MAX_TRAIL_VERTICES) {
          return { positions, tangents, widths, colors, truncated: true };
        }
        if (sides > 0) {
          for (let j = 0; j < sides; j++) {
            const k = (j + 1) % sides;
            for (const [section, pointIndex] of [[edge, k], [edge, j], [next, j], [edge, k], [next, j], [next, k]]) {
              append(section.ring[pointIndex], section.tangent, 0, color, section.progress);
            }
          }
        } else {
          for (const [sample, side] of [[edge, 1], [edge, -1], [next, -1], [edge, 1], [next, -1], [next, 1]]) {
            append(sample.point, sample.tangent, halfWidth * sample.progress * side, color, sample.progress);
          }
        }
      }
      edge = next;
    }
  }
  return { positions, tangents, widths, colors, truncated: false };
}

export function createMotionPreview(options) {
  if (!options || (!options.alignVelocity && options.trailTicks === 0)) return null;
  let time = -1;
  let interval = -1;
  let samples = new Map();
  return (particles, chunk, now, shift) => {
    const currentInterval = Math.floor(now / PREVIEW_TIME_STEP_MS);
    if (now < time || currentInterval > interval + 1) samples.clear();
    const next = new Map();
    const trailRows = [];
    for (let i = 0; i < particles.length; i++) {
      const particle = particles[i];
      const point = particle.pos.slice();
      const prior = samples.get(particle.index);
      const history = prior?.history || [];
      if (prior && currentInterval !== interval) {
        history.unshift(prior.point);
        history.length = Math.min(history.length, Math.max(options.trailTicks, 1));
      }
      let orientation = prior?.orientation;
      if (options.alignVelocity && history.length) {
        const [x, y, z] = history[0];
        const dx = point[0] - x, dy = point[1] - y, dz = point[2] - z;
        const speed = Math.hypot(dx, dy, dz);
        if (speed >= 1e-4) orientation = velocityQuaternion(dx, dy, dz);
        if (orientation) {
          chunk.sizes[i * 3] *= Math.min(12, 1 + options.stretch * speed);
          chunk.sizes[i * 3 + 2] = 0;
          chunk.quats.set(orientation, i * 4);
        }
      }
      if (options.trailTicks > 0 && history.length) {
        trailRows.push({
          points: [point, ...history],
          halfWidth: chunk.sizes[i * 3 + 1] * 0.5,
          color: chunk.colors.subarray(i * 4, i * 4 + 4),
        });
      }
      next.set(particle.index, { point, history, orientation });
    }
    samples = next;
    interval = currentInterval;
    time = now;
    return trailRows.length ? makeTrailVertices(trailRows, shift, options.trailTicks, options.trailSides) : null;
  };
}
