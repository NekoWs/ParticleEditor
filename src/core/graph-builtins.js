// 内置图节点的具体实现。注册逻辑在 graph-nodes.js，这里只放算子本身。
//
// 为什么分开：注册表是「有哪些节点、端口什么类型」的查询接口（面板/节点图/校验都要用），
// 算子是纯计算。合在一起会让那个查询接口顺带把采样、几何构建全拉进依赖里。
//
// 跨端约束（docs/editor-v18-design.md §6.2）：这里任何一处 `Math.random()` 都会让
// 「预览」与「游戏内」分岔。随机一律走 indexHash / mulberry32（与脚本运行时同算法）。

import { PRIMITIVES, coerceParams, buildPrimitiveGeometry } from './geometry-primitives.js';
import { sampleGeometry, SAMPLE_METHODS } from './sampling.js';
import { registerGraphNode, registerBehaviorNodes } from './graph-nodes.js';


// —— 点云数据结构（跨节点契约） ——
// { positions: Float32Array(3n), count, attrs: { scale?: Float32Array(n), glow?: Float32Array(n),
//   life?: Float32Array(n), light?: Float32Array(n), color?: Float32Array(3n) }, sel?: Uint8Array(n) }
//
// 为什么用扁平 Float32Array 而不是对象数组：一份 5 万点的云用对象数组要几百 MB，
// 而且采样（sampling.js）本来就产 Float32Array，转来转去纯属浪费。

function emptyCloud() {
  return { positions: new Float32Array(0), count: 0, attrs: {} };
}

function cloudFromPositions(positions, count) {
  return { positions, count, attrs: {} };
}

/** 取某点的坐标（内部反复用，避免每次建数组） */
function px(c, i) { return c.positions[i * 3]; }
function py(c, i) { return c.positions[i * 3 + 1]; }
function pz(c, i) { return c.positions[i * 3 + 2]; }

/**
 * 在当前点云上取得（必要时新建）某个属性缓冲。
 *
 * 作用对象是**点云对象本身**，不是它的 attrs 表——早先签名写成收 attrs，
 * 调用处却传了 cloneAttrs(c) 返回的 `{}`，于是 `cloud.attrs[name]` 直接抛
 * undefined（踩过）。现在统一：进这个函数的永远是点云对象。
 *
 * @param {object} cloud 点云对象（会就地写入 attrs[name]）
 * @param {string} name 属性名
 * @param {number} comps 每点分量数（标量 1、颜色 3）
 * @param {number} [fill] 新建时填的默认值
 */
function attrBuffer(cloud, name, comps, fill) {
  if (!cloud.attrs) cloud.attrs = {};
  let a = cloud.attrs[name];
  if (!a || a.length !== cloud.count * comps) {
    a = new Float32Array(cloud.count * comps);
    if (fill !== undefined) a.fill(fill);
    cloud.attrs[name] = a;
  }
  return a;
}

/** 标量属性：没有就建、并把默认值填满 */
function scalarAttr(cloud, name, defValue) {
  return attrBuffer(cloud, name, 1, defValue);
}

/**
 * 逐点确定性哈希 → [0,1)。与 emit-compile 的 `hash(seed, salt)` 同族：
 * 同一个 (seed, i, salt) 在编辑器侧与生成程序里得到同一个值。
 */
function indexHash(seed, i, salt) {
  let h = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(i | 0, 0x85ebca6b) ^ Math.imul(salt | 0, 0xc2b2ae35)) | 0;
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15; h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// 三维值噪声：格点哈希 + smoothstep 三线性插值。
// 不用 simplex（播放端有 noise，但编辑器侧要独立实现同一套语义，第一阶段用值噪声足够）。
function valueNoise3(seed, x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const g = (i, j, k) => {
    let n = (Math.imul(xi + i, 374761393) ^ Math.imul(yi + j, 668265263) ^ Math.imul(zi + k, 2147483647) ^ Math.imul(seed | 0, 1274126177)) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  const lerp = (a, b, t) => a + (b - a) * t;
  const x00 = lerp(g(0, 0, 0), g(1, 0, 0), u);
  const x10 = lerp(g(0, 1, 0), g(1, 1, 0), u);
  const x01 = lerp(g(0, 0, 1), g(1, 0, 1), u);
  const x11 = lerp(g(0, 1, 1), g(1, 1, 1), u);
  return lerp(lerp(x00, x10, v), lerp(x01, x11, v), w) * 2 - 1; // [-1,1]
}

// 简易分形：值噪声叠加三个倍频
function fbm3(seed, x, y, z, octaves) {
  let amp = 1, freq = 1, sum = 0, norm = 0;
  const n = Math.max(1, octaves | 0);
  for (let o = 0; o < n; o++) {
    sum += valueNoise3(seed + o * 131, x * freq, y * freq, z * freq) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return norm > 0 ? sum / norm : 0;
}

// —— 参数定义的小工具（与 emitters.js 同格式，面板可直接复用） ——
const num = (def, min, max, step, extra) => ({ def, min, max, step, ...extra });
const AXES = { def: 'y', type: 'enum', options: ['x', 'y', 'z'] };

// 注册是**幂等**的：registerGraphNode 对同 id 做覆盖式合并（见 graph-nodes.js），
// 所以不需要「注册过就跳过」的开关。
// 早先用过一个 registered 布尔守卫，结果 _resetGraphNodes() 清空注册表之后守卫还是 true，
// 内置节点再也注册不回来——注册表一被重置就永久失效。
// 「重复注册的代价」只是重新建几个函数对象，比「重置后装不回来」便宜得多。
export function registerBuiltinGraphNodes() {

  // ————— 源：几何 —————
  registerGraphNode({
    id: 'geometry.primitive',
    kind: 'source',
    label: 'node.primitive',
    output: 'geometry',
    params: {
      primitive: { def: 'box', type: 'enum', options: PRIMITIVES },
      // 图元自己的参数由 geometry-primitives 的 PRIMITIVE_PARAMS 决定，
      // 这里用一个「参数袋」承接，避免把 8 种图元的键全抄一遍。
      args: { def: {}, type: 'bag' },
    },
    eval: (_inputs, params) => {
      const prim = PRIMITIVES.includes(params.primitive) ? params.primitive : 'box';
      return buildPrimitiveGeometry(prim, coerceParams(prim, params.args || {}));
    },
    summary: (p) => p.primitive,
  });

  // ————— 采样：几何 → 点云 —————
  registerGraphNode({
    id: 'sample.surface',
    kind: 'sample',
    label: 'node.sample',
    inputs: { geometry: { type: 'geometry' } },
    output: 'points',
    params: {
      method: { def: 'surface', type: 'enum', options: SAMPLE_METHODS },
      density: num(8, 1, 512, 1),
      jitter: num(0.5, 0, 1, 0.05),
      seed: num(0, -2147483648, 2147483647, 1, { int: true }),
    },
    eval: (inputs, params) => {
      const geo = inputs.geometry;
      if (!geo || !geo.positions || !geo.positions.length) return emptyCloud();
      const r = sampleGeometry(geo, {
        method: params.method, density: params.density,
        jitter: params.jitter, seed: params.seed,
      });
      return cloudFromPositions(r.positions, r.count);
    },
    summary: (p) => `${p.method} · 密度 ${p.density}`,
  });

  // ————— 修改器：点云 → 点云 —————
  registerGraphNode({
    id: 'modify.noise',
    kind: 'modify',
    label: 'node.noise',
    inputs: { points: { type: 'points' } },
    output: 'points',
    params: {
      amp: num(0.4, 0, 64, 0.05),
      scale: num(1, 0.01, 64, 0.05),
      octaves: num(2, 1, 6, 1, { int: true }),
      seed: num(0, -2147483648, 2147483647, 1, { int: true }),
    },
    eval: (inputs, params) => {
      const c = inputs.points;
      if (!c || !c.count) return c || emptyCloud();
      const pos = new Float32Array(c.positions.length);
      for (let i = 0; i < c.count; i++) {
        const x = px(c, i), y = py(c, i), z = pz(c, i);
        const a = params.amp, s = params.scale, oc = params.octaves;
        pos[i * 3] = x + fbm3(params.seed, x * s, y * s, z * s, oc) * a;
        pos[i * 3 + 1] = y + fbm3(params.seed + 7, x * s, y * s, z * s, oc) * a;
        pos[i * 3 + 2] = z + fbm3(params.seed + 13, x * s, y * s, z * s, oc) * a;
      }
      return { positions: pos, count: c.count, attrs: c.attrs, sel: c.sel };
    },
    summary: (p) => `强度 ${p.amp} · 尺度 ${p.scale}`,
  });

  registerNodeTransform('modify.expand', 'node.expand', (c, p) => {
    const pos = new Float32Array(c.positions.length);
    for (let i = 0; i < c.count; i++) {
      pos[i * 3] = px(c, i) * p.amount;
      pos[i * 3 + 1] = py(c, i) * p.amount;
      pos[i * 3 + 2] = pz(c, i) * p.amount;
    }
    return pos;
  }, { amount: num(1.2, 0, 16, 0.05) }, (p) => `倍率 ${p.amount}`);

  registerNodeTransform('modify.swirl', 'node.swirl', (c, p) => {
    const pos = new Float32Array(c.positions.length);
    for (let i = 0; i < c.count; i++) {
      const x = px(c, i), y = py(c, i), z = pz(c, i);
      // 绕 Y 轴旋转，角度随高度线性变化——「越往上拧得越狠」的那种效果
      const a = p.strength * y;
      const cos = Math.cos(a), sin = Math.sin(a);
      pos[i * 3] = x * cos - z * sin;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = x * sin + z * cos;
    }
    return pos;
  }, { strength: num(1, -16, 16, 0.05) }, (p) => `强度 ${p.strength}`);

  registerNodeTransform('modify.mirror', 'node.mirror', (c, p) => {
    const ai = p.axis === 'x' ? 0 : (p.axis === 'y' ? 1 : 2);
    if (p.mode === 'flip') {
      const pos = new Float32Array(c.positions);
      for (let i = 0; i < c.count; i++) pos[i * 3 + ai] = -pos[i * 3 + ai];
      return pos;
    }
    // duplicate：镜像复制一份（点数翻倍）
    const n = c.count;
    const pos = new Float32Array(n * 2 * 3);
    pos.set(c.positions.subarray(0, n * 3), 0);
    for (let i = 0; i < n; i++) {
      pos[(n + i) * 3] = px(c, i);
      pos[(n + i) * 3 + 1] = py(c, i);
      pos[(n + i) * 3 + 2] = pz(c, i);
      pos[(n + i) * 3 + ai] = -pos[(n + i) * 3 + ai];
    }
    return pos;
  }, {
    axis: { def: 'x', type: 'enum', options: ['x', 'y', 'z'] },
    mode: { def: 'duplicate', type: 'enum', options: ['duplicate', 'flip'] },
  }, (p) => `${p.mode} · ${p.axis} 轴`);

  registerGraphNode({
    id: 'modify.array',
    kind: 'modify',
    label: 'node.array',
    inputs: { points: { type: 'points' } },
    output: 'points',
    params: {
      countX: num(3, 1, 64, 1, { int: true }),
      countY: num(1, 1, 64, 1, { int: true }),
      countZ: num(3, 1, 64, 1, { int: true }),
      stepX: num(2, -256, 256, 0.05),
      stepY: num(2, -256, 256, 0.05),
      stepZ: num(2, -256, 256, 0.05),
    },
    eval: (inputs, params) => {
      const c = inputs.points;
      if (!c || !c.count) return c || emptyCloud();
      const nx = Math.max(1, params.countX | 0), ny = Math.max(1, params.countY | 0), nz = Math.max(1, params.countZ | 0);
      const copies = nx * ny * nz;
      const n = c.count;
      const pos = new Float32Array(n * copies * 3);
      let w = 0;
      for (let ix = 0; ix < nx; ix++) {
        for (let iy = 0; iy < ny; iy++) {
          for (let iz = 0; iz < nz; iz++) {
            const ox = ix * params.stepX, oy = iy * params.stepY, oz = iz * params.stepZ;
            for (let i = 0; i < n; i++) {
              pos[w++] = px(c, i) + ox;
              pos[w++] = py(c, i) + oy;
              pos[w++] = pz(c, i) + oz;
            }
          }
        }
      }
      return cloudFromPositions(pos, n * copies);
    },
    summary: (p) => `${p.countX}×${p.countY}×${p.countZ}`,
  });

  registerNodeTransform('modify.scatter', 'node.scatter', (c, p) => {
    const pos = new Float32Array(c.positions.length);
    for (let i = 0; i < c.count; i++) {
      // 每个点沿自己的随机方向抖开——注意是**逐点独立**的，不是整团一起漂
      const dx = indexHash(p.seed, i, 1) * 2 - 1;
      const dy = indexHash(p.seed, i, 2) * 2 - 1;
      const dz = indexHash(p.seed, i, 3) * 2 - 1;
      pos[i * 3] = px(c, i) + dx * p.amount;
      pos[i * 3 + 1] = py(c, i) + dy * p.amount;
      pos[i * 3 + 2] = pz(c, i) + dz * p.amount;
    }
    return pos;
  }, {
    amount: num(0.3, 0, 64, 0.05),
    seed: num(0, -2147483648, 2147483647, 1, { int: true }),
  }, (p) => `幅度 ${p.amount}`);

  // ————— 选择：产出选择集 —————
  registerGraphNode({
    id: 'select.scalar',
    kind: 'select',
    label: 'node.selectScalar',
    inputs: { points: { type: 'points' }, value: { type: 'scalar', optional: true } },
    output: 'points',
    params: {
      attr: { def: 'scale', type: 'enum', options: ['scale', 'glow', 'life', 'light', 'index', 'radius'] },
      lo: num(0, -1e6, 1e6, 0.05),
      hi: num(1, -1e6, 1e6, 0.05),
      seed: num(0, -2147483648, 2147483647, 1, { int: true }),
    },
    eval: (inputs, params) => {
      const c = inputs.points;
      if (!c || !c.count) return c || emptyCloud();
      const sel = new Uint8Array(c.count);
      const src = scalarSource(c, params.attr, inputs.value);
      for (let i = 0; i < c.count; i++) sel[i] = (src(i) >= params.lo && src(i) <= params.hi) ? 1 : 0;
      return { positions: c.positions, count: c.count, attrs: c.attrs, sel };
    },
    summary: (p) => `${p.attr} ∈ [${p.lo}, ${p.hi}]`,
  });

  registerGraphNode({
    id: 'select.byPosition',
    kind: 'select',
    label: 'node.selectPos',
    inputs: { points: { type: 'points' } },
    output: 'points',
    params: {
      axis: AXES,
      lo: num(-1e6, -1e6, 1e6, 0.1),
      hi: num(1e6, -1e6, 1e6, 0.1),
      invert: { def: false, type: 'bool' },
    },
    eval: (inputs, params) => {
      const c = inputs.points;
      if (!c || !c.count) return c || emptyCloud();
      const ai = params.axis === 'x' ? 0 : (params.axis === 'y' ? 1 : 2);
      const sel = new Uint8Array(c.count);
      for (let i = 0; i < c.count; i++) {
        const v = c.positions[i * 3 + ai];
        const inside = v >= params.lo && v <= params.hi;
        sel[i] = (params.invert ? !inside : inside) ? 1 : 0;
      }
      return { positions: c.positions, count: c.count, attrs: c.attrs, sel };
    },
    summary: (p) => `${p.axis} ∈ [${p.lo}, ${p.hi}]${p.invert ? '（反选）' : ''}`,
  });

  // ————— 操作：逐点属性 —————
  registerGraphNode({
    id: 'operate.setAttr',
    kind: 'operate',
    label: 'node.setAttr',
    inputs: { points: { type: 'points' } },
    output: 'points',
    params: {
      attr: { def: 'scale', type: 'enum', options: ['scale', 'glow', 'life', 'light'] },
      value: num(1, -1e6, 1e6, 0.05),
      mode: { def: 'set', type: 'enum', options: ['set', 'add', 'multiply'] },
    },
    eval: (inputs, params) => {
      const c = inputs.points;
      if (!c || !c.count) return c || emptyCloud();
      const def = params.attr === 'scale' || params.attr === 'glow' ? 1 : (params.attr === 'life' ? -1 : 0);
      const next = { ...c, attrs: cloneAttrs(c) };
      const a = scalarAttr(next, params.attr, def);
      applyOp(a, c.count, params.mode, params.value, c.sel);
      return next;
    },
    summary: (p) => `${p.attr} ${p.mode} ${p.value}`,
  });

  registerGraphNode({
    id: 'operate.mapRange',
    kind: 'operate',
    label: 'node.mapRange',
    inputs: { points: { type: 'points' } },
    output: 'points',
    params: {
      attr: { def: 'scale', type: 'enum', options: ['scale', 'glow', 'life', 'light', 'radius'] },
      fromLo: num(0, -1e6, 1e6, 0.05),
      fromHi: num(1, -1e6, 1e6, 0.05),
      toLo: num(0, -1e6, 1e6, 0.05),
      toHi: num(1, -1e6, 1e6, 0.05),
      clamp: { def: true, type: 'bool' },
    },
    eval: (inputs, params) => {
      const c = inputs.points;
      if (!c || !c.count) return c || emptyCloud();
      const out = params.attr;
      const src = scalarSource(c, out, null);
      const next = { ...c, attrs: cloneAttrs(c) };
      const a = scalarAttr(next, out, 0);
      const span = params.fromHi - params.fromLo;
      const k = Math.abs(span) < 1e-9 ? 0 : (params.toHi - params.toLo) / span;
      for (let i = 0; i < c.count; i++) {
        let t = (src(i) - params.fromLo) * k + params.toLo;
        if (params.clamp) t = Math.max(Math.min(params.toLo, params.toHi), Math.min(Math.max(params.toLo, params.toHi), t));
        a[i] = t;
      }
      return next;
    },
    summary: (p) => `${p.attr}: [${p.fromLo},${p.fromHi}] → [${p.toLo},${p.toHi}]`,
  });

  registerGraphNode({
    id: 'operate.ramp',
    kind: 'operate',
    label: 'node.ramp',
    inputs: { points: { type: 'points' } },
    output: 'points',
    params: {
      attr: { def: 'scale', type: 'enum', options: ['scale', 'glow', 'life', 'light', 'radius'] },
      axis: AXES,
      lo: num(0, -1e6, 1e6, 0.05),
      hi: num(1, -1e6, 1e6, 0.05),
      smooth: { def: true, type: 'bool' },
    },
    eval: (inputs, params) => {
      const c = inputs.points;
      if (!c || !c.count) return c || emptyCloud();
      const ai = params.axis === 'x' ? 0 : (params.axis === 'y' ? 1 : 2);
      const next = { ...c, attrs: cloneAttrs(c) };
      const a = scalarAttr(next, params.attr, 0);
      const span = params.hi - params.lo;
      for (let i = 0; i < c.count; i++) {
        let t = Math.abs(span) < 1e-9 ? 0 : (c.positions[i * 3 + ai] - params.lo) / span;
        t = Math.max(0, Math.min(1, t));
        if (params.smooth) t = t * t * (3 - 2 * t);
        a[i] = t;
      }
      return next;
    },
    summary: (p) => `${p.attr} 沿 ${p.axis}: ${p.lo}→${p.hi}`,
  });

  registerGraphNode({
    id: 'operate.colorGradient',
    kind: 'operate',
    label: 'node.colorGradient',
    inputs: { points: { type: 'points' } },
    output: 'points',
    params: {
      axis: AXES,
      lo: num(0, -1e6, 1e6, 0.05),
      hi: num(1, -1e6, 1e6, 0.05),
      r0: num(1, 0, 1, 0.02), g0: num(0.4, 0, 1, 0.02), b0: num(0.2, 0, 1, 0.02),
      r1: num(0.2, 0, 1, 0.02), g1: num(0.6, 0, 1, 0.02), b1: num(1, 0, 1, 0.02),
    },
    eval: (inputs, params) => {
      const c = inputs.points;
      if (!c || !c.count) return c || emptyCloud();
      const ai = params.axis === 'x' ? 0 : (params.axis === 'y' ? 1 : 2);
      const next = { ...c, attrs: cloneAttrs(c) };
      const col = attrBuffer(next, 'color', 3, 1);
      const span = params.hi - params.lo;
      for (let i = 0; i < c.count; i++) {
        let t = Math.abs(span) < 1e-9 ? 0 : (c.positions[i * 3 + ai] - params.lo) / span;
        t = Math.max(0, Math.min(1, t));
        col[i * 3] = params.r0 + (params.r1 - params.r0) * t;
        col[i * 3 + 1] = params.g0 + (params.g1 - params.g0) * t;
        col[i * 3 + 2] = params.b0 + (params.b1 - params.b0) * t;
      }
      return next;
    },
    summary: (p) => `沿 ${p.axis} 渐变`,
  });

  // ————— 输出 —————
  registerGraphNode({
    id: 'output.particles',
    kind: 'output',
    label: 'node.output',
    inputs: { points: { type: 'points' } },
    output: 'particles',
    params: {
      scale: num(1, 0.01, 32, 0.05),
      life: num(-1, -1, 600000, 50, { int: true }),
      glow: { def: false, type: 'bool' },
      light: num(0, 0, 15, 1, { int: true }),
    },
    // 输出节点自己不产点：它的参数是「发射设置」，由 graph-eval 在收尾阶段应用
    eval: (inputs) => inputs.points || emptyCloud(),
    summary: (p) => `尺寸 ${p.scale} · 寿命 ${p.life}`,
  });

  // 行为节点从 BEHAVIORS 表生成（与 emit-compile 同源）
  registerBehaviorNodes();
}

/** 注册一个「点云 → 点云」的坐标变换节点：省掉每个节点重复的样板 */
function registerNodeTransform(id, label, mapPositions, params, summary) {
  registerGraphNode({
    id,
    kind: 'modify',
    label,
    inputs: { points: { type: 'points' } },
    output: 'points',
    params,
    eval: (inputs, p) => {
      const c = inputs.points;
      if (!c || !c.count) return c || emptyCloud();
      const positions = mapPositions(c, p);
      // 点数从**新缓冲**推出来，不能照抄 c.count：mirror 的 duplicate、以后的分裂类节点
      // 都会改变点数，照抄会让「点数」与「实际数组」对不上（下游按错的点数读会读到空洞）。
      const count = Math.floor(positions.length / 3);
      // 点数变了，逐点属性就对不上了：丢弃而不是带着错的长度传下去
      const attrs = count === c.count ? c.attrs : {};
      return { positions, count, attrs, sel: count === c.count ? c.sel : undefined };
    },
    summary,
  });
}

/**
 * 「标量来源」：既可能是点的某个属性，也可能是上游接进来的标量节点。
 * 返回一个 (i) => number 的取值函数。
 */
function scalarSource(cloud, attr, upstream) {
  if (upstream != null && typeof upstream === 'number') return () => upstream;
  if (attr === 'index') return (i) => i;
  if (attr === 'radius') return (i) => Math.hypot(px(cloud, i), py(cloud, i), pz(cloud, i));
  const a = cloud.attrs[attr];
  if (!a) {
    const def = attr === 'scale' || attr === 'glow' ? 1 : (attr === 'life' ? -1 : 0);
    return () => def;
  }
  return (i) => a[i];
}

// 深拷贝属性表（节点都是纯函数：不许就地改上游的输出，否则缓存会串味）
function cloneAttrs(cloud) {
  const out = {};
  for (const [k, v] of Object.entries(cloud.attrs || {})) out[k] = new Float32Array(v);
  return out;
}

// 就地施加 set/add/multiply；`sel` 存在时只作用于选中点
function applyOp(arr, count, mode, value, sel) {
  for (let i = 0; i < count; i++) {
    if (sel && !sel[i]) continue;
    if (mode === 'add') arr[i] += value;
    else if (mode === 'multiply') arr[i] *= value;
    else arr[i] = value;
  }
}
