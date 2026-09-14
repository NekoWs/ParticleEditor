// 发射器 → 生成程序：把「形状 + 发射器 + 行为」编译成一段 pdraw 脚本。
//
// 生成结构固定为两段：
//   setup()  ：按排布 spawn 出全部粒子，并把归一化坐标 u/v 存成粒子自定义字段
//   process()：逐粒子按行为改位置/颜色/缩放（用 this.time 驱动，或累积速度）
//
// 只用播放端已有内建（sin/cos/floor/abs/min/max/sqrt、四则与 this.time），
// 不用 random() —— 见 docs/editor-v18-design.md §6.4。
//
// 与 compile.js（几何 → 程序）的分工：那边解决「点在哪」，这边解决「点怎么生、怎么动」。

import { coerceEmitter, emitterCount, coerceBehavior, AXIS_INDEX } from './emitters.js';
import { isCurve, compileCurve } from './curves.js';

const F = (v) => {
  if (!Number.isFinite(v)) return '0';
  if (Number.isInteger(v)) return String(v);
  return String(Number(v.toFixed(4)));
};

// —— 确定性随机 ——
// 生成程序里**不准用 random()**（§6.4），但随机感是烟花/碎裂这类效果的核心。
// 答案是用播放端已有的 `hash(seed, salt)`（MurmurHash3 终结器，返回 [0,1)）：
// 逐粒子取 hash(seed, i·k + lane)，两端逐位一致，同一颗种子每次播放完全一样——
// 比 random() 更适合特效（同一段动画不会每次看都不一样）。
//
// 每个用途占一条 lane，互不相关。步长取 8（lane 数）：早先用 3 会让不同 lane 的
// salt 撞在一起（i·3+3 与 (i+1)·3+0 相等），相邻粒子的「随机」其实相关。
const LANE = { r: 1, theta: 2, phi: 3, jx: 4, jy: 5, jz: 6, life: 7, scale: 8 };
const HASH_LANES = 8;

// 逐粒子随机 [0,1)：`hash(seed, i*8+lane)`
function hashAt(seed, lane, idxExpr = 'i') {
  return `hash(${seed | 0}, ${idxExpr} * ${HASH_LANES} + ${lane})`;
}

// 逐粒子随机 [-1,1)
// 把 [0,1) 的三条 lane 变成单位球面上的一个方向（等面积分布，不像经纬网那样堆两极）。
// 用 sqrt 做半径补偿、cos/sin 做方位，只用到 sqrt/cos/sin 与四则。
function emitDir(aExpr, bExpr, cExpr) {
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

// 数值参数：既可能是字面量，也可能是时序曲线。
// 与粒子无关的（振幅、频率、速度…）一律在**循环外**求值一次，循环内只引用变量——
// 否则每个粒子每帧都要重算一遍嵌套三元，白烧指令。
// 返回 { pre: 循环外语句, expr: 循环内表达式 }。
function resolveNum(raw, ctx) {
  if (!isCurve(raw)) return { pre: [], expr: F(Number(raw) || 0) };
  const v = ctx.name('cv');
  const { pre, expr } = compileCurve(raw, 'this.time', null);
  return { pre: [`let ${v} = ${expr}`], expr: v };
}

/**
 * 排布 → setup 里算位置的语句，以及「从位置反推归一化坐标」的表达式。
 *
 * 行为不依赖粒子自定义字段，而是从 `p.position` 反推 u/v/w——
 * 位置是单一真源，任何几何源（图元采样、点云、以后的网格）都给得出位置，
 * 于是行为对它们一视同仁。自定义字段（`w.cf`）留着以后放不变量。
 *
 * `pre` 是 u/v/w 表达式依赖的**循环外常量**（如网格的 cols/rows）：
 * 它们原来只在 setup 里声明，而 process 里要用同一批表达式，
 * 于是 process 必须自己再声明一遍（漏了就是 "unknown variable 'cols'"）。
 *
 * 逐粒子序号不在这里反推：位置在 process 里会被行为改掉，反推不可靠。
 * 序号由 spawn 写进粒子自定义字段 `ix`，行为里读 `p.ix`。
 *
 * @returns {{lines:string[], pre:string[], u:string, v:string, w:string, pos:(u,v,w)=>string[]}}
 */
function emitPlacement(em, n) {
  const lines = [];
  const pre = [];
  const put = (s) => lines.push(s);
  // 读位置一律用分量访问 `.x/.y/.z`：脚本 VM 不支持对取回来的 vec3 值取索引
  // （`p.position[0]` 会报 "index access requires an array…"），分量访问才是惯用写法。
  const PX = 'p.position.x', PY = 'p.position.y', PZ = 'p.position.z';
  // 逐粒子序号不作为表达式返回：位置在 process 里会被行为改掉，反推不可靠。
  // 序号在 spawn 时写进粒子自定义字段 `ix`，行为里读 `p.ix`。

  if (em.placement === 'grid') {
    const cols = Math.max(1, em.cols | 0);
    const rows = Math.max(1, Math.ceil(n / cols));
    put(`let cols = ${cols}`);
    put(`let rows = ${rows}`);
    put('let u = (i % cols) / max(1, cols - 1)');
    put('let v = floor(i / cols) / max(1, rows - 1)');
    pre.push(`let cols = ${cols}`, `let rows = ${rows}`);
    return {
      lines,
      pre,
      u: `(${PX} / ${F(em.spanX)} + 0.5)`,
      v: `(${PZ} / ${F(em.spanZ)} + 0.5)`,
      w: '0',
      pos: (u, v) => [`(${F(em.spanX)} * (${u} - 0.5))`, '0', `(${F(em.spanZ)} * (${v} - 0.5))`],
    };
  }

  if (em.placement === 'line') {
    // n=1 时必须走 i/1 那条分支：`1 > 1 ? i / 0 : 0` 语法上成立，
    // 但 VM 会先算 `i / 0`（除零是硬错误）——踩过，点位为 1 的直线直接跑不起来。
    const d = Math.max(1, n - 1);
    put(`let u = i / ${d}`);
    return {
      lines,
      pre,
      u: `(${PX} / ${F(em.length)} + 0.5)`,
      v: '0', w: '0',
      pos: (u) => [`(${F(em.length)} * (${u} - 0.5))`, '0', '0'],
    };
  }

  if (em.placement === 'ring') {
    put(`let u = i / ${n}`);
    return {
      lines,
      pre,
      // 环：u 是绕 Y 轴的角度比例（0..1），行为用它做相位
      u: `(atan2(${PZ}, ${PX}) / 6.2831853 + 0.5)`,
      v: '0', w: '0',
      pos: (u) => [
        `(${F(em.radius)} * sin(6.2831853 * ${u}))`,
        F(em.y),
        `(${F(em.radius)} * cos(6.2831853 * ${u}))`,
      ],
    };
  }

  if (em.placement === 'point') {
    return { lines, pre, u: '0', v: '0', w: '0', pos: () => ['0', '0', '0'] };
  }

  // disc / sphere / cube / volume：用 hash(seed, i) 做**确定性**分布。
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
      pre,
      u: `(sqrt(${PX} * ${PX} + ${PZ} * ${PZ}) / ${F(em.radius)})`,
      v: `(atan2(${PZ}, ${PX}) / 6.2831853)`,
      w: '0',
      pos: (u, v) => [`(${u} * cos(${v}))`, '0', `(${u} * sin(${v}))`],
    };
  }

  if (em.placement === 'sphere') {
    // 半径**抖动**由 emitSpawnJitter 负责；这里先铺满球面（等面积）。
    // 早先这里用 `v = zz`（归一化高度）当球半径，球其实没半径感，
    // 现在 u/v/w 明确成「方向」，与行为里从位置读 `p.position` 一致。
    put('let zz = 2 * h0 - 1');
    put('let rr = sqrt(max(0, 1 - zz * zz))');
    put(`let u = ${F(em.radius)} * rr`);
    put('let v = zz');
    put('let w = 6.2831853 * h1');
    return {
      lines,
      pre,
      u: `(sqrt(${PX} * ${PX} + ${PZ} * ${PZ}) / max(1e-6, ${F(em.radius)}))`,
      v: `(${PY} / max(1e-6, ${F(em.radius)}))`,
      w: `(atan2(${PZ}, ${PX}) / 6.2831853)`,
      pos: (u, v, w) => [`(${u} * cos(${w}))`, `(${F(em.radius)} * ${v})`, `(${u} * sin(${w}))`],
    };
  }

  // cube / volume：立方体内均匀点（此阶段两者同解）
  put(`let u = ${F(em.size)} * (h0 - 0.5)`);
  put(`let v = ${F(em.size)} * (h1 - 0.5)`);
  put(`let w = ${F(em.size)} * (h2 - 0.5)`);
  return {
    lines,
    pre,
    u: `(${PX} / ${F(em.size)} + 0.5)`,
    v: `(${PY} / ${F(em.size)} + 0.5)`,
    w: `(${PZ} / ${F(em.size)} + 0.5)`,
    pos: (u, v, w) => [u, v, w],
  };
}

// 行为 → process 循环体里的语句。
// u/v/w 是「从位置反推的归一化坐标」表达式（见 emitPlacement），行为靠它们区分粒子。
//
// 临时变量名必须唯一：多个行为挂在同一个循环体里，都声明 `let ph` 会触发
// 「duplicate declaration」。命名空间由调用方（compileEmitter）在**整个 process 块**
// 上共享，不是每个行为一份。
// 返回 { pre, body }：pre 是**循环外**的语句（与粒子无关的量、时序曲线求值），
// body 是循环体内的语句。
function emitBehavior(bhv, ctx) {
  const { uv, name } = ctx;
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
    // 经典正弦波网格：某轴上的位移 = amp · sin(u·freq + t) · cos(v·freq − 0.8t)
    //
    // 赋值一律写成「构造完整位置数组」而不是 `p.position[i] = ...`：
    // 一是不支持在取回来的 vec3 上取索引，二是完整数组更明确地表达「新位置」。
    // u/v 从**位置反推**（见 emitPlacement），位置是单一真源。
    const amp = num('amp'), freq = num('freq'), speed = num('speed');
    const ph = name('ph'), wv = name('wv');
    put(`let ${ph} = this.time / 400 * ${speed}`);
    put(`let ${wv} = ${amp} * sin(${uv.u} * ${freq} + ${ph}) * cos(${uv.v} * ${freq} - ${ph} * 0.8)`);
    const c = ['p.position.x', 'p.position.y', 'p.position.z'];
    c[ai] = wv;
    put(`p.position = [${c[0]}, ${c[1]}, ${c[2]}]`);
    return { pre, body };
  }
  if (bhv.type === 'spin') {
    put(`p.rotation.${AX} = p.rotation.${AX} + ${num('speed')} * this.delta / 1000`);
    return { pre, body };
  }
  if (bhv.type === 'drift') {
    const x = num('x'), y = num('y'), z = num('z');
    put(`p.position = [p.position.x + ${x} * this.delta / 1000, p.position.y + ${y} * this.delta / 1000, p.position.z + ${z} * this.delta / 1000]`);
    return { pre, body };
  }
  if (bhv.type === 'pulse') {
    const amt = num('amt'), speed = num('speed');
    const sc = name('sc');
    put(`let ${sc} = 1 + ${amt} * sin(this.time / 1000 * ${speed} * 6.2831853)`);
    // `p.scale` 是标量（docs/script-lang-spec.md：particle.scale 为 num，spawn 的 scale 也是 num）。
    // 早先这里写成 `p.scale[0] * sc`，在编辑器 VM 里会直接抛
    // "index access requires an array…, got num"，而且 spawn 给的就是数字。
    put(`p.scale = p.scale * ${sc}`);
    return { pre, body };
  }
  if (bhv.type === 'spectrum') {
    const r = num('r'), g = num('g'), b = num('b'), speed = num('speed');
    const ph = name('ph');
    put(`let ${ph} = this.time / 400 * ${speed}`);
    put(`p.color = [${r} + ${r} * sin(${uv.u} * 4 + ${ph}), ${g} + ${g} * cos(${uv.v} * 4 - ${ph}), ${b} + ${F(1 - (Number(p.b) || 0))} * sin(p.position.y), 1]`);
    return { pre, body };
  }

  // —— 随机类行为：随机源是 `hash(seed, index*8+lane)`，不是 random()（§6.4）——
  const irand = (lane) => hashAt(ctx.seed, LANE[lane], ctx.idx);
  const srand = (lane) => `(${irand(lane)} * 2 - 1)`;

  if (bhv.type === 'jitter') {
    // 逐粒子各向异性随机位移：每个粒子有自己固定的随机方向（随 `seed` 与序号确定），
    // 于是「一团粒子各自乱走」而不是「整团一起漂」。
    const sp = num('speed');
    const vx = name('vx'), vy = name('vy'), vz = name('vz');
    const k = `(${sp} * this.delta / 1000)`;
    put(`let ${vx} = ${srand('jx')} * ${k}`);
    put(`let ${vy} = ${srand('jy')} * ${k}`);
    put(`let ${vz} = ${srand('jz')} * ${k}`);
    put(`p.position = [p.position.x + ${vx}, p.position.y + ${vy}, p.position.z + ${vz}]`);
    return { pre, body };
  }

  if (bhv.type === 'gravity') {
    const g = num('g'), drag = num('drag');
    const dv = `(${g} * this.delta / 1000)`;
    if (drag > 0) {
      const k = name('dk');
      // 阻尼用逐帧衰减因子：乘性衰减比线性减法稳定，damp≥1 时因子为 0，不会反向加速
      put(`let ${k} = pow(max(0, 1 - ${F(drag)} * this.delta / 1000), 1)`);
      put(`p.velocity = [p.velocity.x * ${k}, (p.velocity.y + ${dv}) * ${k}, p.velocity.z * ${k}]`);
    } else {
      put(`p.velocity = [p.velocity.x, p.velocity.y + ${dv}, p.velocity.z]`);
    }
    put('p.position = [p.position.x + p.velocity.x * this.delta / 1000, p.position.y + p.velocity.y * this.delta / 1000, p.position.z + p.velocity.z * this.delta / 1000]');
    return { pre, body };
  }

  if (bhv.type === 'spray') {
    // 从「批次中心」向外迸发：方向 = 粒子初始位置相对批心的方向。
    //
    // 批心**不**存进粒子自定义字段再读回来：脚本语言没有 `===`，而读自定义字段的
    // 空值判断若写成 `p.bx === undefined` 会在**解析阶段**失败（`unexpected token '='`）。
    // 所以批心由 ctx.center() 用逐粒子序号 `p.ix` 现算：同一个 ix 在 setup 与 process
    // 里得到同一个批心，不需要任何持久状态。
    //
    // maxR 的判据用参数原值（曲线参数在这里只能拿到表达式，不能当数字用）
    const rawMaxR = typeof p.maxR === 'number' ? p.maxR : 0;
    const sp = num('speed'), spread = num('spread'), damp = num('damp');
    const center = ctx.center();
    const [cxe, cye, cze] = center;
    const cx = name('cx'), cy = name('cy'), cz = name('cz');
    const dx = name('dx'), dy = name('dy'), dz = name('dz');
    const dl = name('dl'), k = name('dk');
    put(`let ${cx} = ${cxe}`);
    put(`let ${cy} = ${cye}`);
    put(`let ${cz} = ${cze}`);
    // 方向种子来自初始位置（setup/tick 里随机铺在球面上），三轴各给一点随机扰动
    put(`let ${dx} = (p.position.x - ${cx}) * (1 + ${spread} * ${srand('jx')})`);
    put(`let ${dy} = (p.position.y - ${cy}) * (1 + ${spread} * ${srand('jy')})`);
    put(`let ${dz} = (p.position.z - ${cz}) * (1 + ${spread} * ${srand('jz')})`);
    put(`let ${dl} = max(1e-6, sqrt(${dx} * ${dx} + ${dy} * ${dy} + ${dz} * ${dz}))`);
    // 速度随时间衰减：k(t) = speed · max(0, 1 − damp·t秒)。`damp` 是「每秒衰减多少比例」，
    // 1.0 表示 1 秒内降到 0。
    put(`let ${k} = ${sp} * max(0, 1 - ${damp} * this.time / 1000)`);
    put(`p.velocity = [${dx} / ${dl} * ${k}, ${dy} / ${dl} * ${k}, ${dz} / ${dl} * ${k}]`);
    put('p.position = [p.position.x + p.velocity.x * this.delta / 1000, p.position.y + p.velocity.y * this.delta / 1000, p.position.z + p.velocity.z * this.delta / 1000]');
    // 半径封顶：避免阻尼没调好时整团飞到天边。
    // 早先拿 `num()` 的返回值当判据（那是脚本片段，Number() 得 NaN），于是 maxR 明明设了 24
    // 却生成 `clamp(x, -0, 0)`，粒子被钉死在批心上。
    if (rawMaxR > 0) {
      put(`p.position = [${cx} + clamp(p.position.x - ${cx}, -${F(rawMaxR)}, ${F(rawMaxR)}), ${cy} + clamp(p.position.y - ${cy}, -${F(rawMaxR)}, ${F(rawMaxR)}), ${cz} + clamp(p.position.z - ${cz}, -${F(rawMaxR)}, ${F(rawMaxR)})]`);
    }
    return { pre, body };
  }

  if (bhv.type === 'fade') {
    // 亮度衰减。
    //
    // 为什么不用「粒子年龄」：`this.time` 是**对象**本地时间，不是粒子年龄，
    // 而粒子代理只暴露 position/color/velocity/scale/glow/light/life/rotation…
    // （没有出生时刻字段）。所以淡出只能靠两样现成的东西：
    //   - `p.life >= 0`：运行时自己按寿命移除，这里不再叠加（否则会比设定早消失）；
    //   - 需要「末段变暗」时用 `period` 做随时间衰减的亮度因子。
    // 真正的「按寿命比例淡出」要等播放端补 `p.age`（记进 §10.5 的契约待办）。
    const period = num('period'), floorPct = num('floor');
    const kk = name('fk');
    const ph = name('fp');
    put(`let ${ph} = clamp(1 - this.time / max(1, ${period}), clamp(${floorPct}, 0, 0.95), 1)`);
    put(`let ${kk} = ${ph} * ${ph}`);
    put(`p.color = [p.color.r * ${kk}, p.color.g * ${kk}, p.color.b * ${kk}, p.color.a]`);
    return { pre, body };
  }

  return { pre, body };
}

/**
 * 编译「形状 + 发射器 + 行为」为一段生成程序。
 *
 * 三种发射方式（`em.mode`）：
 *   - `all`    ：setup 一次性铺满。静态网格、波形这类。
 *   - `bursts` ：tick 里按 `burstMs` 分批爆发，每批 `burstCount` 个。同一批共享批心，
 *                于是 `spray` 得到真正的径向迸发——烟花就是这条路径。
 *                批次总数由 maxParticles 决定（`n / burstCount` 批）。
 *   - `spawn`  ：process 里按 `intervalMs` 持续补粒，序号循环复用。
 *
 * 逐粒子随机一律用 `hash(seed, i*8+lane)`，不用 random()（§6.4）。
 * 逐粒子序号用粒子自定义字段 `p.ix` 传递：位置在 process 里会被行为改掉，
 * 不能拿位置反推序号（早先 grid 的 index 表达式就是这么坏掉的）。
 *
 * @param {object} shape { placement/… ，或已 coerce 的发射器 }
 * @param {object[]} behaviors 行为数组（可空）
 * @returns {{ok:boolean, source?:string, reason?:string, stats?:object}}
 */
export function compileEmitter(rawShape, rawBehaviors = []) {
  const em = coerceEmitter(rawShape);
  const behaviors = rawBehaviors.map(coerceBehavior).filter(Boolean);
  const mode = em.mode;

  const duration = rawShape && Number(rawShape.duration) > 0 ? Number(rawShape.duration) : 6000;
  const burstCount = Math.max(1, em.burstCount | 0);
  const maxBursts = Math.max(1, Math.floor(50000 / burstCount));
  // 批数与 tick 里的判据必须同一个公式：tick 用 `floor(t / burstMs) + 1`，
  // 即第 0ms 就爆第一批，所以 duration 内的批数是 `floor(d/burstMs) + 1`。
  // 这里写成 ceil 会让「第 0 批」漏算，批数少一，tick 里立刻撞上上界、后续批次静默丢失。
  const bursts = mode === 'bursts'
    ? Math.max(1, Math.min(maxBursts, Math.floor(duration / Math.max(1, em.burstMs)) + 1))
    : 1;
  const n = mode === 'bursts' ? burstCount * bursts : emitterCount(em);

  const pl = emitPlacement(em, n);
  const lines = [];
  lines.push('// 由编辑器发射器编译生成：改参数后请重新导出，不要手改');
  lines.push(`// 排布 ${em.placement}｜${n} 点｜发射 ${mode}｜行为 ${behaviors.map(b => b.type).join('+') || '无'}`);

  // 逐粒子随机 + 逐粒子序号的公共声明：
  // 批心 `bx/by/bz` 与序号 `ix` 都作为 spawn 配置里的自定义字段传给粒子，
  // 行为里用 `p.ix` / `p.bx` 读回来（粒子代理对未知字段走自定义字段表）。
  //
  // 注意 `emitPlacement` 内部把序号写死成 `i`（循环序号），所以 **两种模式都要用 `i`**；
  // 爆发批次靠 `i` 的初值偏移区分（第 bt 批的 i 从 bt·burstCount 开始），
  // 于是同一个 i 在 setup 与 tick 里得到同一套随机值。
  // 「批次号」表达式：bursts 模式下按席位分组（每 burstCount 个一批），其余模式只有一个批次。
  // 批心与 spray 行为都用它算——**不用**随机桶，否则同一批的粒子会散到不同批心上去。
  const batchExpr = mode === 'bursts'
    ? `floor((p.ix == undefined ? 0 : p.ix) / ${burstCount})`
    : '0';
  // 批心：让同一批的粒子围绕一个「批心」散开，而不是全部从原点炸开。
  // 方向用黄金角螺旋，避免同向堆叠。
  const burstR = (em.placement === 'sphere' || em.placement === 'ring') ? Number(em.radius) || 0 : 0;
  const centerExprs = burstR > 0
    ? [
      `(cos(${batchExpr} * 2.3999632) * ${F(burstR)})`,
      '0',
      `(sin(${batchExpr} * 2.3999632) * ${F(burstR)})`,
    ]
    : ['0', '0', '0'];

  const jitScale = Number(em.scaleJitter) || 0;
  const jitLife = Number(em.lifeJitter) || 0;
  const jitPos = Number(em.jitter) || 0;
  const spd = Number(em.speed) || 0;
  const jitSpd = Number(em.speedJitter) || 0;
  const hasRand = jitScale > 0 || jitLife > 0 || jitPos > 0 || spd > 0;

  // 一个粒子该怎么 spawn。随机值一律由序号 `i` 决定，setup 与 tick 共用同一段。
  const spawnBlock = (indent) => {
    const out = [];
    const p = ' '.repeat(indent);
    out.push(`${p}this.spawn({`);
    const posExprs = pl.pos('u', 'v', 'w');
    if (jitPos > 0) {
      // 初始位置抖动：沿随机单位方向偏移最多 jitter 格（球面/环排布上就是「有厚度」）
      const dir = emitDir(hashAt(em.seed, LANE.theta), hashAt(em.seed, LANE.phi), hashAt(em.seed, LANE.r));
      const rr = `(${F(jitPos)} * ${hashAt(em.seed, LANE.jx)}${em.placement === 'sphere' || em.placement === 'ring' ? ` * (${hashAt(em.seed, LANE.jy)} * 2 - 1)` : ''})`;
      out.push(`${p}  position: [${posExprs[0]} + ${dir[0]} * ${rr}, ${posExprs[1]} + ${dir[1]} * ${rr}, ${posExprs[2]} + ${dir[2]} * ${rr}],`);
    } else {
      out.push(`${p}  position: [${posExprs[0]}, ${posExprs[1]}, ${posExprs[2]}],`);
    }
    if (spd > 0) {
      const dir = emitDir(hashAt(em.seed, LANE.theta), hashAt(em.seed, LANE.phi), hashAt(em.seed, LANE.r));
      const mag = randomizeExpr(F(spd), jitSpd, hashAt(em.seed, LANE.jx));
      out.push(`${p}  velocity: [${dir[0]} * ${mag}, ${dir[1]} * ${mag}, ${dir[2]} * ${mag}],`);
    }
    out.push(`${p}  ix: i,`);    out.push(`${p}  scale: ${randomizeExpr(F(em.scale), jitScale, hashAt(em.seed, LANE.scale))},`);
    out.push(`${p}  glow: ${em.glow ? 'true' : 'false'},`);
    out.push(`${p}  light: ${em.light},`);
    out.push(`${p}  life: ${randomizeExpr(String(em.life), jitLife, hashAt(em.seed, LANE.life))}`);
    out.push(`${p}})`);
    return out;
  };

  if (mode !== 'spawn') {
    lines.push('');
    lines.push('func setup() {');
    lines.push('  let i = 0');
    // bursts 模式也要先把全部席位铺好：`tick` 只负责「点亮」某批（把它的粒子挪回批心），
    // 席位总数 = burstCount × 批数，与另外两种模式一样，界面上报的粒子数就是真实上界。
    lines.push(`  while (i < ${n}) {`);
    for (const l of pl.lines) lines.push('    ' + l);
    for (const l of spawnBlock(4)) lines.push(l);
    lines.push('    i = i + 1');
    lines.push('  }');
    lines.push('}');
  }

  // —— bursts：tick 里按时间片爆发 ——
  //
  // **只重定位、不新增**：`setup` 已经把全部席位铺好了（burstCount × 批数），tick 只是把
  // 「本批」那 64 个粒子挪回批心、重置速度。tick 里再 `this.spawn()` 会让粒子数越跑越多，
  // 直接冲破 §17.3 的峰值存活粒子预算——粒子池是有限资源，爆发要复用席位。
  //
  // 批次超出批数（粒子池不够）时用 `want % bursts` 回绕：宁可复用第 0 批，也不能取消引用。
  // 粒子靠 `p.ix` 反查批次：ix 落在 [bt·burstCount, (bt+1)·burstCount) 区间内。
  if (mode === 'bursts') {
    lines.push('');
    lines.push('let bt = 0');
    lines.push('');
    lines.push('func tick() {');
    lines.push(`  let want = floor(this.time / ${F(em.burstMs)}) + 1`);
    lines.push('  while (bt < want) {');
    lines.push(`    let ix = (bt % ${bursts}) * ${burstCount}`);
    lines.push('    for (const p of this.particles) {');
    lines.push(`      if (p.ix >= ix && p.ix < ix + ${burstCount}) {`);
    // 重新按排布算一遍位置：`emitPlacement` 的语句用循环序号 `i`，这里喂进粒子自己的 ix
    lines.push('        let i = p.ix');
    for (const l of pl.lines) lines.push('        ' + l);
    const posExprs = pl.pos('u', 'v', 'w');
    // 批心在这里就地加上：setup 里落位时是纯排布位置，tick 里要挪到「这一批的批心」上。
    // 批心与 spray 行为里的算法同源（黄金角螺旋 × 半径），所以方向与视觉对得上。
    lines.push(`        p.position = [${posExprs[0]} + ${centerExprs[0]}, ${posExprs[1]} + ${centerExprs[1]}, ${posExprs[2]} + ${centerExprs[2]}]`);
    // 速度清零：由 spray 行为按新位置重新起速。不在这里直接给方向，
    // 免得同一件事有两处真源（行为参数改了、tick 里的硬编码就对不上）。
    lines.push('        p.velocity = [0, 0, 0]');;
    lines.push('      }');
    lines.push('    }');
    lines.push('    bt = bt + 1');
    lines.push('  }');
    lines.push('}');
  }

  // —— spawn：process 里持续补粒 ——
  if (mode === 'spawn') {
    lines.push('');
    lines.push('let sn = 0');
    lines.push('');
    lines.push('func process() {');
    lines.push(`  while (sn < ${n}) {`);
    lines.push('    let i = sn');
    for (const l of pl.lines) lines.push('    ' + l);
    for (const l of spawnBlock(4)) lines.push(l);
    lines.push('    sn = sn + 1');
    lines.push('  }');
    lines.push('}');
    return { ok: true, source: lines.join('\n'), stats: { particles: n, behaviors: behaviors.length, placement: em.placement, mode } };
  }

  if (behaviors.length > 0) {
    lines.push('');
    lines.push('func process() {');
    // 临时变量命名空间在整个 process 块上共享，避免多个行为各自声明 `let ph`
    const used = new Set();
    const ctx = {
      uv: pl,
      seed: em.seed | 0,
      // 逐粒子序号：来自 spawn 时写的自定义字段，位置被行为改动也不受影响。
      // 必须写 `== undefined`：脚本语言**没有 `===`**（parser 报 `unexpected token '='`），
      // 也没有 `null` 字面量（报 `unknown variable 'null'`）；`==` / `!=` 是全部的相等判定
      // （见 docs/script-lang-spec.md §7）。
      idx: 'p.ix == undefined ? 0 : p.ix',
      // 批心表达式（spray 用）：按逐粒子序号现算，不依赖任何持久状态
      center: () => centerExprs,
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
    for (const b of behaviors) {
      const r = emitBehavior(b, ctx);
      for (const s of r.pre) preLines.push(s);
      for (const s of r.body) bodyLines.push(s);
    }
    // process 里要用同一批 u/v 表达式，它们依赖的循环外常量（网格的 cols/rows 之类）
    // 必须在这里再声明一遍——setup 里的声明作用域不跨函数。
    for (const s of pl.pre) lines.push('  ' + s);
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
    stats: { particles: n, behaviors: behaviors.length, placement: em.placement, mode },
  };
}
