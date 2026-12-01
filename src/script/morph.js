import { isVec, vecComps } from './vec.js';

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const distanceSq = (a, b) => {
  const x = a[0] - b[0], y = a[1] - b[1], z = a[2] - b[2];
  return x * x + y * y + z * z;
};
const mix = (a, b, t) => a + (b - a) * t;
const EASING = new Map([
  ['linear', (t) => t],
  ['in_quad', (t) => t * t],
  ['out_quad', (t) => 1 - (1 - t) * (1 - t)],
  ['in_out_quad', (t) => t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t)],
  ['out_cubic', (t) => { const u = 1 - t; return 1 - u * u * u; }],
  ['in_out_cubic', (t) => t < 0.5 ? 4 * t * t * t : 1 - 4 * (1 - t) * (1 - t) * (1 - t)],
  ['out_back', (t) => { const u = t - 1; return 1 + 2.70158 * u * u * u + 1.70158 * u * u; }],
]);

const OPTION_KEYS = new Set([
  'ticks', 'stagger', 'max_speed', 'max_accel', 'path', 'easing', 'wobble',
  'strength', 'peaks', 'eps', 'loop', 'allocation', 'keep_velocity', 'attributes',
]);

function parseOptions(optionValue) {
  if (optionValue !== undefined && optionValue?.t !== 'obj') throw new Error('morph options must be an object');
  const options = optionValue?.fields ?? new Map();
  for (const name of options.keys()) {
    if (!OPTION_KEYS.has(name)) throw new Error(`unknown morph option '${name}'`);
  }
  const number = (name, fallback) => {
    if (!options.has(name)) return fallback;
    const value = options.get(name);
    if (!Number.isFinite(value)) throw new Error(`morph option '${name}' requires a finite number`);
    return value;
  };
  const integer = (name, fallback) => Math.max(-2147483648, Math.min(2147483647, Math.trunc(number(name, fallback))));
  const text = (name, fallback) => {
    if (!options.has(name)) return fallback;
    const value = options.get(name);
    if (typeof value !== 'string') throw new Error(`morph option '${name}' requires a string`);
    return value.toLowerCase();
  };
  const bool = (name) => {
    if (!options.has(name)) return false;
    const value = options.get(name);
    if (typeof value !== 'boolean') throw new Error(`morph option '${name}' requires a bool`);
    return value;
  };
  const choice = (name, fallback, allowed) => {
    const value = text(name, fallback);
    if (!allowed.includes(value)) throw new Error(`invalid morph ${name}`);
    return value;
  };
  const path = choice('path', 'straight', ['straight', 'line', 'quadratic', 'quad', 'bezier', 'cubic']);
  const wobble = choice('wobble', 'none', ['none', 'bell', 'noise', 'vortex']);
  const allocation = choice('allocation', 'nearest', ['nearest', 'index', 'angle']);
  const easingName = text('easing', 'linear');
  const ease = EASING.get(easingName === 'none' ? 'linear' : easingName === 'back' ? 'out_back' : easingName);
  if (!ease) throw new Error(`unknown morph easing '${options.get('easing')}'`);
  const ticks = integer('ticks', 40);
  const stagger = integer('stagger', 0);
  const maxSpeed = number('max_speed', 0);
  const maxAccel = number('max_accel', 0);
  const strength = number('strength', 0);
  const peaks = number('peaks', 1);
  const eps = number('eps', 0.05);
  const loop = integer('loop', 0);
  const keepVelocity = bool('keep_velocity');
  bool('attributes'); // 脚本槽位只带位置，沿用通用形变选项的类型校验。
  if (ticks < 0) throw new Error('ticks 不能为负');
  if (stagger < 0) throw new Error('stagger 不能为负');
  if (loop < -1) throw new Error('loop 只能是 -1、0 或正数');
  if (!(eps > 0)) throw new Error('convergeEps 必须为正');
  if (maxSpeed < 0 || maxAccel < 0) throw new Error('限速不能为负');
  if (strength < 0) throw new Error('扰动强度不能为负');
  return { path, wobble, allocation, ease, ticks, stagger, maxSpeed, maxAccel, strength, peaks, eps, loop, keepVelocity };
}

export function checkMorphOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('Expected morph options');
  parseOptions({ t: 'obj', fields: new Map(Object.entries(options)) });
}

function angleOrder(rows) {
  const centerX = rows.reduce((sum, { pos }) => sum + pos[0], 0) / rows.length;
  const centerZ = rows.reduce((sum, { pos }) => sum + pos[2], 0) / rows.length;
  return rows.map((row) => ({
    ...row, angle: Math.atan2(row.pos[2] - centerZ, row.pos[0] - centerX),
  })).sort((a, b) => a.angle - b.angle || a.index - b.index);
}

function crosses(a, b, c, d) {
  const orient = (p, q, r) => (q[0] - p[0]) * (r[2] - p[2]) - (q[2] - p[2]) * (r[0] - p[0]);
  return orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0;
}

// 小组按空闲表逐个找，选中后用末项补位。等距时表内顺序决定选哪个槽。
function nearestExact(ordered, slots, assigned) {
  const free = slots.map((_, i) => i);
  for (const p of ordered) {
    if (!free.length) break;
    let best = 0, bestDist = Number.MAX_VALUE;
    for (let j = 0; j < free.length; j++) {
      const dist = distanceSq(p.pos, slots[free[j]]);
      if (dist < bestDist) { bestDist = dist; best = j; }
    }
    assigned.set(p.index, free[best]);
    free[best] = free[free.length - 1];
    free.pop();
  }
}

// 大组按播放端的 X、Y、Z 顺序扫描网格外壳；等距槽保留先访问的那个。
function nearestGrid(ordered, slots, assigned) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const pos of slots) {
    for (let d = 0; d < 3; d++) {
      lo[d] = Math.min(lo[d], pos[d]);
      hi[d] = Math.max(hi[d], pos[d]);
    }
  }
  const cells = Math.min(128, Math.max(1, Math.trunc(Math.cbrt(slots.length))));
  const width = Math.max(1e-6, hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / cells;
  const coord = (pos, axis) => Math.max(0, Math.min(cells - 1, Math.trunc((pos[axis] - lo[axis]) / width) || 0));
  const cellId = (x, y, z) => x + cells * (y + cells * z);
  const buckets = new Array(cells ** 3);
  const used = new Uint8Array(slots.length);
  slots.forEach((pos, i) => {
    const cell = cellId(coord(pos, 0), coord(pos, 1), coord(pos, 2));
    (buckets[cell] ??= []).push(i);
  });
  for (const particle of ordered) {
    if (assigned.size === slots.length) break;
    const pos = particle.pos;
    const cx = coord(pos, 0), cy = coord(pos, 1), cz = coord(pos, 2);
    let best = -1, bestDist = Number.MAX_VALUE;
    const scan = (x, y, z) => {
      const bucket = buckets[cellId(x, y, z)];
      if (!bucket) return;
      for (const slot of bucket) {
        if (used[slot]) continue;
        const dist = distanceSq(pos, slots[slot]);
        if (dist < bestDist) { bestDist = dist; best = slot; }
      }
    };
    for (let ring = 0; ring < cells; ring++) {
      for (let x = Math.max(0, cx - ring); x <= Math.min(cells - 1, cx + ring); x++) {
        for (let y = Math.max(0, cy - ring); y <= Math.min(cells - 1, cy + ring); y++) {
          if (Math.abs(x - cx) === ring || Math.abs(y - cy) === ring) {
            for (let z = Math.max(0, cz - ring); z <= Math.min(cells - 1, cz + ring); z++) scan(x, y, z);
          } else {
            if (cz - ring >= 0) scan(x, y, cz - ring);
            if (cz + ring < cells) scan(x, y, cz + ring);
          }
        }
      }
      if (best >= 0 && bestDist <= (ring * width) ** 2) break;
    }
    if (best < 0) break;
    assigned.set(particle.index, best);
    used[best] = 1;
  }
}

function allocate(particles, slots, mode) {
  const assigned = new Map();
  if (mode === 'index' || mode === 'angle') {
    const targets = slots.map((pos, index) => ({ pos, index }));
    const ordered = mode === 'angle' ? angleOrder(particles) : particles;
    const destination = mode === 'angle' ? angleOrder(targets) : targets;
    for (let i = 0; i < Math.min(ordered.length, destination.length); i++) {
      assigned.set(ordered[i].index, destination[i].index);
    }
    return assigned;
  }
  let ordered = [...particles].sort((a, b) => a.index - b.index);
  const exact = particles.length * slots.length <= 65536;
  if (exact) nearestExact(ordered, slots, assigned);
  else nearestGrid(ordered, slots, assigned);
  if (assigned.size < 4) return assigned;
  ordered = ordered.slice(0, assigned.size);
  if (!exact) ordered.sort((a, b) => a.pos[0] - b.pos[0] || a.pos[2] - b.pos[2] || a.pos[1] - b.pos[1]);
  // 小组最多解交叉 8 轮。大组按空间顺序做 2 轮，每次只与后面 16 个起点比较。
  const passes = exact ? 8 : 2;
  for (let pass = 0; pass < passes; pass++) {
    let improved = false;
    for (let i = 0; i < assigned.size; i++) {
      const a = ordered[i];
      const targetA = slots[assigned.get(a.index)];
      const end = exact ? assigned.size : Math.min(assigned.size, i + 17);
      for (let j = i + 1; j < end; j++) {
        const b = ordered[j];
        const targetB = slots[assigned.get(b.index)];
        const current = distanceSq(a.pos, targetA) + distanceSq(b.pos, targetB);
        const swapped = distanceSq(a.pos, targetB) + distanceSq(b.pos, targetA);
        if (swapped + 1e-12 < current && (!exact || crosses(a.pos, targetA, b.pos, targetB))) {
          const old = assigned.get(a.index);
          assigned.set(a.index, assigned.get(b.index));
          assigned.set(b.index, old);
          improved = true;
        }
      }
    }
    if (!improved) break;
  }
  return assigned;
}

const asUint64 = (n) => BigInt.asUintN(64, n);
const MORPH_SEED = asUint64(0x50444D4F525048n * 0x9E3779B97F4A7C15n);

function morphNoise(index, cell, salt) {
  const tick = cell >= 2 ** 63 ? 0x7fffffffffffffffn : BigInt(cell);
  let h = MORPH_SEED ^ asUint64(BigInt(index) + tick * 0xBF58476D1CE4E5B9n + BigInt(salt) * 0x94D049BB133111EBn);
  h = asUint64((h ^ (h >> 33n)) * -0xae502812aa7333n);
  h = asUint64((h ^ (h >> 29n)) * -0x3b314601e57a13adn);
  h ^= h >> 32n;
  return Number(h >> 11n) / 2 ** 52 * 2 - 1;
}

function wobblePosition(point, track, raw, options) {
  const bell = Math.sin(Math.PI * raw);
  if (!(bell > 0)) return;
  const { start, target } = track;
  if (options.wobble === 'noise') {
    const cell = Math.floor(raw * Math.max(1, options.peaks) * 4);
    const amplitude = options.strength * bell;
    for (let i = 0; i < 3; i++) point[i] += morphNoise(track.index, cell, i + 1) * amplitude;
  } else if (options.wobble === 'bell') {
    const len = Math.sqrt(distanceSq(start, target));
    let x = len < 1e-9 ? 1 : -(target[2] - start[2]) / len;
    let z = len < 1e-9 ? 0 : (target[0] - start[0]) / len;
    if (Math.abs(x) + Math.abs(z) < 1e-6) { x = 1; z = 0; }
    const normalLength = Math.sqrt(x * x + z * z);
    const amplitude = options.strength * bell * Math.sin(2 * Math.PI * options.peaks * raw);
    point[0] += x / normalLength * amplitude;
    point[2] += z / normalLength * amplitude;
  } else {
    const cx = (start[0] + target[0]) * 0.5, cz = (start[2] + target[2]) * 0.5;
    const angle = options.strength * bell * options.peaks;
    const x = point[0] - cx, z = point[2] - cz;
    const cs = Math.cos(angle), sn = Math.sin(angle);
    point[0] += cx + x * cs - z * sn - point[0];
    point[2] += cz + x * sn + z * cs - point[2];
  }
}

function pathPoint(a, b, t, path) {
  if (path === 'straight' || path === 'line') return mix(a, b, t);
  const c = (a + b) * 0.5;
  const u = 1 - t;
  if (path === 'cubic') return u * u * u * a + 3 * u * u * t * c + 3 * u * t * t * c + t * t * t * b;
  return u * u * a + 2 * u * t * c + t * t * b;
}

function durationFor(distance, options) {
  let ticks = options.ticks;
  if (options.maxSpeed > 0 && distance > 0) ticks = Math.max(ticks, distance / options.maxSpeed);
  if (options.maxAccel > 0 && distance > 0) ticks = Math.max(ticks, 2 * Math.sqrt(distance / options.maxAccel));
  return Math.max(ticks, 1e-6);
}

// 新插入的效果块留出到达终点的一刻。限速遇到弯曲路径时，给落后的粒子留出追赶时间。
export function formationDurationMs(points, slots, rawOptions) {
  const options = parseOptions({ t: 'obj', fields: new Map(Object.entries(rawOptions)) });
  let ticks = options.ticks;
  if (options.maxSpeed > 0 || options.maxAccel > 0) {
    const hosts = points.map((pos, index) => ({ pos, index }));
    const assigned = allocate(hosts, slots, options.allocation);
    let distance = 0;
    for (const p of hosts) {
      const target = slots[assigned.get(p.index)];
      if (target) distance = Math.max(distance, Math.sqrt(distanceSq(p.pos, target)));
    }
    ticks = durationFor(distance, options);
    if (options.maxSpeed > 0 && (rawOptions.easing !== 'linear' || options.wobble !== 'none' || options.path !== 'straight')) {
      ticks += (2 * distance + 4 * options.strength) / options.maxSpeed;
    }
  }
  const legs = options.loop === -1 ? 2 : options.loop + 1;
  return Math.max(200, (Math.ceil(ticks + options.stagger) * legs + 1) * 50);
}

function advanceTrack(track, options) {
  if (track.arrived) {
    if (options.keepVelocity) track.pos = track.pos.map((x, i) => x + track.vel[i]);
    return;
  }
  track.elapsed++;
  const local = track.elapsed - track.delay;
  if (local <= 0) {
    track.vel = [0, 0, 0];
    track.arrived = false;
    return;
  }
  const raw = clamp01(local / track.duration);
  const eased = options.ease(raw);
  const point = track.start.map((x, i) => pathPoint(x, track.target[i], eased, options.path));
  if (options.wobble !== 'none' && options.strength > 0) wobblePosition(point, track, raw, options);
  if (options.maxSpeed > 0) {
    const step = Math.sqrt(distanceSq(point, track.pos));
    if (step > options.maxSpeed && step > 1e-12) {
      const factor = options.maxSpeed / step;
      for (let i = 0; i < 3; i++) point[i] = mix(track.pos[i], point[i], factor);
    }
  }
  track.vel = point.map((x, i) => x - track.pos[i]);
  track.pos = point;
  if (raw < 1 || Math.sqrt(distanceSq(point, track.target)) > options.eps) return;
  track.arrived = true;
  if (!options.keepVelocity) {
    track.vel = [0, 0, 0];
  } else {
    // 往返后继续沿本轮的末段方向飞。
    const len = Math.sqrt(distanceSq(track.target, track.start));
    if (len > 1e-9) {
      const speed = options.maxSpeed > 0 ? options.maxSpeed : len / track.duration;
      track.vel = track.start.map((x, i) => (track.target[i] - x) / len * speed);
    }
  }
}

export function createScriptMorph(timeMs, particles, slotValue, optionValue) {
  if (!Array.isArray(slotValue)) throw new Error('morph requires an array of slots');
  if (!slotValue.length) throw new Error('morph requires at least one slot');
  const slots = slotValue.map((slot) => {
    if (!isVec(slot)) throw new Error('morph slots must be vec2, vec3 or vec4');
    const [x, y, z = 0] = vecComps(slot);
    if (![x, y, z].every(Number.isFinite)) throw new Error('morph slots must have finite coordinates');
    return [x, y, z];
  });
  const options = parseOptions(optionValue);
  const live = particles.filter((p) => p.alive !== false);
  if (!live.length) throw new Error('morph requires at least one particle');
  const assigned = allocate(live, slots, options.allocation);
  const tracks = new Map(live.map((p) => {
    const start = [...p.pos];
    const target = slots[assigned.get(p.index)];
    const distance = target ? Math.sqrt(distanceSq(start, target)) : 0;
    return [p.index, {
      index: p.index, start, target, distance,
      pos: start, prev: start, vel: [...p.vel], elapsed: 0, arrived: false,
      duration: durationFor(distance, options), delay: 0,
    }];
  }));
  const ranked = [...tracks.values()].sort((a, b) => b.distance - a.distance);
  const lastRank = Math.max(1, ranked.length - 1);
  for (let i = 0; i < ranked.length; i++) ranked[i].delay = options.stagger * (i / lastRank);
  const moving = [...tracks.values()].filter((track) => track.target);
  let loopsLeft = options.loop;
  let done = false;
  let whole = 0;
  let lastMs = timeMs;
  const tick = () => {
    let allArrived = true;
    for (const track of moving) {
      advanceTrack(track, options);
      if (!track.arrived) allArrived = false;
    }
    if (!allArrived || done) return;
    if (loopsLeft === 0) { done = true; return; }
    if (loopsLeft > 0) loopsLeft--;
    for (const track of moving) {
      track.target = track.start;
      track.start = track.pos;
      track.elapsed = 0;
      track.arrived = false;
      track.duration = durationFor(Math.sqrt(distanceSq(track.start, track.target)), options);
    }
  };
  tick();
  return {
    apply(t, hosts) {
      if (t <= lastMs) return;
      const elapsed = (t - timeMs) / 50;
      const target = Math.floor(elapsed);
      while (whole < target && (!done || options.keepVelocity)) {
        for (const track of moving) track.prev = track.pos;
        tick();
        whole++;
      }
      const fraction = clamp01(elapsed - whole);
      for (const p of hosts) {
        const track = tracks.get(p.index);
        if (!track || p.alive === false) continue;
        for (let d = 0; d < 3; d++) p.pos[d] = mix(track.prev[d], track.pos[d], fraction);
      }
      lastMs = t;
    },
  };
}
