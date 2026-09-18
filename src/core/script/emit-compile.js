// 发射器 → 生成程序：把「形状 + 发射器 + 行为 + 关键帧轨道 + 上色点」编译成一段 pdraw 脚本。
//
// 生成结构固定为两段：
//   setup()  ：按排布 spawn 出全部粒子（数量取「数量轨道」的最大值，后面的显隐由轨道门控）
//   process()：逐粒子按行为改位置/颜色/缩放（用 this.time 驱动，或累积速度）
//
// 只用播放端已有内建（sin/cos/floor/abs/min/max/sqrt/pow、四则与 this.time），
// 不用 random()：播放端内建白名单里没有可复现的随机源，逐粒子随机一律走 hash(seed, i*8+lane)。
//
// 发射方式只留「一次铺满」：分批爆发 / 持续补粒已按用户实测反馈删除，
// 「随时间显示更多粒子」= emit.count 的关键帧轨道 → `p.ix < count(t)` 的逐粒子显隐门控，
// 显示过程的曲线完全由关键帧决定。
//
// 行为在 **0 时刻就生效**（用户实测反馈「效果 0.025s 才开始」）：`__fxLastT` 初值 -50，
// 第一次 process 的 dt 记 50ms——行为（自转/重力/迸发）在第一帧就应用。

import { coerceEmitter, emitterCount, coerceBehavior, AXIS_INDEX } from './emitters.js';
import { isCurve, compileCurve } from './curves.js';
import { HASH_LANE_COUNT } from '../rand.js';

const F = (v) => {
  if (!Number.isFinite(v)) return '0';
  if (Number.isInteger(v)) return String(v);
  // 7 位有效小数：文本比 4 位多一点，但避免了「每步一点点、累加后跑偏」的问题。
  // 踩过的坑：螺旋的每步角度 8π/1600 = 0.0157080，只写 4 位得到 0.0157，
  // 1600 步累计偏差 0.72 格（示例逐粒子对账才暴露）。
  const s = Number(v.toPrecision(8));
  return String(s);
};

// —— 确定性随机 ——
// 生成程序里**不准用 random()**（底层是 Math.random()，不可复现），但随机感是烟花/碎裂这类效果的核心。
// 答案是用播放端已有的 `hash(seed, salt)`（MurmurHash3 终结器，返回 [0,1)）：
// 逐粒子取 hash(seed, i·k + lane)，两端逐位一致，同一颗种子每次播放完全一样——
// 比 random() 更适合特效（同一段动画不会每次看都不一样）。
//
// 每个用途占一条 lane，互不相关。步长取 8（lane 数）：早先用 3 会让不同 lane 的
// salt 撞在一起（i·3+3 与 (i+1)·3+0 相等），相邻粒子的「随机」其实相关。
//
// 步长**与 `rand.js` 同源**：编辑器侧按 `hashSalt(i, lane) = i*HASH_LANES + lane` 算随机，
// 这里写进程序的也是同一个式子。两处各写一份的话，改了一边就会悄悄分岔——
// 不报错，只是预览与游戏内的效果不一样。
const LANE = { r: 1, theta: 2, phi: 3, jx: 4, jy: 5, jz: 6, life: 7, scale: 8 };
const HASH_LANES = HASH_LANE_COUNT;

// 逐粒子随机 [0,1)：`hash(seed, i*8+lane)`
function hashAt(seed, lane, idxExpr = 'i') {
  return `hash(${seed | 0}, ${idxExpr} * ${HASH_LANES} + ${lane})`;
}

// 逐粒子随机 [-1,1)
// 把 [0,1) 的三条 lane 变成单位球面上的一个方向（等面积分布，不像经纬网那样堆两极）。
// 用 sqrt 做半径补偿、cos/sin 做方位，只用到 sqrt/cos/sin 与四则。
function emitDir(aExpr, bExpr, _cExpr) {
  const aa = `(${aExpr} * 6.2831853)`;
  const bb = `(${bExpr} * 2 - 1)`;
  const rr = `sqrt(max(0, 1 - ${bb} * ${bb}))`;
  return [`(${rr} * cos(${aa}))`, bb, `(${rr} * sin(${aa}))`];
}

// 确定性伪随机表达式：jitter>0 时才有意义。
function randomizeExpr(baseExpr, jitter, randExpr) {
  if (!(jitter > 0)) return baseExpr;
  return `((${baseExpr}) * (1 + ${F(jitter)} * (${randExpr} - 0.5) * 2))`;
}

/**
 * 各轴的排布尺寸（世界单位）。行为用它把 `p.position` 换算成「以排布中心为零点、
 * 以排布宽度为 1」的坐标——这就是手写脚本里那个归一化坐标的量纲。
 * 轴上没有位置概念的排布（直线的 Y/Z、环的直角轴）给 0，行为读到 0 就当常量 0 处理。
 */
function placementSpan(em) {
  const r = Number(em.radius) || 0;
  const size = Number(em.size) || 0;
  switch (em.placement) {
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

// 数值参数：既可能是字面量，也可能是时序曲线。
// 与粒子无关的（振幅、频率、速度…）一律在**循环外**求值一次，循环内只引用变量——
// 否则每个粒子每帧都要重算一遍嵌套三元，白烧指令。
// 返回 { pre: 循环外语句, expr: 循环内表达式 }。
function resolveNum(raw, ctx) {
  if (!isCurve(raw)) return { pre: [], expr: F(Number(raw) || 0) };
  const v = ctx.name('cv');
  // tVar 传 null = 时间表达式内联（不生成 `let tt = …` 的 pre）——这里要的是
  // 「循环外求一次、循环内只引用变量」的形状，时间表达式内联进 let v = … 一次即可。
  // 曲线自己可能带查表 pre（缓动 LUT），一并透传。
  const { pre, expr } = compileCurve(raw, 'this.time', null, (base) => ctx.name(base));
  return { pre: [...pre, `let ${v} = ${expr}`], expr: v };
}

/**
 * 排布 → setup 里算位置的语句，以及「从位置反推归一化坐标」的表达式。
 *
 * u/v/w 是 [0,1] 的**占比**（0 = 排布的这一端起，1 = 另一端）。
 * 行为不依赖粒子自定义字段，而是从 `p.position` 反推 u/v/w——
 * 位置是单一真源，任何几何源（图元采样、点云、以后的网格）都给得出位置，
 * 于是行为对它们一视同仁。u/v/w 表达式只引用 p.position 与排布常量（编译期内联），
 * process 不需要再声明任何循环外常量。
 *
 * 逐粒子序号不在这里反推：位置在 process 里会被行为改掉，反推不可靠。
 * 序号由 spawn 写进粒子自定义字段 `ix`，行为里读 `p.ix`。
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
    // n=1 时必须走 i/1 那条分支：`1 > 1 ? i / 0 : 0` 语法上成立，
    // 但 VM 会先算 `i / 0`（除零是硬错误）——踩过，点位为 1 的直线直接跑不起来。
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

  if (em.placement === 'point') {
    return { lines, u: '0', v: '0', w: '0', pos: () => ['0', '0', '0'], rawPos: () => ['0', '0', '0'] };
  }

  // disc / sphere / ball / cube / volume：用 hash(seed, i) 做**确定性**分布。
  // hash 是运行时内建、两端逐位一致，所以不需要 random()，
  // 同一颗种子在编辑器预览与游戏内得到同一个分布。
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
    // 球面分布两种：
    //   hash   —— 每条 lane 独立取 hash，点看着随机（默认）
    //   spiral —— 点按序号沿球面绕行：纬度按序号均匀取，经度按 `turns` 圈推进。
    //             turns 决定盘绕的疏密，于是能复刻「球面螺旋」这类**有序**效果。
    if (em.place === 'spiral') {
      const turns = Math.max(1, em.turns | 0);
      // π 必须写到 8 位：`3.1415927`（8 位有效）时 θ 有 1e-7 量级的误差，
      // 到 i=n/2 处 cos 正好跨过零点、符号翻掉，位置直接差 2 个半径（示例对账差 5 格）。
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
    // 实心球体：方向均匀 + 半径按 cbrt 补偿（体积内均匀，不堆球心）。
    // 只用 sqrt/cos/sin/pow——pow(x, 1/3) 播放端已有内建。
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
    // 规则立方点阵：点的序号 → (ix, iy, iz) → 位置。三轴间距独立（sizeX/Y/Z）。
    // x 变化最快、z 最慢（与「逐层铺格子」的直觉一致，也和原示例的 index 分解同序）。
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

// 行为 → process 循环体里的语句。
//
// 临时变量名必须唯一：多个行为挂在同一个循环体里，都声明 `let ph` 会触发
// 「duplicate declaration」。命名空间由调用方（compileEmitter）在**整个 process 块**
// 上共享，不是每个行为一份。
// 返回 { pre, body }：pre 是**循环外**的语句（与粒子无关的量、时序曲线求值），
// body 是循环体内的语句。
function emitBehavior(bhv, ctx) {
  const { name } = ctx;

  // —— 行为里怎么读「粒子在排布里的位置」 ——
  // 行为要的是「沿世界轴、以排布中心为零点」的坐标，所以这里直接用 `p.position`
  // 除以排布尺寸——**不经过 u/v/w**，绕开「轴↔分量」这层最容易搞错的映射。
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
  const num = (key) => {
    const r = resolveNum(p[key], ctx);
    for (const s of r.pre) pre.push('  ' + s);
    return r.expr;
  };

  if (bhv.type === 'wave') {
    // 波形起伏：某轴上的位移 = amp · sin(x·freq + t) · cos(z·freq − 0.8t)
    // 赋值一律写成「构造完整位置数组」而不是 `p.position[i] = ...`：
    // 一是不支持在取回来的 vec3 上取索引，二是完整数组更明确地表达「新位置」。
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
    // 谱色：颜色 = 底色 + 各通道摆幅 × 波形。三个通道的**相位来源不同**，这是谱色的定义：
    //   R: 沿排布 X 的归一化位置   G: 沿 Z   B: 世界 Y（高度，于是波峰波谷不同色）
    // `spatial` 是位置→相位的倍率（波形疏密），`phase` 是整体相位偏移（对齐用）。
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
    // 只做「速度按帧衰减」。阻尼用逐帧衰减因子：乘性衰减比线性减法稳定，
    // factor≥每秒一次时因子很快归 0，不会反向加速。要「重力 + 空气阻力」就把它排在
    // gravity 后面（行为列表顺序 = 执行顺序）。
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
    // 数量/大小门控：绝对赋值（基础缩放 p.sx × 大小曲线 × 显隐），见 compileEmitter 注释。
    const sc = num('sc'), ct = num('ct');
    const total = Math.max(1, Math.round(Number(p.n) || 0));
    if (ctx.placement === 'ring') {
      // 环：按 ix 前缀显隐，配合 __evenRing 每帧把排布角重排成 i/ct——
      // 任意 count(t) 下可见粒子恰好等距满铺。sr 均匀揭示序在环上的可见间隙只能是
      // 「一步/两步」交替（黄金分割两间隙比 1:φ），间距不一致（用户实测反馈）。
      const ctf = `floor(max(1, ${ct}))`;
      put(`p.scale = p.sx * (p.ix == undefined ? (0 < ${ct} ? ${sc} : 0) : (0 < ${ct} && p.ix < ${ctf} ? ${sc} : 0))`);
    } else {
      // 其它排布（随机铺点/网格/直线）：有 sr（均匀揭示序）时按 sr 选前 count 个，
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
  if (bhv.type === '__color') {
    const r = num('r'), g = num('g'), b = num('b');
    put(`p.color = [clamp(${r}, 0, 1), clamp(${g}, 0, 1), clamp(${b}, 0, 1), p.color.a]`);
    return { pre, body };
  }
  if (bhv.type === '__offset') {
    // 位移轨道：每帧加「本帧值 − 上一帧值」的增量（增量式，不与行为的位置改写打架）。
    // 上一帧值放在顶层可变全局 __offPrevX/Y/Z（compileEmitter 里声明）。
    // 第一帧一次到位（取本帧值本身）：轨道值显示的是**绝对位移**，首帧记 0 会把常量/单帧
    // 轨道整个吞掉（kf=[[0,5]] 恒不动，与面板显示的 5 对不上）；首帧取当前值后，
    // 累计增量恰好等于绝对位移（与 __layerRot 同款语义）。
    const x = num('x'), y = num('y'), z = num('z');
    const dx = name('odx'), dy = name('ody'), dz = name('odz');
    pre.push(`  let ${dx} = __offPrevX < -9000 ? (${x}) : (${x} - __offPrevX)`);
    pre.push(`  let ${dy} = __offPrevY < -9000 ? (${y}) : (${y} - __offPrevY)`);
    pre.push(`  let ${dz} = __offPrevZ < -9000 ? (${z}) : (${z} - __offPrevZ)`);
    pre.push('  __offPrevX = ' + x);
    pre.push('  __offPrevY = ' + y);
    pre.push('  __offPrevZ = ' + z);
    put(`p.position = [p.position.x + ${dx}, p.position.y + ${dy}, p.position.z + ${dz}]`);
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
    // 环 + 数量轨道：每帧把排布角重排成 i/ct。静态环是 i/n 等距满铺，关键帧路径在
    // 任意 count(t) 下也要同一种观感——固定角 + 显隐门控做不到等距（见 __gate 注释）。
    // 旋转绕环中心轴（Y 轴过原点，y 分量不变），半径由基础位置自带。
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
      put(`let ${ang} = 6.2831853 * ${ix} * ${dct}`);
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
    // 层整体旋转：绕层的中心点（= offset 当前位置）把粒子位置转一圈，顺序 X→Y→Z（外旋）。
    // 轨道值是**绝对角度**（度），而 process 逐帧增量执行、p.position 会保留上一帧的结果——
    // 直接按绝对角度转，等于把「已经转过的位置」再转一遍，旋转量与帧数成正比
    // （设 0→45° 会转出很多圈）。这里与 __offset 同款：每帧只转「本帧与上一帧的角度差」，
    // 上一帧角度放在顶层可变全局 __rotPrevX/Y/Z；第一帧差 = 当前角度（一次到位），
    // 此后累计差值恰好等于绝对角度。只转位置、不动 p.rotation——自转行为管的是粒子自己的
    // 广告牌朝向，层旋转与它正交，不会双重旋转。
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
    }
    // 旋转中心 = offset 当前值（偏移后的层中心）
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
 * 编译「形状 + 发射器 + 行为 + 关键帧轨道 + 上色点」为一段生成程序。
 *
 * 发射方式只有 `all`（setup 一次性铺满）。「随时间显示更多粒子」走 emit.count 轨道。
 * 逐粒子随机一律用 `hash(seed, i*8+lane)`，不用 random()。
 * 逐粒子序号用粒子自定义字段 `p.ix` 传递：位置在 process 里会被行为改掉，
 * 不能拿位置反推序号。
 *
 * @param {object} rawShape { placement/… ，或已 coerce 的发射器 }
 * @param {object[]} rawBehaviors 行为数组（可空；on:false 的会被过滤）
 * @param {{tracks?:object, colorPoints?:object[], rot?:number[], offset?:number[], centerTracks?:object, centerBase?:number[]}} [opts]
 *   关键帧轨道、上色点、层旋转（度）、层位移基值、效果级中心轨道与其基值
 * @returns {{ok:boolean, source?:string, reason?:string, stats?:object}}
 */
export function compileEmitter(rawShape, rawBehaviors = [], opts = {}) {
  const em = coerceEmitter(rawShape);
  // 关掉的行为（on:false）不编译：导出侧本来会过滤（effect-export），这里再收口一次，
  // 让**预览**这类直接传行为数组的调用方也吃同一套规则——「取消勾选后行为还生效」的
  // 用户实测 bug 就是预览路径没过滤导致的。
  const behaviors = rawBehaviors.filter(b => b && b.on !== false).map(coerceBehavior).filter(Boolean);
  const tracks = opts.tracks || {};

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
  // 数量/大小轨道合并成一个门控伪行为 '__gate'：
  //   p.scale = p.sx · 大小曲线 · (p.ix < 数量曲线(t) ? 1 : 0)
  // p.sx 是 spawn 时存进自定义字段的**基础缩放**（含随机），门控用「绝对赋值」而不是乘法——
  // 乘法会把「之前被压成 0 的粒子」永远钉在 0（数量先减后增时粒子再也回不来，踩过）。
  const countCurve = kfOf('emit.count');
  if (countCurve != null) {
    if (!isCurve(countCurve)) {
      n = Math.max(n, Math.max(1, Math.ceil(Number(countCurve) || 0)));
    } else if (countCurve.type === 'keys') {
      for (const k of countCurve.keys) n = Math.max(n, Math.max(1, Math.ceil(Number(k[1]) || 0)));
    }
  }
  const scaleCurve = kfOf('emit.scale');
  if (scaleCurve != null || countCurve != null) {
    pseudo.push({
      type: '__gate',
      params: {
        sc: scaleCurve != null ? scaleCurve : 1,
        ct: countCurve != null ? countCurve : 100000,
        n,   // 铺满总数：均匀揭示序的模
      },
    });
  }
  // 透明度：有轨道按轨道，否则基础值 ≠ 1 时编译成常量伪行为（面板改了 opacity 必须真生效）
  const opacityCurve = kfOf('emit.opacity');
  if (opacityCurve != null) pseudo.push({ type: '__opacity', params: { v: opacityCurve } });
  else if (Number.isFinite(Number(rawShape.opacity)) && Number(rawShape.opacity) !== 1) {
    pseudo.push({ type: '__opacity', params: { v: Number(rawShape.opacity) } });
  }
  // 颜色：有轨道按通道曲线，否则面板设的基础色也要真生效（否则「颜色」参数是装饰品）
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
  // 层位移：静态 layer.offset 是基值、offset.x/y/z 轨道是它的动画。
  // 以前只有轨道才编译——面板/移动工具写的静态 offset 在导出与预览里都是 0（rot 早有基值回退）。
  const offBase = Array.isArray(opts.offset) ? opts.offset.map(Number) : [0, 0, 0];
  const off = { x: kfOf('offset.x'), y: kfOf('offset.y'), z: kfOf('offset.z') };
  const offCurves = {
    x: off.x == null ? offBase[0] : off.x,
    y: off.y == null ? offBase[1] : off.y,
    z: off.z == null ? offBase[2] : off.z,
  };
  const offActive = off.x != null || off.y != null || off.z != null
    || (Number(offBase[0]) || 0) !== 0 || (Number(offBase[1]) || 0) !== 0 || (Number(offBase[2]) || 0) !== 0;
  if (offActive) {
    pseudo.push({ type: '__offset', params: offCurves });
  }
  // 层整体旋转（rot.x/y/z 轨道 或 静态 layer.rot）：绕层中心（offset 当前位置）旋转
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
        ox: offCurves.x, oy: offCurves.y, oz: offCurves.z,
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
  // 环 + 数量轨道：每帧把排布角重排成 i/ct，任意 count(t) 下可见粒子恰好等距满铺
  // （固定角 + 显隐门控的间隙只能「一步/两步」交替，间距不一致——用户实测反馈）。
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
    // 数量轨道用（环除外）：i 的黄金分割小数序列是「均匀揭示序」——门控取 sr 最小的前
    // count 个时，任何 count 值下可见粒子都大致均匀铺满整个排布（按 ix 前缀会从排布的
    // 一角沿生成顺序露出来）。环的静态排布是等距满铺，不靠 sr——由 __evenRing 每帧把
    // 排布角重排成 i/count(t)，任意 count 下恰好等距。
    out.push(`${p}  sr: fract(i * 0.618033988749895),`);
    const baseScaleExpr = randomizeExpr(F(em.scale), jitScale, hashAt(em.seed, LANE.scale));
    out.push(`${p}  scale: ${baseScaleExpr},`);
    // 基础缩放另存一份自定义字段（含随机）：数量/大小轨道用它做**绝对赋值**门控，
    // 粒子被压成 0 后数量回升时还能按基础值回来（乘法门控会把 0 钉死，踩过）。
    out.push(`${p}  sx: ${baseScaleExpr},`);
    out.push(`${p}  glow: ${em.glow ? 'true' : 'false'},`);
    out.push(`${p}  light: ${em.light},`);
    // 寿命抖动只作用于有限寿命：life=-1（无限）被抖动会变成 -1.5..-0.5 的假数值，
    // 面板显示的 -1 与字段值对不上（有限寿命抖动后仍 ≥0，不会误成无限）。
    const lifeExpr = Number(em.life) >= 0
      ? randomizeExpr(String(em.life), jitLife, hashAt(em.seed, LANE.life))
      : '-1';
    out.push(`${p}  life: ${lifeExpr}`);
    out.push(`${p}})`);
    return out;
  };

  if (allBehaviors.length > 0) {
    // 行为需要「上一次的时间」来算 dt：顶层 let 由 runTopLevel 执行一次，
    // 之后每次 process 都能读写（编辑器与播放端都支持顶层可变全局）。
    // 初值 -50：**第一次 process 的 dt 记 50ms**——效果在 0 时刻就应用行为
    // （用户实测反馈「效果 0.025s 才开始」：原来第一帧 dt=0，行为从第 2 个量化桶才动）。
    lines.push('let __fxLastT = -50');
    if (offActive) {
      lines.push('let __offPrevX = -99999');
      lines.push('let __offPrevY = -99999');
      lines.push('let __offPrevZ = -99999');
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

  lines.push('func setup() {');
  lines.push('  let i = 0');
  lines.push(`  while (i < ${n}) {`);
  for (const l of pl.lines) lines.push('    ' + l);
  for (const l of spawnBlock(4)) lines.push(l);
  lines.push('    i = i + 1');
  lines.push('  }');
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