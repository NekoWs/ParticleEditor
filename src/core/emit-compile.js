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

const F = (v) => {
  if (!Number.isFinite(v)) return '0';
  if (Number.isInteger(v)) return String(v);
  return String(Number(v.toFixed(4)));
};

/**
 * 排布 → setup 里算位置的语句，以及「从位置反推归一化坐标」的表达式。
 *
 * 行为不依赖粒子自定义字段，而是从 `p.position` 反推 u/v/w——
 * 位置是单一真源，任何几何源（图元采样、点云、以后的网格）都给得出位置，
 * 于是行为对它们一视同仁。自定义字段（`w.cf`）留着以后放不变量。
 *
 * @returns {{lines:string[], u:string, v:string, w:string, pos:(u,v,w)=>string[]}}
 */
function emitPlacement(em) {
  const lines = [];
  const n = emitterCount(em);
  const put = (s) => lines.push(s);
  // 读位置一律用分量访问 `.x/.y/.z`：脚本 VM 不支持对取回来的 vec3 值取索引
  // （`p.position[0]` 会报 "index access requires an array…"），分量访问才是惯用写法。
  const PX = 'p.position.x', PY = 'p.position.y', PZ = 'p.position.z';

  if (em.placement === 'grid') {
    const cols = Math.max(1, em.cols | 0);
    put(`let cols = ${cols}`);
    put(`let rows = ceil(${n} / cols)`);
    put('let u = (i % cols) / max(1, cols - 1)');
    put('let v = floor(i / cols) / max(1, rows - 1)');
    return {
      lines,
      u: `(${PX} / ${F(em.spanX)} + 0.5)`,
      v: `(${PZ} / ${F(em.spanZ)} + 0.5)`,
      w: '0',
      pos: (u, v) => [`(${F(em.spanX)} * (${u} - 0.5))`, '0', `(${F(em.spanZ)} * (${v} - 0.5))`],
    };
  }

  if (em.placement === 'line') {
    put(`let u = ${n} > 1 ? i / ${n - 1} : 0`);
    return {
      lines,
      u: `(${PX} / ${F(em.length)} + 0.5)`,
      v: '0', w: '0',
      pos: (u) => [`(${F(em.length)} * (${u} - 0.5))`, '0', '0'],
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
    };
  }

  if (em.placement === 'point') {
    return { lines, u: '0', v: '0', w: '0', pos: () => ['0', '0', '0'] };
  }

  // disc / sphere / cube / volume：用 hash(seed, i) 做**确定性**分布。
  // hash 是运行时内建、两端逐位一致，所以不需要 random()，
  // 同一颗种子在编辑器预览与游戏内得到同一个分布。
  put(`let h0 = hash(${em.seed | 0}, i * 3 + 1)`);
  put(`let h1 = hash(${em.seed | 0}, i * 3 + 2)`);
  put(`let h2 = hash(${em.seed | 0}, i * 3 + 3)`);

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
    };
  }

  if (em.placement === 'sphere') {
    put('let zz = 2 * h0 - 1');
    put('let rr = sqrt(max(0, 1 - zz * zz))');
    put(`let u = ${F(em.radius)} * rr`);
    put('let v = zz');
    put('let w = 6.2831853 * h1');
    return {
      lines,
      u: `(sqrt(${PX} * ${PX} + ${PZ} * ${PZ}) / ${F(em.radius)})`,
      v: `(${PY} / ${F(em.radius)})`,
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
function emitBehavior(bhv, ctx) {
  const { uv, name } = ctx;
  const p = bhv.params;
  const L = [];
  const put = (s) => L.push('    ' + s);
  const ai = AXIS_INDEX[p.axis] ?? 1;
  const AX = ['x', 'y', 'z'][ai];

  if (bhv.type === 'wave') {
    // 经典正弦波网格：某轴上的位移 = amp · sin(u·freq + t) · cos(v·freq − 0.8t)
    //
    // 赋值一律写成「构造完整位置数组」而不是 `p.position[i] = ...`：
    // 一是不支持在取回来的 vec3 上取索引，二是完整数组更明确地表达「新位置」。
    // u/v 从**位置反推**（见 emitPlacement），位置是单一真源。
    const ph = name('ph'), wv = name('wv');
    put(`let ${ph} = this.time / 400 * ${F(p.speed)}`);
    put(`let ${wv} = ${F(p.amp)} * sin(${uv.u} * ${F(p.freq)} + ${ph}) * cos(${uv.v} * ${F(p.freq)} - ${ph} * 0.8)`);
    const c = ['p.position.x', 'p.position.y', 'p.position.z'];
    c[ai] = wv;
    put(`p.position = [${c[0]}, ${c[1]}, ${c[2]}]`);
    return L;
  }
  if (bhv.type === 'spin') {
    put(`p.rotation.${AX} = p.rotation.${AX} + ${F(p.speed)} * this.delta / 1000`);
    return L;
  }
  if (bhv.type === 'drift') {
    put(`p.position = [p.position.x + ${F(p.x)} * this.delta / 1000, p.position.y + ${F(p.y)} * this.delta / 1000, p.position.z + ${F(p.z)} * this.delta / 1000]`);
    return L;
  }
  if (bhv.type === 'pulse') {
    const sc = name('sc');
    put(`let ${sc} = 1 + ${F(p.amt)} * sin(this.time / 1000 * ${F(p.speed)} * 6.2831853)`);
    put(`p.scale = [p.scale[0] * ${sc}, p.scale[1] * ${sc}]`);
    return L;
  }
  if (bhv.type === 'spectrum') {
    const ph = name('ph');
    put(`let ${ph} = this.time / 400 * ${F(p.speed)}`);
    put(`p.color = [${F(p.r)} + ${F(p.r)} * sin(${uv.u} * 4 + ${ph}), ${F(p.g)} + ${F(p.g)} * cos(${uv.v} * 4 - ${ph}), ${F(p.b)} + ${F(1 - p.b)} * sin(p.position.y), 1]`);
    return L;
  }
  return L;
}

/**
 * 编译「形状 + 发射器 + 行为」为一段生成程序。
 * @param {object} shape { placement/… ，或已 coerce 的发射器 }
 * @param {object[]} behaviors 行为数组（可空）
 * @returns {{ok:boolean, source?:string, reason?:string, stats?:object}}
 */
export function compileEmitter(rawShape, rawBehaviors = []) {
  const em = coerceEmitter(rawShape);
  const n = emitterCount(em);
  const behaviors = rawBehaviors.map(coerceBehavior).filter(Boolean);
  const pl = emitPlacement(em);

  const lines = [];
  lines.push('// 由编辑器发射器编译生成：改参数后请重新导出，不要手改');
  lines.push(`// 排布 ${em.placement}｜${n} 点｜行为 ${behaviors.map(b => b.type).join('+') || '无'}`);

  // 形状级变换的 u/v 字段：行为靠它们区分粒子（spawn 序号没有暴露给脚本）
  lines.push('func setup() {');
  lines.push('  let i = 0');
  lines.push(`  while (i < ${n}) {`);
  // u/v/w 由 emitPlacement 自己声明（每种排布算的东西不同，不在这里预声明，否则重复声明）
  for (const l of pl.lines) lines.push('    ' + l);
  const pos = pl.pos('u', 'v', 'w');
  lines.push('    this.spawn({');
  lines.push(`      position: [${pos[0]}, ${pos[1]}, ${pos[2]}],`);
  lines.push(`      scale: ${F(em.scale)},`);
  lines.push(`      glow: ${em.glow ? 'true' : 'false'},`);
  lines.push(`      light: ${em.light},`);
  lines.push(`      life: ${em.life}`);
  lines.push('    })');
  lines.push('    i = i + 1');
  lines.push('  }');
  lines.push('}');

  if (behaviors.length > 0) {
    lines.push('');
    lines.push('func process() {');
    lines.push('  for (const p of this.particles) {');
    // 临时变量命名空间在整个 process 块上共享，避免多个行为各自声明 `let ph`
    const used = new Set();
    const ctx = {
      uv: pl,
      name: (base) => {
        if (!used.has(base)) { used.add(base); return base; }
        let i = 2;
        while (used.has(base + i)) i++;
        used.add(base + i);
        return base + i;
      },
    };
    for (const b of behaviors) for (const l of emitBehavior(b, ctx)) lines.push(l);
    lines.push('  }');
    lines.push('}');
  }

  const source = lines.join('\n');
  return {
    ok: true,
    source,
    stats: { particles: n, behaviors: behaviors.length, placement: em.placement },
  };
}
