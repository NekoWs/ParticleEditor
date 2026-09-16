// 生成程序编译：把物体几何编译成 pdraw 脚本（设计依据 docs/editor-v18-design.md §6）。
//
// 两条硬约束：
// 1) 只准用播放端已有的内建，且**不准用 random()**——它底层是 Math.random()，不可复现，
//    会让编辑器预览与游戏内分岔。一切随机走 hash/rand(seed)。
// 2) 采样的坐标交给程序在运行时算出来，而不是把「每帧的结果」写死——后者等于烘焙，
//    体积按粒子数 × 帧数线性增长。
//
// 编码方式（实测对比后选定）：**逐点整数坐标**。最初用「基向量表 + 每点索引对 + 插值系数」，
// 以为共享基向量能省体积，实测反而差 2.7 倍（9.96 vs 3.66 B/粒子）——
// 索引数组本身几乎不可压缩，而整数坐标的高位数字重复、deflate 很吃得动。
// 坐标以 1/QUANT 格为单位的整数写进脚本，运行时除以 QUANT（2 的幂，除法精确）。

import { coerceParams } from './geom/geometry-primitives.js';
import {
  surfaceSampleTables, surfaceSamplerSource,
  edgeSampleTables, edgeSamplerSource,
  vertexSampleTables, vertexSamplerSource,
  voxelSampleTables, voxelSamplerSource, voxelInsideExpr,
  VERT_QUANT,
} from './script/sample-program.js';

export const PREFIX = 'qp_';
export const QUANT = 64;              // 坐标量化精度：1/64 格 ≈ 1.6cm，最大误差半个步长
export const MAX_PARTICLES = 50000;   // 对齐播放端 maxRenderParticles 默认值
export const MAX_INSTRUCTIONS = 200000;

function c(name) { return PREFIX + name; }

// 量化到整数网格
export function quantize(v) { return Math.round(v * QUANT); }
export function dequantize(q) { return q / QUANT; }

function zigzag(n) { return (n << 1) ^ (n >> 31); }

// LEB128 varint：给将来换二进制存储留的通道，也用于体积估算
export function encodeVarint(n) {
  let v = zigzag(n | 0) >>> 0;
  const out = [];
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return out;
}

export function decodeVarint(bytes, at) {
  let result = 0, shift = 0, i = at;
  for (;;) {
    const b = bytes[i++];
    result |= (b & 0x7f) << shift;
    if (!(b & 0x80)) break;
    shift += 7;
  }
  const n = result >>> 0;
  return { value: (n >>> 1) ^ -(n & 1), next: i };
}

/**
 * 量化一列点，返回三轴整数表与解码结果。
 * decoded 用 float64：与运行时的双精度计算一致，别在比对前先被 f32 舍入。
 */
export function quantizePoints(positions, count) {
  const X = new Int32Array(count);
  const Y = new Int32Array(count);
  const Z = new Int32Array(count);
  const decoded = new Float64Array(count * 3);
  let worst = 0;
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const qx = quantize(x), qy = quantize(y), qz = quantize(z);
    X[i] = qx; Y[i] = qy; Z[i] = qz;
    const rx = qx / QUANT, ry = qy / QUANT, rz = qz / QUANT;
    decoded[i * 3] = rx; decoded[i * 3 + 1] = ry; decoded[i * 3 + 2] = rz;
    worst = Math.max(worst, Math.hypot(x - rx, y - ry, z - rz));
  }
  return { X, Y, Z, decoded, count, quantError: worst };
}

// —— 脚本生成 ——

// 数值字面量：颜色/尺寸这类小数值才需要，能整除就写整数
function numLit(v) {
  return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(4)));
}

// 整数表：坐标一律以 QUANT 为单位的整数写出来，运行时再除以 QUANT。
// 比浮点文本短，且除以 2 的幂是精确的。
function emitIntArray(name, values, perLine = 32) {
  const parts = [];
  for (let i = 0; i < values.length; i += perLine) {
    const row = Array.prototype.slice.call(values, i, i + perLine);
    parts.push('  ' + row.join(','));
  }
  return `const ${name} = [\n${parts.join(',\n')}\n]`;
}

// 逐点属性数组的变量名（与坐标用同一套前缀，一眼能看出都是编译产物）
function at(name) { return `qa_${name}`; }

/**
 * spawn 配置里某一项该写什么：有逐点数组就用数组取值，否则写常量。
 * @param {object} slots  emitAttr 的结果表
 * @param {string} name   属性名
 * @param {string} fallback 既没有数组也没有算出值时的字面量
 * @param {boolean} [asBool] glow 专用：读的是 0/1 整数，要写成比较式才是布尔
 */
function attrRef(slots, name, fallback, asBool = false) {
  const s = slots && slots[name];
  if (!s) return fallback;
  if (!s.array) {
    if (s.use == null) return fallback;
    if (asBool) return s.use > 0.5 ? 'true' : 'false';
    return numLit(s.use);
  }
  const ref = `${at(name)}[i] / ${s.array.q}`;
  return asBool ? `(${ref}) > 0.5` : ref;
}

/**
 * 编译一个 mesh 物体为生成程序。
 * @param {object} obj 物体（需有 params.primitive 与 sampling）
 * @param {object} geo 已生成的几何（调用方负责，避免重复生成）
 * @param {object} sample sampleGeometry 的结果；`sample.attrs` 里的逐点属性会被一并编译
 * @param {object} [opts] { maxParticles, color, scale, glow, light, life }
 * @returns {{ok:boolean, source?:string, reason?:string, stats?:object}}
 */
export function compileMeshObject(obj, geo, sample, opts = {}) {
  const maxParticles = opts.maxParticles == null ? MAX_PARTICLES : opts.maxParticles;
  const count = sample.count;
  if (count === 0) return { ok: false, reason: '采样结果为空（物体没有任何点）' };
  if (count > maxParticles) {
    return {
      ok: false,
      reason: `粒子数 ${count} 超过上限 ${maxParticles}；请降低采样密度或减小尺寸`,
      stats: { particles: count },
    };
  }

  const q = quantizePoints(sample.positions, count);
  const color = opts.color || [1, 1, 1, 1];
  const scale = opts.scale == null ? 1 : opts.scale;
  const glow = !!opts.glow;
  const light = Math.max(0, Math.min(15, Math.round(opts.light || 0)));
  const life = opts.life == null ? -1 : Math.round(opts.life);

  // —— 逐点属性 ——
  // 节点图可以给每个点不同的缩放/颜色/寿命（`setAttr`、`ramp`、`colorGradient`…）。
  // 这些属性**必须编译进程序**：只把坐标烘进去的话，图里调好的大小与配色在游戏内会全丢，
  // 而预览里看得见——那是最容易骗过自己的那类缺陷（导出的源里写着 scale: 1）。
  //
  // 只在「确实有逐点差异」时才写数组：整批同值的属性留在 spawn 的标量参数里，
  // 免得为一条常量白白多写 n 个数。
  const A = sample.attrs || {};
  // 每个属性最终有两种可能：写数组（逐点不同）或写常量（整批同值/只有默认）。
  // 注意常量也要用**算出来的那个值**，不能用 opts 的默认值——否则「整批 scale=4」
  // 会被写成 scale: 1，图里调好的尺寸在游戏内就丢了（导出的源里看不出来，最难查）。
  const emitAttr = (name, defValue, o = {}) => {
    const src = A[name];
    const comps = o.comps || 1;
    if (!src || src.length !== count * comps) return { name, use: defValue, array: null };
    let anyDiff = false;
    for (let i = 0; i < src.length; i++) {
      if (Math.abs(src[i] - src[0]) > 1e-6) { anyDiff = true; break; }
    }
    if (!anyDiff) return { name, use: src[0], array: null };
    const q = o.quant || 1;
    const arr = new Array(src.length);
    for (let i = 0; i < src.length; i++) {
      let v = src[i];
      if (!Number.isFinite(v)) v = defValue;
      if (o.clamp01) v = Math.max(0, Math.min(1, v));
      arr[i] = Math.round(v * q);
    }
    return { name, use: defValue, array: { name, arr, q, comps } };
  };

  const attrSlots = {
    scale: emitAttr('scale', scale, { quant: 1000 }),
    glow: emitAttr('glow', glow ? 1 : 0, { quant: 1 }),
    light: emitAttr('light', light, { quant: 1 }),
    life: emitAttr('life', life, { quant: 1 }),
    color: emitAttr('color', null, { comps: 3, quant: 1000, clamp01: true }),
  };
  const arrays = Object.values(attrSlots).map(s => s.array).filter(Boolean);
  const literal = (name, fallbackText) => {
    const s = attrSlots[name];
    if (s.array) return null;
    if (s.use == null) return fallbackText;
    return numLit(s.use);
  };

  const lines = [];
  lines.push('// 由编辑器几何体编译生成：改物体参数后请重新导出，不要手改');
  lines.push(`// ${obj.id} ${obj.name || ''}｜图元 ${obj.params.primitive}｜采样 ${sample.method}@${obj.sampling.density}｜${count} 点`);
  lines.push(`// 坐标以 1/${QUANT} 格为单位的整数存储，运行时除以 ${QUANT}`);
  for (const a of arrays) {
    lines.push(`// ${a.name} 逐点存储，运行时除以 ${a.q}`);
  }
  lines.push(emitIntArray(c('X'), q.X));
  lines.push(emitIntArray(c('Y'), q.Y));
  lines.push(emitIntArray(c('Z'), q.Z));
  for (const a of arrays) lines.push(emitIntArray(at(a.name), a.arr));
  lines.push('');
  lines.push('func setup() {');
  lines.push('  let i = 0');
  lines.push(`  while (i < ${count}) {`);
  // 注意：脚本语言的解析器**不接受字面量的尾随逗号**，对象字面量（`{a:1,}`）与
  // 数组字面量（`[a,]`）都会报错。播放端是同一个解析器，不要指望它放宽。
  lines.push('    let p = this.spawn({');
  const colorArr = attrSlots.color.array;
  if (colorArr) {
    lines.push(`      color: [${at('color')}[i * 3] / ${colorArr.q}, ${at('color')}[i * 3 + 1] / ${colorArr.q}, ${at('color')}[i * 3 + 2] / ${colorArr.q}, 1],`);
  } else {
    const cc = attrSlots.color.use;
    lines.push(`      color: [${numLit(cc == null ? color[0] : cc)}, ${numLit(cc == null ? color[1] : cc)}, ${numLit(cc == null ? color[2] : cc)}, ${numLit(cc == null ? color[3] : 1)}],`);
  }
  lines.push(`      scale: ${attrRef(attrSlots, 'scale', numLit(scale))},`);
  lines.push(`      glow: ${attrRef(attrSlots, 'glow', glow ? 'true' : 'false', true)},`);
  lines.push(`      light: ${attrRef(attrSlots, 'light', String(light))},`);
  lines.push(`      life: ${attrRef(attrSlots, 'life', String(life))}`);
  lines.push('    })');
  lines.push('    p.position = [');
  lines.push(`      ${c('X')}[i] / ${QUANT},`);
  lines.push(`      ${c('Y')}[i] / ${QUANT},`);
  lines.push(`      ${c('Z')}[i] / ${QUANT}`);
  lines.push('    ]');
  lines.push('    i = i + 1');
  lines.push('  }');
  lines.push('}');

  const body = lines.join('\n');
  // 指令数粗估：循环体约 30 条 + 每点若干
  const instructions = count * 30 + count * 3;
  if (instructions > MAX_INSTRUCTIONS) {
    return {
      ok: false,
      reason: `估算指令数 ${Math.round(instructions)} 超过上限 ${MAX_INSTRUCTIONS}；请降低采样密度`,
      stats: { particles: count, instructions: Math.round(instructions) },
    };
  }

  return {
    ok: true,
    source: body,
    stats: {
      particles: count,
      chars: body.length,
      instructions: Math.round(instructions),
      quantError: q.quantError,
      quantStep: 1 / QUANT,
    },
  };
}

// —— 程序化采样编译（§19：不烘坐标，让游戏内现算） ——

/**
 * 把「图元 + 表面采样」编译成**程序化**的生成程序。
 *
 * 与 `compileMeshObject`（烘焙逐点坐标）的分工：
 *   - 这里只把**顶点表 / 三角形表 / 面积累计表**写进程序，三者的大小只与几何有关、
 *     **与点数无关**；每个点由 `hash(seed, i*8+lane)` 现算出重心坐标再插值。
 *   - 因此 5 万点的物件的程序体积与 96 点的一样大——这是 D3「不烘焙」的兑现点。
 *
 * 与烘焙版的等价性由 `test/sample-program.test.js` 保证：把生成的程序丢进真实脚本运行时
 * 跑，与编辑器侧的采样逐点比对（误差上限 = 顶点量化步长的一半）。
 *
 * @param {object} obj 物体
 * @param {object} geo 几何（buildPrimitiveGeometry 的产物）
 * @param {object} opts { density, seed, jitter, maxParticles, ...发射设置 }
 * @returns {{ok:boolean, source?:string, reason?:string, stats?:object}}
 */
export function compileProceduralSample(obj, geo, opts = {}) {
  const density = Math.max(0.0001, Number(opts.density) || 8);
  const seed = (Number(opts.seed) | 0) || 0;
  const method = (obj.sampling && obj.sampling.method) || 'surface';
  const wantEdge = method === 'edge';
  const wantVertex = method === 'vertex';
  const wantVoxel = method === 'voxel';
  // 棱采样默认不抖：棱线特效要的是干净的一条线（面板默认也是 0）
  // 表面采样默认**规则**（jitter=0 是格点）；棱采样默认 0 也一样（沿棱均分）
  const jitter = opts.jitter == null ? 0 : opts.jitter;
  const maxParticles = opts.maxParticles == null ? MAX_PARTICLES : opts.maxParticles;

  // 体素：格点 + 闭式内外判定。判定表达式由图元参数生成（两边共用同一个生成器）。
  const insideExpr = wantVoxel ? voxelInsideExpr(obj.params.primitive, obj.params) : null;
  const shellOnly = !!(obj.sampling && obj.sampling.shellOnly);
  if (wantVoxel && !insideExpr) {
    // 网格 / 曲线没有闭式判定：程序化这条路走不通。**不要**悄悄烘坐标——
    // 由调用方（export-objects）决定退回烘焙，并把原因报给用户。
    return { ok: false, reason: '这个图元没有闭式内外判定，体素填充只能烘焙', stats: { particles: 0, procedural: true } };
  }

  // 表与循环体都来自 `sample-program.js`：那份模块同时持有 JS 版与程序版，
  // 两边共用公式与常量，所以「预览 = 导出 = 游戏内」是结构上的事实（§19）。
  let gen;
  if (wantVoxel) gen = voxelSamplerSource(voxelSampleTables(geo, density), { seed, insideExpr, shellOnly });
  else if (wantVertex) gen = vertexSamplerSource(vertexSampleTables(geo));
  else if (wantEdge) gen = edgeSamplerSource(edgeSampleTables(geo, density), { seed, jitter });
  else {
    // 多摆放合并（§4.3「一份程序多份摆放」）：同一份点云摆 N 次，程序只有一份。
    // 顺序必须是「摆放优先」——与今天逐物体拼接程序的顺序一致，否则
    // 「预览 = 导出逐点一致」的断言会挂（预览是按物体顺序求值的）。
    const places = Array.isArray(opts.placements) && opts.placements.length > 1 ? opts.placements : null;
    const src = places
      ? surfaceSamplerSource(surfaceSampleTables(geo, density), {
        seed, jitter, idxExpr: 'ii',
        addX: 'st_cx[st_pl]', addY: 'st_cy[st_pl]', addZ: 'st_cz[st_pl]',
      })
      : surfaceSamplerSource(surfaceSampleTables(geo, density), { seed, jitter });
    if (places) {
      // 中心表：三步都写进常量（与 st_p 同一套字面量规则）
      const col = (k) => places.map(pl => numLit(pl[k])).join(',');
      src.consts.push('const st_cx = [' + col(0) + ']');
      src.consts.push('const st_cy = [' + col(1) + ']');
      src.consts.push('const st_cz = [' + col(2) + ']');
    }
    gen = src;
    gen.placements = places ? places.length : 1;
  }
  const count = gen.count * (gen.placements || 1);
  if (count === 0) return { ok: false, reason: '采样结果为空（物体没有任何点）' };
  if (count > maxParticles) {
    return {
      ok: false,
      reason: `粒子数 ${count} 超过上限 ${maxParticles}；请降低采样密度或减小尺寸`,
      stats: { particles: count, procedural: true },
    };
  }
  // 体素的「点数」是格点上限，真实点数取决于判定——预算按上限报，宁可保守
  const head = wantVoxel ? `${count} 格点` : `${count} 点`;

  const color = opts.color || [1, 1, 1, 1];
  const scale = opts.scale == null ? 1 : opts.scale;
  const glow = !!opts.glow;
  const light = Math.max(0, Math.min(15, Math.round(opts.light || 0)));
  const life = opts.life == null ? -1 : Math.round(opts.life);

  const METHOD_LABEL = { edge: '棱', vertex: '顶点', voxel: '体素', surface: '表面' };
  const lines = [];
  lines.push('// 由编辑器编译生成：改物体参数后请重新导出，不要手改');
  lines.push(`// ${obj.id} ${obj.name || ''}｜图元 ${obj.params.primitive}｜程序化${METHOD_LABEL[method] || '表面'}采样 density=${density}｜${head}${gen.placements > 1 ? `｜合并 ${gen.placements} 份摆放` : ''}`);
  lines.push('// 数据表的大小只与几何有关（与点数无关）；每个点由 hash 现算，不烘坐标');
  for (const cst of gen.consts) lines.push(cst);
  lines.push('');
  lines.push('func setup() {');
  lines.push(wantVoxel ? '  let st_k = 0' : '  let i = 0');
  if (gen.placements > 1) {
    // 摆放优先：i 走满一遍才换下一个中心（点序与逐物体拼接一致）
    lines.push(`  let st_per = ${gen.count}`);
  }
  lines.push(`  while (${wantVoxel ? 'st_k' : 'i'} < ${count}) {`);
  if (gen.placements > 1) {
    lines.push('    let st_pl = floor(i / st_per)');
    lines.push('    let ii = i - st_pl * st_per');
  }
  // 体素的结构与其它三种**不同**：先算候选格点的坐标（`gen.body`），
  // 判内外通过后才 spawn。顺序写反的话条件里引用 `st_x` 会报
  // 「unknown variable 'st_x'」（测试抓到的）。
  if (gen.cond) {
    for (const b of gen.body) lines.push('    ' + b);
    lines.push(`    if (${gen.cond}) {`);
  }
  const ind = gen.cond ? '      ' : '    ';
  lines.push(`${ind}let p = this.spawn({`);
  lines.push(`${ind}  color: [${numLit(color[0])}, ${numLit(color[1])}, ${numLit(color[2])}, ${numLit(color[3])}],`);
  lines.push(`${ind}  scale: ${numLit(scale)},`);
  lines.push(`${ind}  glow: ${glow ? 'true' : 'false'},`);
  lines.push(`${ind}  light: ${light},`);
  lines.push(`${ind}  life: ${life}`);
  lines.push(`${ind}})`);
  if (!gen.cond) for (const b of gen.body) lines.push(ind + b);
  lines.push(`${ind}p.position = [st_x, st_y, st_z]`);
  if (gen.cond) lines.push('    }');
  lines.push(`    ${wantVoxel ? 'st_k = st_k + 1' : 'i = i + 1'}`);
  lines.push('  }');
  lines.push('}');

  const body = lines.join('\n');
  // 指令数口径见 export-objects.js 的注释：setup 是**一次性**开销，与 process 的
  // 「每帧 × 粒子数」不是一回事，所以两条路各报各的。
  // 每点约 45 条：选三角形（hash + 线性扫累计表）+ 两个重心分量 + 三次插值。
  const instructions = count * 45;
  if (instructions > MAX_INSTRUCTIONS) {
    return {
      ok: false,
      reason: `估算指令数 ${Math.round(instructions)} 超过上限 ${MAX_INSTRUCTIONS}（每点约 45 条，上限约 ${Math.floor(MAX_INSTRUCTIONS / 45)} 点）；请降低采样密度`,
      stats: { particles: count, instructions: Math.round(instructions), procedural: true },
    };
  }

  return {
    ok: true,
    source: body,
    stats: {
      particles: count,
      chars: body.length,
      instructions: Math.round(instructions),
      quantError: 0.5 / VERT_QUANT,
      quantStep: 1 / VERT_QUANT,
      procedural: true,
      // 便于面板与测试断言「没烘坐标」：数据表里最多这些个数
      tableNumbers: gen.tableNumbers,
    },
  };
}

// —— 往返自检 ——
// 「所见即所得」的机器可验证形式：解码回来的点与编辑器中采样的点差多少。
// 容差按**逐轴**半个量化步长：三维欧氏距离最坏是 √3 倍，直接拿 0.5/QUANT 比会误报。
export function verifyRoundTrip(sample, quantized, tol) {
  let worst = 0;
  for (let i = 0; i < sample.count; i++) {
    const dx = Math.abs(sample.positions[i * 3] - quantized.decoded[i * 3]);
    const dy = Math.abs(sample.positions[i * 3 + 1] - quantized.decoded[i * 3 + 1]);
    const dz = Math.abs(sample.positions[i * 3 + 2] - quantized.decoded[i * 3 + 2]);
    worst = Math.max(worst, Math.max(dx, dy, dz));
  }
  const limit = tol == null ? 0.5 / QUANT + 1e-9 : tol;
  return { maxError: worst, withinQuant: worst <= limit };
}

// 图元参数与几何的一致性检查（导出前跑，避免用户看到「改了没生效」）
export function objectGeometry(obj) {
  return coerceParams(obj.params.primitive, obj.params);
}
