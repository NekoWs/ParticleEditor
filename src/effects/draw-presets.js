// 快捷图元编译成普通脚本层。采样数在 setup 决定，尺寸和方向在 process 读取，可打关键帧。
import { PARTICLE_SIZE_FACTOR } from '../state/constants.js';

const LINE_TEXTURE_NAME = 'pdraw-line';

// 播放端 BuiltinTextures.LINE：横向两端各 20% 渐隐，纵向柔边，16×16 保持世界尺寸。
function lineTexture() {
  const size = 16;
  const data = new Uint8ClampedArray(size * size * 4).fill(255);
  const smooth = t => { const c = Math.max(0, Math.min(1, t)); return c * c * (3 - 2 * c); };
  for (let y = 0; y < size; y++) {
    const band = smooth(1 - Math.abs(y / (size - 1) - 0.5) / 0.5);
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1);
      const ends = smooth(u / 0.2) * smooth((1 - u) / 0.2);
      data[(y * size + x) * 4 + 3] = Math.round(255 * ends * band);
    }
  }
  return { [LINE_TEXTURE_NAME]: { width: size, height: size, data } };
}

function preset(label, defaults, source) {
  const params = Object.entries(defaults).map(([key, def]) => ({ key, def }));
  return {
    label, params,
    build(values) {
      const vars = Object.fromEntries(params.map(({ key }) => [key, { base: Number(values[key]) }]));
      return { source, vars };
    },
  };
}

// 平面缺省落在 XZ，俯仰和转向以度为单位。
const planeFunction = `func planePoint(u, v) {
  let h = v * cos(tiltDeg * DEG2RAD)
  let yaw = turnDeg * DEG2RAD
  return [u * cos(yaw) + h * sin(yaw), v * sin(tiltDeg * DEG2RAD), h * cos(yaw) - u * sin(yaw)]
}`;
const planeAngles = { tiltDeg: 0, turnDeg: 0 };

function sampleSetup(countExpr, setupPoint = '') {
  return `func setup() {
  let total = ${countExpr}
  assert(total >= 1 && total <= 8192 && total == floor(total), "sample count must be an integer from 1 to 8192")
  for (let i = 0; i < total; i++) {
    let p = this.spawn({glow: true})
    ${setupPoint}
  }
}`;
}

function pointsProgram(setup, body, helper = '') {
  return `${helper}
${setup}
func process() {
  for (const p of this.particles) {
    ${body}
  }
}`.trim();
}

const normalizedIndex = 'p.u = total == 1 ? 0.5 : i / (total - 1)';
const segmentSpan = { spanX: 3, spanY: 0, spanZ: 0 };

function trianglePreset(label, triangles) {
  const setup = sampleSetup(`segments * ${3 * triangles}`,
    `let edge = floor(i / segments)
    let angle = (edge % 3) * TAU / 3 + floor(edge / 3) * PI / 3
    let nextAngle = angle + TAU / 3
    let u = (i % segments) / segments
    p.unitX = cos(angle) * (1 - u) + cos(nextAngle) * u
    p.unitZ = sin(angle) * (1 - u) + sin(nextAngle) * u`);
  return preset(label, { radius: 1.5, segments: 12, size: 1, ...planeAngles },
    pointsProgram(setup, 'p.position = planePoint(p.unitX * radius, p.unitZ * radius)\n    p.scale = size', planeFunction));
}

// 角点按底面、竖边、顶面的次序首次遇到时生成，同一角点只出现一次。
const corners = [[-1,-1,-1], [1,-1,-1], [1,-1,1], [-1,-1,1],
  [-1,1,-1], [1,1,-1], [1,1,1], [-1,1,1]];
const edges = [[0,1], [1,2], [2,3], [3,0], [0,4], [1,5], [2,6], [3,7], [4,5], [5,6], [6,7], [7,4]];

function cuboidEdgesProgram() {
  const seen = new Set();
  const calls = edges.map(([a, b]) => {
    const first = seen.has(a) ? '1' : '0';
    const last = seen.has(b) ? 'density - 1' : 'density';
    seen.add(a);
    seen.add(b);
    return `  edge(vec3(${corners[a]}), vec3(${corners[b]}), ${first}, ${last})`;
  });
  return `let slots = []
let edgeIndex = 0
let nextSlot = 0
func edge(a, b, first, last) {
  if (first >= last) { return 0 }
  for (let j = first; j < last; j++) {
    let u = j / (density - 1)
    slots.push(vec4((a.x * (1 - u) + b.x * u) / 2,
      (a.y * (1 - u) + b.y * u) / 2, (a.z * (1 - u) + b.z * u) / 2, edgeIndex))
  }
  edgeIndex = edgeIndex + 1
}
func spawnDue() {
  while (nextSlot < slots.size()) {
    let slot = slots[nextSlot]
    let due = slot.w * edgeGapTicks + nextSlot * staggerTicks
    if (this.time < due * 50) { return 0 }
    let p = this.spawn({glow: true, position: [slot.x * width, slot.y * height, slot.z * depth], scale: size})
    p.slot = slot
    nextSlot++
  }
}
func setup() {
  assert(density >= 2 && density == floor(density) && 12 * density - 16 <= 8192, "invalid edge density")
  assert(edgeGapTicks >= 0 && staggerTicks >= 0, "birth delays must be non-negative")
${calls.join('\n')}
  spawnDue()
}
func tick() {
  spawnDue()
}
func process() {
  spawnDue()
  for (const p of this.particles) {
    p.position = [p.slot.x * width, p.slot.y * height, p.slot.z * depth]
    p.scale = size
  }
}`;
}

function gridPreset(box) {
  const setup = `func setup() {
  assert(density >= 2 && density == floor(density), "density must be an integer of at least 2")
  let spacing = max(width, ${box ? 'max(height, depth)' : 'height'}) / (density - 1)
  assert(spacing > 0, "a grid dimension must be positive")
  let nx = floor(width / spacing) + 1
  let ny = floor(height / spacing) + 1
  let nz = ${box ? 'floor(depth / spacing) + 1' : '0'}
  let inside = max(0, nx - 1) * max(0, ny - 1) * ${box ? 'max(0, nz - 1)' : '1'}
  let total = (nx + 1) * (ny + 1) * (nz + 1) - (hollow > 0 ? inside : 0)
  assert(total <= 8192, "grid exceeds 8192 particles")
  for (let i = 0; i <= nx; i++) {
    for (let j = 0; j <= ny; j++) {
      for (let k = 0; k <= nz; k++) {
        if (hollow > 0 && i > 0 && i < nx && j > 0 && j < ny${box ? ' && k > 0 && k < nz' : ''}) { continue }
        let p = this.spawn({glow: true})
        p.unitX = width > 0 ? i * spacing / width - 0.5 : 0
        p.unitY = height > 0 ? j * spacing / height - 0.5 : 0${box ? '\n        p.unitZ = depth > 0 ? k * spacing / depth - 0.5 : 0' : ''}
      }
    }
  }
}`;
  const body = box ? 'p.position = [p.unitX * width, p.unitY * height, p.unitZ * depth]'
    : 'p.position = planePoint(p.unitX * width, p.unitY * height)';
  const defaults = { width: 2, height: 2, ...(box ? { depth: 2 } : planeAngles), density: box ? 5 : 10, hollow: 1, size: 1 };
  return preset(box ? '长方体表面' : '矩形边框', defaults, pointsProgram(setup, body + '\n    p.scale = size', box ? '' : planeFunction));
}

export const DRAW_PRESETS = {
  dot: preset('单点', { size: 1 }, pointsProgram(sampleSetup('1'), 'p.scale = size')),
  field: preset('受力粒子', { count: 1, vx: 0.025, vy: 0.12, vz: 0, ax: 0, ay: -0.01, az: 0, forceTicks: 20, size: 1 },
    pointsProgram(sampleSetup('count'), `let ticks = this.time / 50
    let whole = floor(ticks)
    let powered = forceTicks < 0 ? whole : min(whole, floor(forceTicks))
    let nextPower = forceTicks < 0 || whole < floor(forceTicks) ? powered + 1 : powered
    let impulse = powered * (powered + 1) / 2 + (whole - powered) * powered + (ticks - whole) * nextPower
    p.position = [vx * ticks + ax * impulse, vy * ticks + ay * impulse, vz * ticks + az * impulse]
    p.scale = size`)),
  line: preset('粒子线段', { ...segmentSpan, count: 24, size: 1, taper: 0 },
    pointsProgram(sampleSetup('count', normalizedIndex), `let t = p.u - 0.5
    p.position = [spanX * t, spanY * t, spanZ * t]
    p.scale = size * (taper > 0 ? 0.25 + 0.75 * p.u : 1)`)),
  beam: {
    texture: LINE_TEXTURE_NAME,
    textures: lineTexture,
    ...preset('渐隐光束', { ...segmentSpan, thickness: 0.1 },
      pointsProgram(sampleSetup('1', 'p.billboard = false\n    p.spinSpace = "local"'),
        `let direction = vec3(spanX, spanY, spanZ)
    let distance = direction.len()
    if (distance < 0.0001) { p.scale = 0; continue }
    let axis = direction.normalize()
    let up = abs(axis.y) > 0.999 ? vec3(0, 0, 1) : vec3(0, 1, 0)
    let normal = axis.cross(up).normalize()
    let side = normal.cross(axis)
    let gimbal = abs(normal.x) > 0.9999
    let rx = gimbal ? atan2(normal.x > 0 ? axis.y : -axis.y, side.y) : atan2(-normal.y, normal.z)
    let ry = asin(clamp(normal.x, -1, 1))
    let rz = gimbal ? 0 : atan2(-side.x, axis.x)
    p.rotation = [rx * RAD2DEG, ry * RAD2DEG, rz * RAD2DEG]
    p.scale = [distance / ${PARTICLE_SIZE_FACTOR}, thickness / ${PARTICLE_SIZE_FACTOR}]`)),
  },
  expr: preset('参数曲线', { count: 48, radius: 1.5, height: 1, size: 1 },
    pointsProgram(sampleSetup('count', normalizedIndex), 'p.position = curvePoint(p.u)\n    p.scale = size',
      `func curvePoint(u) {
  let angle = u * TAU
  return [radius * sin(angle), height * sin(2 * angle), 0]
}`)),
  triangle: trianglePreset('正三角形轮廓', 1),
  hexagram: trianglePreset('六芒星', 2),
  rect: gridPreset(false),
  cuboid: gridPreset(true),
  cuboidEdges: preset('长方体棱线', { width: 2, height: 2, depth: 2, density: 5, size: 1, edgeGapTicks: 0, staggerTicks: 0 },
    cuboidEdgesProgram()),
};
