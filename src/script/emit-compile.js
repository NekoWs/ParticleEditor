// 发射器 → 生成程序：把「形状 + 发射器 + 行为 + 关键帧轨道 + 上色点」编译成 pdraw 脚本。
// setup 初始化排布，错峰时按刻继续生成；process 逐粒子改位置/颜色/缩放。逐粒子随机使用 hash(seed, i*8+lane)。

import { coerceEmitter, emitterCount, coerceBehavior, AXIS_INDEX, EMITTER_PARAMS } from './emitters.js';
import { isCurve, compileCurve } from './curves.js';
import { HASH_LANE_COUNT } from './rand.js';
import { pointListSource } from '../project/point-sets.js';
import { checkMorphOptions } from './morph.js';
import { parseLightShape, parseLightIntensity, activeLightFields, LIGHT_SHAPE_FIELDS, lightSegment } from './particle-light.js';
import { EASINGS } from '../state/constants.js';

const F = (v) => {
  if (!Number.isFinite(v)) return '0';
  if (Number.isInteger(v)) return String(v);
  // 7 位有效小数：比 4 位长一点，但避免累加跑偏（螺旋每步角 8π/1600 只写 4 位，
  // 1600 步累计偏差 0.72 格——逐粒子比对才暴露）。
  const s = Number(v.toPrecision(8));
  return String(s);
};

// 同样的种子给同样的随机：生成程序里不准用 random()（不可复现），用播放端的 hash(seed, salt)
// （MurmurHash3 终结器，返回 [0,1)），逐粒子取 hash(seed, i*8+lane)，两端结果完全相同。
// 步长 8（lane 数）与 rand.js 的 HASH_LANES 同源：步长 3 会让不同 lane 的 salt 撞一起
// （i·3+3 = (i+1)·3+0）；两处式子各写一份，只改一边会悄悄跑偏。
const LANE = { r: 1, theta: 2, phi: 3, jx: 4, jy: 5, jz: 6, life: 7, scale: 8 };
const HASH_LANES = HASH_LANE_COUNT;

// 逐粒子随机 [0,1)：`hash(seed, i*8+lane)`
function hashAt(seed, lane, idxExpr = 'i') {
  return `hash(${seed | 0}, ${idxExpr} * ${HASH_LANES} + ${lane})`;
}

// 把 [0,1) 的三条 lane 变成单位球面上的一个方向（等面积分布，不像经纬网那样堆两极）。
// 用 sqrt 做半径补偿、cos/sin 做方位，只用到 sqrt/cos/sin 与四则。
function emitDir(aExpr, bExpr, _cExpr) {
  const aa = `(${aExpr} * 6.2831853)`;
  const bb = `(${bExpr} * 2 - 1)`;
  const rr = `sqrt(max(0, 1 - ${bb} * ${bb}))`;
  return [`(${rr} * cos(${aa}))`, bb, `(${rr} * sin(${aa}))`];
}

// 伪随机表达式（同样的输入给同样的结果）：jitter>0 时才有意义。
function randomizeExpr(baseExpr, jitter, randExpr) {
  if (!(jitter > 0)) return baseExpr;
  return `((${baseExpr}) * (1 + ${F(jitter)} * (${randExpr} - 0.5) * 2))`;
}

// 各轴排布尺寸（世界单位）：行为用它把 p.position 换算成「以排布中心为零点、宽度缩到 1」的坐标。
// 轴上没有位置概念的排布给 0，行为读到 0 当常量处理。
function placementSpan(em) {
  const r = Number(em.radius) || 0;
  const size = Number(em.size) || 0;
  switch (em.placement) {
    case 'pointset': {
      const points = em.pointSet.points;
      const span = d => {
        const coords = points.map(p => p[d]);
        return Math.max(...coords) - Math.min(...coords);
      };
      return { x: span(0), y: span(1), z: span(2) };
    }
    case 'grid': return { x: Number(em.spanX) || 0, y: 0, z: Number(em.spanZ) || 0 };
    case 'line': return { x: Number(em.length) || 0, y: 0, z: 0 };
    // 环/球：位置在半径 r 的圆/球面上，直径 2r 才是「宽度」
    case 'ring': return { x: r * 2, y: 0, z: r * 2 };
    case 'sphere':
    case 'ball': return { x: r * 2, y: r * 2, z: r * 2 };
    // 圆盘：半径方向的范围是 2r（中心到边缘），方位角行为里用不到
    case 'disc': return { x: r * 2, y: 0, z: r * 2 };
    case 'lattice': {
      return { x: Number(em.sizeX) || 0, y: Number(em.sizeY) || 0, z: Number(em.sizeZ) || 0 };
    }
    default: return { x: size, y: size, z: size };
  }
}

// 数值参数：字面量或时序曲线。与粒子无关的一律在循环外求值一次，循环内只引用变量。
// 返回 { pre: 循环外语句, expr: 循环内表达式 }。
function resolveNum(raw, ctx, segment = null) {
  if (!isCurve(raw)) return { pre: [], expr: F(Number(raw) || 0) };
  const v = ctx.name('cv');
  // tVar 传 null = 时间表达式内联：这里要「循环外求一次、循环内引用变量」，内联进 let v = … 一次即可。
  // 曲线自带的查表 pre（缓动 LUT）一并透传。
  const { pre, expr } = compileCurve(raw, 'this.time', null, (base) => ctx.name(base), segment);
  return { pre: [...pre, `let ${v} = ${expr}`], expr: v };
}

/**
 * 排布 → setup 算位置的语句 + 从位置反推缩到 0..1 坐标的表达式。
 *
 * u/v/w 是 [0,1] 占比。行为从 p.position 反推（位置是唯一可靠的值，任何几何源都能给出来），
 * 不依赖粒子自定义字段；序号不反推（process 里位置会被行为改掉），由 spawn 写进 `ix`。
 *
 * @returns {{lines:string[], u:string, v:string, w:string, pos:(u,v,w)=>string[]}}
 */
function emitPlacement(em, n) {
  const lines = [];
  const put = (s) => lines.push(s);
  // 读位置一律用分量访问 `.x/.y/.z`：脚本 VM 不支持对取回来的 vec3 值取索引
  // （`p.position[0]` 会报 "index access requires an array…"），分量访问才是惯用写法。
  const PX = 'p.position.x', PY = 'p.position.y', PZ = 'p.position.z';

  if (em.placement === 'grid') {
    const cols = Math.max(1, em.cols | 0);
    const rows = Math.max(1, Math.ceil(n / cols));
    put(`let cols = ${cols}`);
    put(`let rows = ${rows}`);
    put('let u = (i % cols) / max(1, cols - 1)');
    put('let v = floor(i / cols) / max(1, rows - 1)');
    return {
      lines,
      u: `(${PX} / ${F(em.spanX)} + 0.5)`,
      v: `(${PZ} / ${F(em.spanZ)} + 0.5)`,
      w: '0',
      pos: (u, v) => [`(${F(em.spanX)} * (${u} - 0.5))`, '0', `(${F(em.spanZ)} * (${v} - 0.5))`],
      rawPos: (u, v) => [`(${F(em.spanX)} * (${u} - 0.5))`, '0', `(${F(em.spanZ)} * (${v} - 0.5))`],
    };
  }

  if (em.placement === 'line') {
    // n=1 时除数为 1（i/1）：i/0 是 VM 硬错误，点位 1 的直线会跑不起来（踩过）。
    const d = Math.max(1, n - 1);
    put(`let u = i / ${d}`);
    return {
      lines,
      u: `(${PX} / ${F(em.length)} + 0.5)`,
      v: '0', w: '0',
      pos: (u) => [`(${F(em.length)} * (${u} - 0.5))`, '0', '0'],
      rawPos: (u) => [`(${F(em.length)} * (${u} - 0.5))`, '0', '0'],
    };
  }

  if (em.placement === 'ring') {
    put(`let u = i / ${n}`);
    return {
      lines,
      // 环：u 是绕 Y 轴的角度比例（0..1），行为用它做相位
      u: `(atan2(${PZ}, ${PX}) / 6.2831853 + 0.5)`,
      v: '0', w: '0',
      pos: (u) => [
        `(${F(em.radius)} * sin(6.2831853 * ${u}))`,
        F(em.y),
        `(${F(em.radius)} * cos(6.2831853 * ${u}))`,
      ],
      rawPos: (u) => [
        `(${F(em.radius)} * sin(6.2831853 * ${u}))`,
        F(em.y),
        `(${F(em.radius)} * cos(6.2831853 * ${u}))`,
      ],
    };
  }

  if (em.placement === 'pointset') {
    return { lines: ['let sample = samples[i]'], pos: () => ['sample.x', 'sample.y', 'sample.z'] };
  }
  if (em.placement === 'point') {
    return { lines, u: '0', v: '0', w: '0', pos: () => ['0', '0', '0'], rawPos: () => ['0', '0', '0'] };
  }

  // disc/sphere/ball/cube/volume：hash(seed, i) 分布（同样的种子给同样的分布，两端结果完全相同）。
  put(`let h0 = ${hashAt(em.seed, 1)}`);
  put(`let h1 = ${hashAt(em.seed, 2)}`);
  put(`let h2 = ${hashAt(em.seed, 3)}`);

  if (em.placement === 'disc') {
    put('let rr = sqrt(h0)');
    put(`let u = rr * ${F(em.radius)}`);
    put('let v = 6.2831853 * h1');
    return {
      lines,
      u: `(sqrt(${PX} * ${PX} + ${PZ} * ${PZ}) / ${F(em.radius)})`,
      v: `(atan2(${PZ}, ${PX}) / 6.2831853)`,
      w: '0',
      pos: (u, v) => [`(${u} * cos(${v}))`, '0', `(${u} * sin(${v}))`],
      rawPos: (u, v) => [`(${u} * cos(${v}))`, '0', `(${u} * sin(${v}))`],
    };
  }

  if (em.placement === 'sphere') {
    // 球面分布：hash = 每条 lane 独立取 hash（默认，看着随机）；spiral = 纬度按序号均匀、经度按 turns 圈推进，可复刻有序的球面螺旋。
    if (em.place === 'spiral') {
      const turns = Math.max(1, em.turns | 0);
      // π 必须写到 8 位：3.1415927 的 θ 误差 1e-7，在 i=n/2 处 cos 跨零点符号翻掉，位置差 2 个半径（比对照差 5 格）。
      put('let th = 3.14159265358979 * i / ' + n);
      put('let zz = cos(th)');
      put(`let ang = ${F(6.2831853 * turns)} * i / ${n}`);
      put(`let u = ${F(em.radius)} * sin(th)`);
      put('let v = zz');
      put('let w = ang');
    } else {
      put('let zz = 2 * h0 - 1');
      put('let rr = sqrt(max(0, 1 - zz * zz))');
      put(`let u = ${F(em.radius)} * rr`);
      put('let v = zz');
      put('let w = 6.2831853 * h1');
    }
    return {
      lines,
      u: `(sqrt(${PX} * ${PX} + ${PZ} * ${PZ}) / max(1e-6, ${F(em.radius)}))`,
      v: `(${PY} / max(1e-6, ${F(em.radius)}))`,
      w: `(atan2(${PZ}, ${PX}) / 6.2831853)`,
      pos: (u, v, w) => [`(${u} * cos(${w}))`, `(${F(em.radius)} * ${v})`, `(${u} * sin(${w}))`],
      rawPos: (u, v, w) => [`(${u} * cos(${w}))`, `(${F(em.radius)} * ${v})`, `(${u} * sin(${w}))`],
    };
  }

  if (em.placement === 'ball') {
    // 实心球体：方向均匀 + 半径 cbrt 补偿（体积内均匀）；只用 sqrt/cos/sin/pow（pow(x,1/3) 播放端有内建）。
    put('let zz = 2 * h0 - 1');
    put('let rr = sqrt(max(0, 1 - zz * zz))');
    put(`let rr3 = pow(h2, ${F(1 / 3)})`);
    put(`let u = ${F(em.radius)} * rr * rr3`);
    put(`let v = ${F(em.radius)} * zz * rr3`);
    put('let w = 6.2831853 * h1');
    return {
      lines,
      u: `(sqrt(${PX} * ${PX} + ${PZ} * ${PZ}) / max(1e-6, ${F(em.radius)}))`,
      v: `(${PY} / max(1e-6, ${F(em.radius)}))`,
      w: `(atan2(${PZ}, ${PX}) / 6.2831853)`,
      pos: (u, v, w) => [`(${u} * cos(${w}))`, v, `(${u} * sin(${w}))`],
      rawPos: (u, v, w) => [`(${u} * cos(${w}))`, v, `(${u} * sin(${w}))`],
    };
  }

  if (em.placement === 'lattice') {
    // 规则立方点阵：序号 → (ix,iy,iz) → 位置；x 变化最快、z 最慢（与原示例的 index 分解同序）。
    const side = Math.max(2, em.n | 0);
    const d = side - 1;
    put(`let ix = i % ${side}`);
    put(`let iy = floor(i / ${side}) % ${side}`);
    put(`let iz = floor(i / ${side * side})`);
    put(`let u = ix / ${d}`);
    put(`let v = iy / ${d}`);
    put(`let w = iz / ${d}`);
    return {
      lines,
      u: `(${PX} / ${F(em.sizeX)} + 0.5)`,
      v: `(${PY} / ${F(em.sizeY)} + 0.5)`,
      w: `(${PZ} / ${F(em.sizeZ)} + 0.5)`,
      pos: (u, v, w) => [
        `(${F(em.sizeX)} * (${u} - 0.5))`,
        `(${F(em.sizeY)} * (${v} - 0.5))`,
        `(${F(em.sizeZ)} * (${w} - 0.5))`,
      ],
      rawPos: (u, v, w) => [
        `(${F(em.sizeX)} * (${u} - 0.5))`,
        `(${F(em.sizeY)} * (${v} - 0.5))`,
        `(${F(em.sizeZ)} * (${w} - 0.5))`,
      ],
    };
  }

  // cube / volume：立方体内均匀点（此阶段两者同解）
  put(`let u = ${F(em.size)} * (h0 - 0.5)`);
  put(`let v = ${F(em.size)} * (h1 - 0.5)`);
  put(`let w = ${F(em.size)} * (h2 - 0.5)`);
  return {
    lines,
    u: `(${PX} / ${F(em.size)} + 0.5)`,
    v: `(${PY} / ${F(em.size)} + 0.5)`,
    w: `(${PZ} / ${F(em.size)} + 0.5)`,
    pos: (u, v, w) => [u, v, w],
    rawPos: (u, v, w) => [u, v, w],
  };
}

// 关键帧轨道 → 曲线对象（编译侧统一入口：一段轨道要么是常量，要么是 keys 曲线）。
// kf: [[ms, value, easing?], …]，已排序；单帧 = 常量，多帧 = keys 曲线（缓动看第 3 位）。
export function trackToCurve(kf) {
  const keys = Array.isArray(kf)
    ? kf.filter(k => Array.isArray(k) && k.length >= 2 && Number.isFinite(Number(k[0]))).sort((a, b) => a[0] - b[0])
    : [];
  if (keys.length === 0) return null;
  if (keys.length === 1) return keys[0][1];
  return { type: 'keys', keys: keys.map(k => [k[0], k[1], k[2]]) };
}

// 行为 → process 循环体语句。临时变量名必须在整个 process 块上唯一（多个行为共用循环体，
// 各自声明 `let ph` 会触发 duplicate declaration）。返回 { pre, body }：pre 循环外、body 循环内。
function emitBehavior(bhv, ctx) {
  const { name } = ctx;

  // 行为里的位置：直接用 p.position / 排布尺寸（沿世界轴、排布中心为零点），不经过 u/v/w，
  // 绕开「轴↔分量」这层容易搞错的映射。
  const spanOf = ctx.span || {};
  const posOf = (axis) => {
    const span = spanOf[axis];
    const f = axis === 'x' ? 'p.position.x' : (axis === 'y' ? 'p.position.y' : 'p.position.z');
    // 排布在该轴上没有位置概念（span 为 0）时给 0：行为里得到常量，不影响其它轴
    if (!(span > 0)) return '0';
    return span === 1 ? f : `(${f} / ${F(span)})`;
  };
  const p = bhv.params;
  const pre = [];
  const body = [];
  const put = (s) => body.push('    ' + s);
  const ai = AXIS_INDEX[p.axis] ?? 1;
  const AX = ['x', 'y', 'z'][ai];
  // 参数可以是曲线：在循环外求一次，循环内只引用变量
  const num = (key, segment) => {
    const r = resolveNum(p[key], ctx, segment);
    for (const s of r.pre) pre.push('  ' + s);
    return r.expr;
  };

  if (bhv.type === 'wave') {
    // 波形起伏：位移 = amp · sin(x·freq + t) · cos(z·freq − 0.8t)。
    // 位置赋值写完整数组而不是 p.position[i]（取回来的 vec3 不支持索引）。
    const amp = num('amp'), freq = num('freq'), speed = num('speed');
    const ph = name('ph'), wv = name('wv');
    put(`let ${ph} = this.time / 400 * ${speed}`);
    put(`let ${wv} = ${amp} * sin(${posOf('x')} * ${freq} + ${ph}) * cos(${posOf('z')} * ${freq} - ${ph} * 0.8)`);
    const c = ['p.position.x', 'p.position.y', 'p.position.z'];
    c[ai] = wv;
    put(`p.position = [${c[0]}, ${c[1]}, ${c[2]}]`);
    return { pre, body };
  }
  if (bhv.type === 'spin') {
    put(`p.rotation.${AX} = p.rotation.${AX} + ${num('speed')} * dt / 1000`);
    return { pre, body };
  }
  if (bhv.type === 'spectrum') {
    // 谱色 = 底色 + 各通道摆幅 × 波形；R 相位沿排布 X、G 沿 Z、B 用世界 Y（高度）。
    // spatial 是位置→相位倍率（波形疏密），phase 是整体相位偏移（对齐用）。
    const r = num('r'), g = num('g'), b = num('b'), speed = num('speed');
    const baseR = num('baseR'), baseG = num('baseG'), baseB = num('baseB');
    const spatial = num('spatial'), phase = num('phase');
    const ph = name('ph');
    put(`let ${ph} = this.time / 400 * ${speed} + ${phase}`);
    put(`p.color = [clamp(${baseR} + ${r} * sin(${posOf('x')} * ${spatial} + ${ph}), 0, 1), clamp(${baseG} + ${g} * cos(${posOf('z')} * ${spatial} - ${ph}), 0, 1), clamp(${baseB} + ${b} * sin(p.position.y), 0, 1), 1]`);
    return { pre, body };
  }

  // —— 随机类行为：随机源是 `hash(seed, index*8+lane)`，不是 random() ——
  const irand = (lane) => hashAt(ctx.seed, LANE[lane], ctx.idx);
  const srand = (lane) => `(${irand(lane)} * 2 - 1)`;

  if (bhv.type === 'gravity') {
    // 只做「向下的加速度 + 速度积分」，不掺阻力（阻力是独立的 drag 行为）。
    const g = num('g');
    const dv = `(${g} * dt / 1000)`;
    put(`p.velocity = [p.velocity.x, p.velocity.y + ${dv}, p.velocity.z]`);
    put('p.position = [p.position.x + p.velocity.x * dt / 1000, p.position.y + p.velocity.y * dt / 1000, p.position.z + p.velocity.z * dt / 1000]');
    return { pre, body };
  }

  if (bhv.type === 'drag') {
    // 速度按帧衰减：乘性衰减比线性减法稳定，factor 大时因子归 0 不会反向加速。
    // 要「重力 + 阻力」就排在 gravity 后（列表顺序 = 执行顺序）。
    const factor = num('factor');
    const k = name('dk');
    put(`let ${k} = max(0, 1 - ${factor} * dt / 1000)`);
    put(`p.velocity = [p.velocity.x * ${k}, p.velocity.y * ${k}, p.velocity.z * ${k}]`);
    return { pre, body };
  }

  if (bhv.type === 'spray') {
    // 从中心向外迸发。方向优先取粒子自定义字段 `dx/dy/dz`（spawn 时写好的**基础方向**），
    // 没有才退回「位置相对中心」。
    const sp = num('speed'), spread = num('spread');
    const center = ctx.center();
    const [cxe, cye, cze] = center;
    const cx = name('cx'), cy = name('cy'), cz = name('cz');
    const dx = name('dx'), dy = name('dy'), dz = name('dz');
    const dl = name('dl');
    put(`let ${cx} = ${cxe}`);
    put(`let ${cy} = ${cye}`);
    put(`let ${cz} = ${cze}`);
    const jx = srand('jx'), jy = srand('jy'), jz = srand('jz');
    put(`let ${dx} = (p.dx == undefined ? p.position.x - ${cx} : p.dx) * (1 + ${spread} * ${jx})`);
    put(`let ${dy} = (p.dy == undefined ? p.position.y - ${cy} : p.dy) * (1 + ${spread} * ${jy})`);
    put(`let ${dz} = (p.dz == undefined ? p.position.z - ${cz} : p.dz) * (1 + ${spread} * ${jz})`);
    put(`let ${dl} = max(1e-6, sqrt(${dx} * ${dx} + ${dy} * ${dy} + ${dz} * ${dz}))`);
    put(`p.velocity = [${dx} / ${dl} * ${sp}, ${dy} / ${dl} * ${sp}, ${dz} / ${dl} * ${sp}]`);
    put('p.position = [p.position.x + p.velocity.x * dt / 1000, p.position.y + p.velocity.y * dt / 1000, p.position.z + p.velocity.z * dt / 1000]');
    return { pre, body };
  }

  // —— 关键帧轨道编译成的「伪行为」（类型 __ 前缀，不来自 BEHAVIORS）——
  if (bhv.type === '__gate') {
    // 数量/大小控制：绝对赋值（基础缩放 p.sx × 大小曲线 × 显隐），见 compileEmitter 注释。
    const sc = num('sc'), ct = num('ct');
    const total = Math.max(1, Math.round(Number(p.n) || 0));
    if (ctx.placement === 'ring') {
      // 环：按 ix 前缀显隐，配合 __evenRing 每帧把排布角重排成 i/ct，任意 count(t) 下等距满铺。
      // sr（黄金分割登场顺序）在环上的间隙只能「一步/两步」交替（1:φ），间距不一致。
      const ctf = `floor(max(1, ${ct}))`;
      put(`p.scale = p.sx * (p.ix == undefined ? (0 < ${ct} ? ${sc} : 0) : (0 < ${ct} && p.ix < ${ctf} ? ${sc} : 0))`);
    } else {
      // 其它排布（随机铺点/网格/直线）：有 sr（均匀登场顺序）时按 sr 选前 count 个，
      // 而不是按 ix 前缀——关键帧路径在任意 count(t) 下也均匀铺满，与静态数量同观感。
      put(`p.scale = p.sx * (p.ix == undefined ? (0 < ${ct} ? ${sc} : 0) : (p.sr == undefined ? (p.ix < ${ct} ? ${sc} : 0) : (p.sr * ${total} < ${ct} ? ${sc} : 0)))`);
    }
    return { pre, body };
  }
  if (bhv.type === '__opacity') {
    const a = num('v');
    put(`p.color = [p.color.r, p.color.g, p.color.b, clamp(${a}, 0, 1)]`);
    return { pre, body };
  }
  if (bhv.type === '__lightIntensity') {
    put(`p.lightIntensity = max(0, ${num('v')})`);
    return { pre, body };
  }
  if (bhv.type === '__lightShape') {
    const values = LIGHT_SHAPE_FIELDS.map(({ key }) => num(key, lightSegment(key, p.shape, p.tracks)));
    values[2] = `min(${values[2]}, ${values[1]})`;
    const shape = name('shape');
    pre.push(`  let ${shape} = [${values.join(', ')}, ${JSON.stringify(p.shape[6])}]`);
    put(`p.lightShape = ${shape}`);
    return { pre, body };
  }
  if (bhv.type === '__lifeEnvelope') {
    if (p.enterStyle !== 'none') {
      const age = name('ageMs');
      put(`let ${age} = this.time - p.birthMs`);
      const curve = { type: 'keys', keys: [[0, 0], [p.enterTicks * 50, 1, p.ease]] };
      const { pre: table, expr } = compileCurve(curve, age, null, name);
      for (const line of table) pre.push('  ' + line);
      put(`let entry = max(0, ${expr})`);
      if (p.enterStyle !== 'fade') put('p.scale = p.scale * entry');
      if (p.enterStyle !== 'grow') put('p.color.a = p.color.a * entry');
    }
    if (p.exitTicks > 0) {
      put(`let leftMs = this.duration > 0 ? max(0, this.duration - this.time) : ${p.exitTicks * 50}`);
      put('if (p.life >= 0) { leftMs = min(leftMs, p.life) }');
      put(`p.color.a = p.color.a * clamp(leftMs / ${p.exitTicks * 50}, 0, 1)`);
    }
    return { pre, body };
  }
  if (bhv.type === '__color') {
    const r = num('r'), g = num('g'), b = num('b');
    put(`p.color = [clamp(${r}, 0, 1), clamp(${g}, 0, 1), clamp(${b}, 0, 1), p.color.a]`);
    return { pre, body };
  }
  if (bhv.type === '__layerPos') {
    // 层位移轨道：每帧加「本帧值 − 上一帧值」的增量（不与行为的位置改写打架），上一帧值存 __posPrevX/Y/Z。
    // 第一帧一次到位（取本帧值）：首帧记 0 会把常量/单帧轨道整个吞掉。
    const x = num('x'), y = num('y'), z = num('z');
    const dx = name('pdx'), dy = name('pdy'), dz = name('pdz');
    pre.push(`  let ${dx} = __posPrevX < -9000 ? (${x}) : (${x} - __posPrevX)`);
    pre.push(`  let ${dy} = __posPrevY < -9000 ? (${y}) : (${y} - __posPrevY)`);
    pre.push(`  let ${dz} = __posPrevZ < -9000 ? (${z}) : (${z} - __posPrevZ)`);
    pre.push('  __posPrevX = ' + x);
    pre.push('  __posPrevY = ' + y);
    pre.push('  __posPrevZ = ' + z);
    const delta = (value, offset) => ctx.staggered ? `(p.firstFrame ? (${value}) : ${offset})` : offset;
    put(`p.position = [p.position.x + ${delta(x, dx)}, p.position.y + ${delta(y, dy)}, p.position.z + ${delta(z, dz)}]`);
    return { pre, body };
  }
  if (bhv.type === '__colorPoints') {
    // 场景上色点：mix 点 = 加权平均（覆盖粒子色）；add 点 = 叠加到粒子色上。
    // 权重 w = max(0, 1 − dist/radius) · strength。所有点范围外（Σw = 0）保持原色。
    const points = p.points || [];
    let tw = '';                       // mix 点的权重和
    const sums = ['0', '0', '0'];      // mix 点的加权色和
    const adds = ['0', '0', '0'];      // add 点的加权色和
    points.forEach((cp) => {
      const r = Math.max(0.001, Number(cp.radius) || 2);
      const strength = Number.isFinite(Number(cp.strength)) ? Number(cp.strength) : 1;
      const cr = cp._rgb[0], cg = cp._rgb[1], cb = cp._rgb[2];
      const dx = `(p.position.x - ${F(cp.pos[0])})`;
      const dy = `(p.position.y - ${F(cp.pos[1])})`;
      const dz = `(p.position.z - ${F(cp.pos[2])})`;
      const w = name('cw');
      const wExpr = strength !== 1 ? ` * ${F(strength)}` : '';
      put(`let ${w} = max(0, 1 - sqrt(${dx} * ${dx} + ${dy} * ${dy} + ${dz} * ${dz}) / ${F(r)})${wExpr}`);
      if (cp.blend === 'add') {
        adds[0] = `(${adds[0]} + ${w} * ${F(cr)})`;
        adds[1] = `(${adds[1]} + ${w} * ${F(cg)})`;
        adds[2] = `(${adds[2]} + ${w} * ${F(cb)})`;
      } else {
        tw = tw ? `(${tw} + ${w})` : w;
        sums[0] = `(${sums[0]} + ${w} * ${F(cr)})`;
        sums[1] = `(${sums[1]} + ${w} * ${F(cg)})`;
        sums[2] = `(${sums[2]} + ${w} * ${F(cb)})`;
      }
    });
    const mixed = tw ? `(${sums[0]} / max(1e-6, ${tw}))` : null;
    if (points.length > 0) {
      const rExpr = mixed ? `(${mixed} + ${adds[0]})` : `(p.color.r + ${adds[0]})`;
      const gExpr = mixed ? `((${sums[1]} / max(1e-6, ${tw})) + ${adds[1]})` : `(p.color.g + ${adds[1]})`;
      const bExpr = mixed ? `((${sums[2]} / max(1e-6, ${tw})) + ${adds[2]})` : `(p.color.b + ${adds[2]})`;
      put(`p.color = [clamp(${rExpr}, 0, 1), clamp(${gExpr}, 0, 1), clamp(${bExpr}, 0, 1), p.color.a]`);
    }
    return { pre, body };
  }
  if (bhv.type === '__radius') {
    // 半径轨道：setup 按基础半径铺点（位置存进 p.bx/by/bz），这里每帧按 radius(t)/r0 缩放
    // 回基础排布再交行为——绝对赋值，不与行为的位移累积打架。
    const rr = resolveNum(p.v, ctx);
    for (const s of rr.pre) pre.push('  ' + s);
    const k = name('rk');
    pre.push(`  let ${k} = (${rr.expr}) / ${F(p.r0 > 0 ? p.r0 : 1)}`);
    put(`p.position = [p.bx * ${k}, p.by * ${k}, p.bz * ${k}]`);
    return { pre, body };
  }
  if (bhv.type === '__evenRing') {
    // 环 + 数量轨道：每帧把排布角重排成 i/ct（固定角 + 只靠显隐开关做不到等距，见 __gate）。
    // 绕环中心轴（Y 轴）旋转，y 分量不变，半径由基础位置自带。
    const ct = num('ct');
    const ctf = `floor(max(1, ${ct}))`;
    const total = Math.max(1, Math.round(Number(p.n) || 0));
    const ang = name('ra'), cs = name('rcs'), sn = name('rsn');
    const ix = '(p.ix == undefined ? 0 : p.ix)';
    if (p.fromBase) {
      // 有半径轨道：__radius 每帧把位置重置回基础排布（角 i/n、半径 radius(t)），
      // 这里每帧从基础角转到位角 i/ct，不需要上一帧计数。
      put(`let ${ang} = 6.2831853 * ${ix} * (1 / ${ctf} - ${F(1 / total)})`);
    } else {
      // 无半径轨道：增量式——只转「本帧布局角 − 上一帧布局角」的差，上一帧行为留下的
      // 位移（重力/喷射）跟着转，不会被重置回基础排布。差值在循环外算：__ringPrevC
      // 要在进入粒子循环前更新，循环内读到的必须是上一帧的值。
      const dct = name('rct');
      pre.push(`  let ${dct} = 1 / ${ctf} - 1 / __ringPrevC`);
      pre.push(`  __ringPrevC = ${ctf}`);
      const step = ctx.staggered ? `(p.firstFrame ? 1 / ${ctf} - ${F(1 / total)} : ${dct})` : dct;
      put(`let ${ang} = 6.2831853 * ${ix} * ${step}`);
    }
    put(`let ${cs} = cos(${ang})`);
    put(`let ${sn} = sin(${ang})`);
    // 方向：位置角用 atan2(x, z) 读，而 (x·cos − z·sin, x·sin + z·cos) 会把该角**减** ra——
    // 排布角要往 i/ct **加**（spawn 角是 i/n），所以按反向旋转：角 += ra。
    put(`p.position = [p.position.x * ${cs} + p.position.z * ${sn}, p.position.y, -p.position.x * ${sn} + p.position.z * ${cs}]`);
    return { pre, body };
  }
  if (bhv.type === '__center') {
    // 效果中心轨道：位置 += (center(t) − 基础 center)——容器里的 center 仍是静态基础值，
    // 动画部分由脚本算（播放端无需新字段）。
    const dx = name('cdx'), dy = name('cdy'), dz = name('cdz');
    const c = (key, base, varName) => {
      const r = resolveNum(p[key], ctx);
      for (const s of r.pre) pre.push('  ' + s);
      pre.push(`  let ${varName} = (${r.expr}) - ${F(base)}`);
    };
    c('x', p.bx || 0, dx);
    c('y', p.by || 0, dy);
    c('z', p.bz || 0, dz);
    put(`p.position = [p.position.x + ${dx}, p.position.y + ${dy}, p.position.z + ${dz}]`);
    return { pre, body };
  }
  if (bhv.type === '__layerRot') {
    // 层整体旋转：绕层中心（层位移后的原点）转位置，顺序 X→Y→Z（外旋）。
    // 轨道值是绝对角度（度），process 逐帧增量执行——直接按绝对角转会重复转；
    // 每帧只转「本帧与上一帧的角度差」（上一帧存 __rotPrevX/Y/Z，首帧差 = 当前角度一次到位）。
    // 只转位置、不动 p.rotation：自转管广告牌朝向，层旋转和它互不干扰，不会转两遍。
    const axes = ['x', 'y', 'z'];
    const s = {}, c = {};
    for (const a of axes) {
      const curve = p[a] != null ? p[a] : 0;
      const rr = resolveNum(curve, ctx);
      for (const s0 of rr.pre) pre.push('  ' + s0);
      const rn = name('rr' + a), sn = name('s' + a), cn = name('c' + a), dn = name('dr' + a);
      const prev = '__rotPrev' + a.toUpperCase();
      s[a] = sn; c[a] = cn;
      pre.push(`  let ${rn} = (${rr.expr}) * 0.0174532925199433`);
      pre.push(`  let ${dn} = ${prev} < -9000 ? ${rn} : (${rn} - ${prev})`);
      pre.push(`  ${prev} = ${rn}`);
      pre.push(`  let ${sn} = sin(${dn})`);
      pre.push(`  let ${cn} = cos(${dn})`);
      if (ctx.staggered) {
        s[a] = `(p.firstFrame ? sin(${rn}) : ${sn})`;
        c[a] = `(p.firstFrame ? cos(${rn}) : ${cn})`;
      }
    }
    const oc = {};
    for (const a of axes) {
      const curve = p['o' + a] != null ? p['o' + a] : 0;
      const rr = resolveNum(curve, ctx);
      for (const s0 of rr.pre) pre.push('  ' + s0);
      const on = name('oc' + a);
      oc[a] = on;
      pre.push(`  let ${on} = ${rr.expr}`);
    }
    const x0 = name('rx0'), y0 = name('ry0'), z0 = name('rz0');
    put(`let ${x0} = p.position.x - ${oc.x}`);
    put(`let ${y0} = p.position.y - ${oc.y}`);
    put(`let ${z0} = p.position.z - ${oc.z}`);
    // Rx
    const y1 = name('ry1'), z1 = name('rz1');
    put(`let ${y1} = ${y0} * ${c.x} - ${z0} * ${s.x}`);
    put(`let ${z1} = ${y0} * ${s.x} + ${z0} * ${c.x}`);
    // Ry
    const x2 = name('rx2'), z2 = name('rz2');
    put(`let ${x2} = ${x0} * ${c.y} + ${z1} * ${s.y}`);
    put(`let ${z2} = -${x0} * ${s.y} + ${z1} * ${c.y}`);
    // Rz
    const x3 = name('rx3'), y3 = name('ry3');
    put(`let ${x3} = ${x2} * ${c.z} - ${y1} * ${s.z}`);
    put(`let ${y3} = ${x2} * ${s.z} + ${y1} * ${c.z}`);
    put(`p.position = [${x3} + ${oc.x}, ${y3} + ${oc.y}, ${z2} + ${oc.z}]`);
    return { pre, body };
  }

  return { pre, body };
}

/**
 * 编译「形状 + 发射器 + 行为 + 关键帧轨道 + 上色点」为生成程序。
 * @param {object} rawShape { placement/…，或已 coerce 的发射器 }
 * @param {object[]} rawBehaviors 行为数组（可空；on:false 的会被过滤）
 * @param {{tracks?:object, colorPoints?:object[], pos?:number[], rot?:number[], centerTracks?:object, centerBase?:number[]}} [opts]
 *   关键帧轨道、上色点、层位移基值、层旋转（度）、效果级中心轨道与其基值
 * @returns {{ok:boolean, source?:string, reason?:string, stats?:object}}
 */
export function compileEmitter(rawShape, rawBehaviors = [], opts = {}) {
  const usesPointSet = rawShape?.placement === 'pointset';
  const em = coerceEmitter(usesPointSet ? { ...rawShape, placement: 'point' } : rawShape);
  // on:false 的行为不编译：导出侧会过滤，这里再拦一道，让预览等直接传行为数组的调用方也走同一套规则。
  const behaviors = rawBehaviors.filter(b => b && b.on !== false).map(coerceBehavior).filter(Boolean);
  const tracks = opts.tracks || {};
  let lightShape;
  let samples, morphCall;
  try {
    for (const key of ['enterStyle', 'enterEase', 'staggerTicks', 'enterTicks', 'exitTicks']) {
      const value = rawShape[key];
      if (value === undefined) continue;
      const spec = EMITTER_PARAMS[key];
      const valid = spec.options ? spec.options.includes(value) : Number.isInteger(value) && value >= spec.min && value <= spec.max;
      if (!valid) throw new Error('Invalid emitter ' + key);
    }
    if (usesPointSet) {
      em.placement = 'pointset';
      em.pointSet = rawShape.pointSet;
      samples = pointListSource(em.pointSet?.points);
      em.count = em.pointSet.points.length;
    }
    if (rawShape?.formation !== undefined) {
      const formation = rawShape.formation;
      checkMorphOptions(formation?.options);
      const options = Object.entries(formation.options).map(([k, v]) => k + ': ' + JSON.stringify(v));
      morphCall = '  morph(' + pointListSource(formation.target?.points) + ', {' + options.join(', ') + '})';
    }
    lightShape = parseLightShape(rawShape.lightShape === undefined ? [] : rawShape.lightShape);
    for (const [target, track] of Object.entries(tracks)) {
      if (!target.startsWith('lightShape.')) continue;
      const field = LIGHT_SHAPE_FIELDS.find(f => target === 'lightShape.' + f.key);
      if (!field || !Array.isArray(track?.kf)) throw new Error('Invalid lightShape track: ' + target);
      for (const frame of track.kf) {
        const value = frame?.[1];
        if (!Number.isFinite(value) || value < (field.min ?? -Infinity) || value > (field.max ?? Infinity)) {
          throw new Error('Invalid ' + target + ' keyframe');
        }
      }
    }
    parseLightIntensity(rawShape.lightIntensity === undefined ? 1 : rawShape.lightIntensity);
    for (const frame of tracks['emit.lightIntensity']?.kf || []) parseLightIntensity(frame[1]);
    for (const frame of tracks['emit.life']?.kf || []) {
      if (!Number.isFinite(frame[1]) || frame[1] < -1) throw new Error('Invalid emitter life keyframe');
    }
  } catch (error) {
    return { ok: false, reason: error.message };
  }

  // 行为参数轨道（bhv.<type>.<param>）：写进行为参数（曲线由 resolveNum 展开）。
  for (const [target, track] of Object.entries(tracks)) {
    const m = /^bhv\.([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)$/.exec(target);
    if (!m) continue;
    const curve = trackToCurve(track.kf);
    if (curve == null) continue;
    const b = behaviors.find(x => x.type === m[1]);
    if (b) { b.params = b.params || {}; b.params[m[2]] = curve; }
  }

  let n = emitterCount(em);
  const prePseudo = [];
  const pseudo = [];
  const kfOf = (target) => trackToCurve(tracks[target] ? tracks[target].kf : null);
  const centerTracks = opts.centerTracks || {};
  const kfOfCenter = (target) => trackToCurve(centerTracks[target] ? centerTracks[target].kf : null);
  // 数量/大小轨道合并成一个控制显隐的伪行为 '__gate'：
  //   p.scale = p.sx · 大小曲线 · (p.ix < 数量曲线(t) ? 1 : 0)
  // p.sx 是 spawn 时存进自定义字段的**基础缩放**（含随机），这里用「绝对赋值」而不是乘法——
  // 乘法会把「之前被压成 0 的粒子」永远钉在 0（数量先减后增时粒子再也回不来，之前踩过这个坑）。
  const countCurve = kfOf('emit.count');
  if (countCurve != null) {
    if (!isCurve(countCurve)) {
      n = Math.max(n, Math.max(1, Math.ceil(Number(countCurve) || 0)));
    } else if (countCurve.type === 'keys') {
      for (const k of countCurve.keys) n = Math.max(n, Math.max(1, Math.ceil(Number(k[1]) || 0)));
    }
  }
  const scaleCurve = kfOf('emit.scale');
  if (usesPointSet && n > em.count) return { ok: false, reason: 'Count track exceeds point set size (' + em.count + ')' };
  const growIn = em.enterStyle === 'grow' || em.enterStyle === 'fade_grow';
  const staggered = em.staggerTicks > 0 && n > 1;
  if (scaleCurve != null || countCurve != null || growIn) {
    pseudo.push({
      type: '__gate',
      params: {
        sc: scaleCurve != null ? scaleCurve : 1,
        ct: countCurve != null ? countCurve : 100000,
        n,   // 铺满总数：均匀登场顺序的模
      },
    });
  }
  // 透明度：有轨道按轨道，否则基础值 ≠ 1 时编译成常量伪行为（面板改了 opacity 必须真生效）
  const opacityCurve = kfOf('emit.opacity');
  const lightCurve = kfOf('emit.lightIntensity');
  const lifeCurve = kfOf('emit.life');
  const spawnLife = lifeCurve == null ? null : compileCurve(isCurve(lifeCurve) ? lifeCurve : { type: 'const', v: lifeCurve }, 'this.time', null);
  if (lightCurve != null) pseudo.push({ type: '__lightIntensity', params: { v: lightCurve } });
  const activeFields = activeLightFields(lightShape);
  if (activeFields.some(({ key }) => tracks['lightShape.' + key]?.kf?.length)) {
    const params = { shape: lightShape, tracks };
    for (const [index, field] of LIGHT_SHAPE_FIELDS.entries()) {
      params[field.key] = (activeFields.includes(field) ? kfOf('lightShape.' + field.key) : null) ?? lightShape[index];
    }
    pseudo.push({ type: '__lightShape', params });
  }
  if (opacityCurve != null) pseudo.push({ type: '__opacity', params: { v: opacityCurve } });
  else if (em.enterStyle !== 'none' || em.exitTicks > 0 || countCurve != null || (Number.isFinite(Number(rawShape.opacity)) && Number(rawShape.opacity) !== 1)) {
    pseudo.push({ type: '__opacity', params: { v: Number(rawShape.opacity ?? 1) } });
  }
  if (em.enterStyle !== 'none' || em.exitTicks > 0) {
    const ease = EASINGS.findIndex(([name]) => name.toLowerCase() === em.enterEase);
    pseudo.push({ type: '__lifeEnvelope', params: { enterStyle: em.enterStyle, enterTicks: em.enterTicks, exitTicks: em.exitTicks, ease } });
  }
  // 颜色：有轨道按通道曲线，否则面板设的基础色也要真生效。
  const colorTrack = tracks['emit.color'];
  if (colorTrack) {
    const ch = (i) => trackToCurve((colorTrack.kf || []).map(k => [k[0], Array.isArray(k[1]) ? k[1][i] : 1, k[2]]));
    const r = ch(0), g = ch(1), b = ch(2);
    if (r != null) pseudo.push({ type: '__color', params: { r, g, b } });
  } else if (typeof rawShape.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(rawShape.color) && rawShape.color.toLowerCase() !== '#ffffff') {
    pseudo.push({
      type: '__color',
      params: {
        r: parseInt(rawShape.color.slice(1, 3), 16) / 255,
        g: parseInt(rawShape.color.slice(3, 5), 16) / 255,
        b: parseInt(rawShape.color.slice(5, 7), 16) / 255,
      },
    });
  }
  // 上色点（layer.colorPoints）：编译成逐粒子加权混色/叠加（mix/add 按点选）。
  // 必须在位移/旋转**之前**：点坐标是层局部坐标，粒子的距离要在层局部空间算。
  const colorPoints = (opts.colorPoints || []).filter(c => c && Array.isArray(c.pos) && c.pos.length >= 3 && /^#[0-9a-fA-F]{6}$/.test(c.color));
  if (colorPoints.length > 0) {
    pseudo.push({
      type: '__colorPoints',
      params: {
        points: colorPoints.map(cp => ({
          pos: cp.pos,
          radius: Math.max(0.001, Number(cp.radius) || 2),
          strength: Number.isFinite(Number(cp.strength)) ? Number(cp.strength) : 1,
          blend: cp.blend === 'add' ? 'add' : 'mix',
          _rgb: [parseInt(cp.color.slice(1, 3), 16) / 255, parseInt(cp.color.slice(3, 5), 16) / 255, parseInt(cp.color.slice(5, 7), 16) / 255],
        })),
      },
    });
  }
  // 层位移（pos.x/y/z 轨道 或 静态 layer.pos）
  const posCurves = { x: kfOf('pos.x'), y: kfOf('pos.y'), z: kfOf('pos.z') };
  const posBase = Array.isArray(opts.pos) ? opts.pos.map(Number) : [0, 0, 0];
  const posActive = posCurves.x != null || posCurves.y != null || posCurves.z != null
    || (Number(posBase[0]) || 0) !== 0 || (Number(posBase[1]) || 0) !== 0 || (Number(posBase[2]) || 0) !== 0;
  if (posActive) {
    pseudo.push({
      type: '__layerPos',
      params: {
        x: posCurves.x == null ? posBase[0] : posCurves.x,
        y: posCurves.y == null ? posBase[1] : posCurves.y,
        z: posCurves.z == null ? posBase[2] : posCurves.z,
      },
    });
  }
  // 层整体旋转（rot.x/y/z 轨道 或 静态 layer.rot）：绕层位移后的中心旋转
  const rotCurves = { x: kfOf('rot.x'), y: kfOf('rot.y'), z: kfOf('rot.z') };
  const rotBase = Array.isArray(opts.rot) ? opts.rot : [0, 0, 0];
  const rotActive = rotCurves.x != null || rotCurves.y != null || rotCurves.z != null
    || (Number(rotBase[0]) || 0) !== 0 || (Number(rotBase[1]) || 0) !== 0 || (Number(rotBase[2]) || 0) !== 0;
  if (rotActive) {
    pseudo.push({
      type: '__layerRot',
      params: {
        x: rotCurves.x == null ? (Number(rotBase[0]) || 0) : rotCurves.x,
        y: rotCurves.y == null ? (Number(rotBase[1]) || 0) : rotCurves.y,
        z: rotCurves.z == null ? (Number(rotBase[2]) || 0) : rotCurves.z,
        ox: posCurves.x == null ? posBase[0] : posCurves.x,
        oy: posCurves.y == null ? posBase[1] : posCurves.y,
        oz: posCurves.z == null ? posBase[2] : posCurves.z,
      },
    });
  }
  // 效果中心轨道（效果级 center.x/y/z）：位置加 (center(t) − 基础 center)。
  // 必须是**最后一步**——纯平移若排在旋转前面，中心偏移会被层旋转一起转走（实测踩过）。
  const centerBase = Array.isArray(opts.centerBase) ? opts.centerBase : [0, 0, 0];
  const ctr = { x: kfOfCenter('center.x'), y: kfOfCenter('center.y'), z: kfOfCenter('center.z') };
  if (ctr.x != null || ctr.y != null || ctr.z != null) {
    pseudo.push({
      type: '__center',
      params: {
        x: ctr.x == null ? centerBase[0] : ctr.x, bx: centerBase[0],
        y: ctr.y == null ? centerBase[1] : ctr.y, by: centerBase[1],
        z: ctr.z == null ? centerBase[2] : ctr.z, bz: centerBase[2],
      },
    });
  }
  // 半径轨道（placement.radius）：setup 按基础半径铺点，process 每帧按 radius(t)/r0 缩放
  const radiusCurve = kfOf('placement.radius');
  const hasRadius = radiusCurve != null;
  if (hasRadius) {
    prePseudo.push({
      type: '__radius',
      params: { v: radiusCurve, r0: Number(em.radius) > 0 ? Number(em.radius) : 1 },
    });
  }
  // 环 + 数量轨道：每帧把排布角重排成 i/ct，任意 count(t) 下等距满铺。
  // 排在 __radius 之后：有半径轨道时位置先被重置回基础角，再从这里转到位角。
  if (em.placement === 'ring' && countCurve != null) {
    prePseudo.push({
      type: '__evenRing',
      params: { ct: countCurve, n, fromBase: hasRadius },
    });
  }

  // 执行顺序：半径缩放（还原基础排布）→ 用户行为 → 显隐/透明度/颜色 → 上色点（层局部空间）
  // → 层位移 → 层整体旋转（绕位移后的层中心）→ 效果中心平移
  const allBehaviors = [...prePseudo, ...behaviors, ...pseudo];

  const pl = emitPlacement(em, n);
  const lines = [];
  lines.push('// 由编辑器发射器编译生成：改参数后请重新导出，不要手改');
  lines.push(`// 排布 ${em.placement}｜${n} 点｜行为 ${allBehaviors.map(b => b.type).join('+') || '无'}`);

  const jitScale = Number(em.scaleJitter) || 0;
  const jitLife = Number(em.lifeJitter) || 0;
  const jitPos = Number(em.jitter) || 0;
  const spd = Number(em.speed) || 0;
  const jitSpd = Number(em.speedJitter) || 0;

  // 一个粒子该怎么 spawn。随机值一律由序号 `i` 决定。
  const spawnBlock = (indent) => {
    const out = [];
    const p = ' '.repeat(indent);
    out.push(`${p}this.spawn({`);
    const posExprs = pl.pos('u', 'v', 'w');
    let px = posExprs[0], py = posExprs[1], pz = posExprs[2];
    if (jitPos > 0) {
      // 初始位置抖动：沿随机单位方向偏移最多 jitter 格（球面/环排布上就是「有厚度」）
      const dir = emitDir(hashAt(em.seed, LANE.theta), hashAt(em.seed, LANE.phi), hashAt(em.seed, LANE.r));
      const rr = `(${F(jitPos)} * ${hashAt(em.seed, LANE.jx)}${em.placement === 'sphere' || em.placement === 'ring' || em.placement === 'ball' ? ` * (${hashAt(em.seed, LANE.jy)} * 2 - 1)` : ''})`;
      px = `${posExprs[0]} + ${dir[0]} * ${rr}`;
      py = `${posExprs[1]} + ${dir[1]} * ${rr}`;
      pz = `${posExprs[2]} + ${dir[2]} * ${rr}`;
    }
    out.push(`${p}  position: [${px}, ${py}, ${pz}],`);
    if (hasRadius) {
      // 半径轨道用：存一份**基础排布位置**（含抖动），process 里每帧按 radius(t)/r0 缩放它
      out.push(`${p}  bx: ${px}, by: ${py}, bz: ${pz},`);
    }
    if (spd > 0) {
      // 初速：与基础方向同源，只是多乘一个带随机的速度大小
      const dir = emitDir(hashAt(em.seed, LANE.theta), hashAt(em.seed, LANE.phi), hashAt(em.seed, LANE.r));
      const mag = randomizeExpr(F(spd), jitSpd, hashAt(em.seed, LANE.jx));
      out.push(`${p}  velocity: [${dir[0]} * ${mag}, ${dir[1]} * ${mag}, ${dir[2]} * ${mag}],`);
    }
    // 基础方向：spray 用它决定往外炸的方向。
    {
      const dir = emitDir(hashAt(em.seed, LANE.theta), hashAt(em.seed, LANE.phi), hashAt(em.seed, LANE.r));
      out.push(`${p}  dx: ${dir[0]}, dy: ${dir[1]}, dz: ${dir[2]},`);
    }
    out.push(`${p}  ix: i,`);
    if (em.enterStyle !== 'none') out.push(`${p}  birthMs: this.time,`);
    if (staggered) out.push(`${p}  firstFrame: true,`);
    // 数量轨道用（环除外）：i 的黄金分割小数是「均匀登场顺序」，控制显隐时取 sr 最小的前 count 个，
    // 任意 count 下可见粒子均匀铺满（按 ix 前缀会从一角沿生成顺序露出来）。环不靠 sr（见 __evenRing）。
    out.push(`${p}  sr: fract(i * 0.618033988749895),`);
    const baseScaleExpr = randomizeExpr(F(em.scale), jitScale, hashAt(em.seed, LANE.scale));
    out.push(`${p}  scale: ${baseScaleExpr},`);
    // 基础缩放另存一份自定义字段（含随机）：数量/大小轨道用它做**绝对赋值**控制，
    // 粒子被压成 0 后数量回升时还能按基础值回来（用乘法控制会把 0 钉死，之前踩过这个坑）。
    out.push(`${p}  sx: ${baseScaleExpr},`);
    out.push(`${p}  glow: ${em.glow ? 'true' : 'false'},`);
    out.push(`${p}  light: ${em.light},`);
    if (lightShape.length) out.push(`${p}  lightShape: ${JSON.stringify(lightShape)},`);
    if (em.lightIntensity !== 1) out.push(`${p}  lightIntensity: ${em.lightIntensity},`);
    // 寿命抖动只作用于有限寿命：life=-1（无限）被抖动会变成 -1.5..-0.5 的假数值，
    // 面板显示的 -1 与字段值对不上（有限寿命抖动后仍 ≥0，不会误成无限）。
    const lifeExpr = spawnLife
      ? `__spawnLife < 0 ? -1 : ${randomizeExpr('__spawnLife', jitLife, hashAt(em.seed, LANE.life))}`
      : Number(em.life) >= 0
      ? randomizeExpr(String(em.life), jitLife, hashAt(em.seed, LANE.life))
      : '-1';
    out.push(`${p}  life: ${lifeExpr}`);
    out.push(`${p}})`);
    return out;
  };

  if (allBehaviors.length > 0) {
    // dt 用顶层可变全局 __fxLastT（runTopLevel 执行一次后每次 process 可读写）。
    // 初值 -50：第一次 process 的 dt 记 50ms，行为在 0 时刻就生效。
    lines.push('let __fxLastT = -50');
    if (posActive) {
      lines.push('let __posPrevX = -99999');
      lines.push('let __posPrevY = -99999');
      lines.push('let __posPrevZ = -99999');
    }
    if (rotActive) {
      // 层旋转的「上一帧角度」（__layerRot 用差值做增量旋转，见该行为注释）
      lines.push('let __rotPrevX = -99999');
      lines.push('let __rotPrevY = -99999');
      lines.push('let __rotPrevZ = -99999');
    }
    if (em.placement === 'ring' && countCurve != null && !hasRadius) {
      // 环 + 数量轨道的「上一帧布局角计数」（__evenRing 用差值做增量旋转，见该行为注释）；
      // 初值 = 铺满总数 n：第一帧从 spawn 布局角 i/n 转到 i/count(t)。
      lines.push(`let __ringPrevC = ${n}`);
    }
  }

  if (staggered) {
    if (samples) lines.push('const samples = ' + samples);
    lines.push('let __nextSpawn = 0');
    lines.push('func spawnUntil(limit) {');
    lines.push('  let i = __nextSpawn');
  } else {
    lines.push('func setup() {');
    if (samples) lines.push('  const samples = ' + samples);
    lines.push('  let i = 0');
  }
  if (spawnLife) {
    for (const line of spawnLife.pre) lines.push('  ' + line);
    lines.push('  let __spawnLife = ' + spawnLife.expr);
  }
  lines.push(`  while (i < ${n}${staggered ? ' && i < limit' : ''}) {`);
  for (const l of pl.lines) lines.push('    ' + l);
  for (const l of spawnBlock(4)) lines.push(l);
  lines.push('    i = i + 1');
  lines.push('  }');
  if (staggered) {
    if (morphCall) lines.push(`  if (i == ${n} && __nextSpawn < i) { ${morphCall.trim()} }`);
    lines.push('  __nextSpawn = i');
    lines.push('}');
    lines.push('func setup() { spawnUntil(1) }');
    lines.push('func tick() {');
    lines.push(`  if (__nextSpawn < ${n}) { spawnUntil(1 + floor(this.time / ${em.staggerTicks * 50})) }`);
  } else if (morphCall) lines.push(morphCall);
  lines.push('}');

  if (allBehaviors.length > 0) {
    lines.push('');
    lines.push('func process() {');
    // 帧步长：**不能用 `dt`**——播放端有意不再把它暴露给脚本。
    // 程序自己按 `this.time` 的差算；第一帧（__fxLastT < 0）记一个 50ms 步长。
    lines.push('  let dt = this.time - __fxLastT');
    lines.push('  if (__fxLastT < 0) { dt = 50 }');
    lines.push('  __fxLastT = this.time');
    // 临时变量命名空间在整个 process 块上共享，避免多个行为各自声明 `let ph`
    const used = new Set();
    const ctx = {
      uv: pl,
      placement: em.placement,
      staggered,
      seed: em.seed | 0,
      // 各轴的排布尺寸：行为用它把 p.position 换算成「以排布中心为零点」的坐标
      span: placementSpan(em),
      // 逐粒子序号：来自 spawn 时写的自定义字段，位置被行为改动也不受影响。
      // 必须写 `== undefined`：脚本语言**没有 `===`**，也没有 `null` 字面量
      // （见 docs/script-lang-spec.md §7）。
      idx: 'p.ix == undefined ? 0 : p.ix',
      // 中心（spray 用）：排布中心就是原点
      center: () => ['0', '0', '0'],
      name: (base) => {
        if (!used.has(base)) { used.add(base); return base; }
        let i = 2;
        while (used.has(base + i)) i++;
        used.add(base + i);
        return base + i;
      },
    };
    // 先收集：与粒子无关的量（含时序曲线求值）放到循环外，循环内只跑逐粒子的部分
    const preLines = [];
    const bodyLines = [];
    for (const b of allBehaviors) {
      const r = emitBehavior(b, ctx);
      for (const s of r.pre) preLines.push(s);
      for (const s of r.body) bodyLines.push(s);
    }
    for (const s of preLines) lines.push(s);
    lines.push('  for (const p of this.particles) {');
    for (const s of bodyLines) lines.push(s);
    // 播放端会把渲染尺寸至少钳到 0.01。隐藏的粒子同时清零透明度，下一帧由透明度轨道恢复。
    if (countCurve != null || growIn) lines.push('    if (p.scale == 0) { p.color.a = 0 }');
    if (staggered) lines.push('    p.firstFrame = false');
    lines.push('  }');
    lines.push('}');
  }

  const source = lines.join('\n');
  return {
    ok: true,
    source,
    stats: { particles: n, behaviors: allBehaviors.length, placement: em.placement, mode: 'all' },
  };
}
