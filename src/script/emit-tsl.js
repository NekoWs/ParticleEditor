// 发射器 → TSL 计算节点（P1 预览 GPU 化的集成层）。
// three 的 renderer.compute 只吃 TSL 节点图，原生 WGSL 字符串进不了管线，所以这里用 TSL
// 把 setup + process 的数学再生成一份（与 emit-wgsl 的 WGSL/模型同一套公式与舍入）。
// 粒子写进扁平 Float32 StorageBufferAttribute（布局见 emit-wgsl 的 PARTICLE_FIELDS），
// 之后该 attribute 可直接挂到渲染几何上当实例属性——零回读。
// 跨帧状态（__offset/__layerRot/环数量轨道增量）走第二个小存储缓冲 + 单调用帧前导 compute。
// TSL 节点是 Proxy 构造的：.assign/.lessThan/Fn 调用等对 WebStorm 类型不可见（三.js 官方源码
// 同样用 noinspection 压这类误报），这里文件级压掉。
//noinspection JSUnresolvedFunction, JSUnresolvedVariable, JSCheckFunctionSignatures

import * as THREE from 'three/webgpu';
import {
  Fn, If, select, array, storage, instanceIndex, vec3, uniform,
  sin, cos, sqrt, pow, floor, max, min, fract, equal,
  bitXor, bitAnd, shiftRight, float, uint,
} from 'three/tsl';
import { coerceEmitter, emitterCount, coerceBehavior, AXIS_INDEX } from './emitters.js';
import { buildEmitterPseudo, placementSpan, trackToCurve } from './emit-compile.js';
import { coerceCurve, isCurve } from './curves.js';
import { EASINGS, EASING_NONE } from '../state/constants.js';
import { cubicBezier } from './easing.js';
import { PARTICLE_FIELD_COUNT, PARTICLE_FIELDS, f8Num, f4Num, frameStateInitial } from './emit-wgsl.js';

// —— hash01 的 TSL 版：与 WGSL/JS 位级一致（u32 回绕 = JS |0 回绕）——
const hash01Tsl = Fn(([seed, salt]) => {
  let x = bitXor(uint(seed), uint(salt)).add(uint(0x9e3779b9));
  x = bitXor(x, shiftRight(x, uint(16))).mul(uint(0x85ebca6b));
  x = bitXor(x, shiftRight(x, uint(13))).mul(uint(0xc2b2ae35));
  x = bitXor(x, shiftRight(x, uint(16)));
  return float(bitAnd(x, uint(0x7fffffff))).div(2147483648.0);
});
const hashAtTsl = (seed, idx, lane) => hash01Tsl(uint(seed), idx.mul(uint(8)).add(uint(lane)));

// 球面随机方向（与 emit-compile emitDir 同式）
const emitDirTsl = Fn(([a, b]) => {
  const aa = a.mul(6.2831853);
  const bb = b.mul(2.0).sub(1.0);
  const rr = sqrt(max(0.0, float(1.0).sub(bb.mul(bb))));
  return vec3(rr.mul(cos(aa)), bb, rr.mul(sin(aa)));
});

// 帧状态缓冲布局（与 emit-wgsl 的 FRAME_STATE_WGSL 字段顺序一致）
export const FRAME_FIELDS = {
  offPrevX: 0, offPrevY: 1, offPrevZ: 2,
  rotPrevX: 3, rotPrevY: 4, rotPrevZ: 5,
  ringPrevC: 6, ctfVal: 7,
  offDX: 8, offDY: 9, offDZ: 10,
  rotSinX: 11, rotCosX: 12, rotSinY: 13, rotCosY: 14, rotSinZ: 15, rotCosZ: 16,
  ocX: 17, ocY: 18, ocZ: 19,
  ringDelta: 20,
};
export const FRAME_FIELD_COUNT = 21;

// 曲线 → TSL 表达式（与 compileCurve/curveWGSL 同语义：F4 舍入 + 缓动 LUT + 嵌套 select）
function curveTSL(raw, tNode) {
  const c = coerceCurve(raw);
  if (c.type === 'const') return { expr: float(f4Num(c.v)) };
  if (c.type === 'sine') {
    const phase = Number.isFinite(c.phase) ? c.phase : 0;
    return {
      expr: float(f4Num(c.base)).add(
        float(f4Num(c.amp)).mul(sin(6.2831853).mul(tNode.div(f4Num(c.periodMs)).add(f4Num(phase)))),
      ),
    };
  }
  const keys = c.keys;
  const tt = keys.map((k) => k[0] / 1000);
  const lutOf = (easing) => {
    const p = Array.isArray(easing) ? easing.slice(0, 4) : (EASINGS[easing] || EASINGS[0]).slice(1);
    const vals = [];
    for (let i = 0; i <= 32; i++) vals.push(f4Num(cubicBezier(i / 32, p[0], p[1], p[2], p[3])));
    return array(...vals);
  };
  let expr = float(f4Num(keys[keys.length - 1][1]));
  for (let i = keys.length - 2; i >= 0; i--) {
    const [t0, v0] = keys[i];
    const [t1, v1] = keys[i + 1];
    const easing = keys[i + 1][2];
    const span = (t1 - t0) / 1000;
    let local = span > 0 ? tNode.sub(f4Num(tt[i])).div(f4Num(span)) : float(0);
    if (easing === EASING_NONE) {
      local = float(0);
    } else {
      const p = Array.isArray(easing) ? easing.slice(0, 4) : (EASINGS[easing] || EASINGS[0]).slice(1);
      const linear = p[0] === p[1] && p[2] === p[3];
      if (!linear && !(easing === undefined || easing === 0)) {
        const lut = lutOf(easing);
        const idx = uint(min(31.0, floor(local.mul(32.0))));
        local = lut.element(idx)
          .add(lut.element(idx.add(uint(1))).sub(lut.element(idx)).mul(local.mul(32.0).sub(floor(local.mul(32.0)))));
      }
      if (c.type === 'smooth') local = local.mul(local).mul(float(3.0).sub(2.0.mul(local)));
    }
    const seg = float(f4Num(v0)).add(float(f4Num(v1)).sub(float(f4Num(v0))).mul(local));
    expr = select(expr, seg, tNode.lessThan(f4Num(tt[i + 1])));
  }
  expr = select(expr, float(f4Num(keys[0][1])), tNode.lessThan(f4Num(tt[0])));
  return { expr };
}

// 排布 → TSL 位置表达式 {x,y,z}（与 emit-wgsl 的 placementLinesWGSL 同公式）
function placementNodesTSL(em, idx, n) {
  const f = f8Num;
  if (em.placement === 'grid') {
    const cols = Math.max(1, em.cols | 0);
    const rows = Math.max(1, Math.ceil(n / cols));
    const u = float(idx.mod(uint(cols))).div(f(Math.max(1, cols - 1)));
    const v = floor(float(idx.div(uint(cols)))).div(f(Math.max(1, rows - 1)));
    return { x: f(em.spanX).mul(u.sub(0.5)), y: float(0), z: f(em.spanZ).mul(v.sub(0.5)) };
  }
  if (em.placement === 'line') {
    const u = float(idx).div(f(Math.max(1, n - 1)));
    return { x: f(em.length).mul(u.sub(0.5)), y: float(0), z: float(0) };
  }
  if (em.placement === 'ring') {
    const u = float(idx).div(f(n));
    return {
      x: f(em.radius).mul(sin(u.mul(6.2831853))),
      y: float(f(em.y)),
      z: f(em.radius).mul(cos(u.mul(6.2831853))),
    };
  }
  if (em.placement === 'point') return { x: float(0), y: float(0), z: float(0) };
  const h0 = hashAtTsl(em.seed, idx, 1);
  const h1 = hashAtTsl(em.seed, idx, 2);
  const h2 = hashAtTsl(em.seed, idx, 3);
  if (em.placement === 'disc') {
    const rr = sqrt(h0);
    const u = rr.mul(f(em.radius));
    const v = h1.mul(6.2831853);
    return { x: u.mul(cos(v)), y: float(0), z: u.mul(sin(v)) };
  }
  if (em.placement === 'sphere') {
    if (em.place === 'spiral') {
      const turns = Math.max(1, em.turns | 0);
      const th = float(idx).mul(3.14159265358979).div(f(n));
      const zz = cos(th);
      const ang = float(idx).mul(f(6.2831853 * turns)).div(f(n));
      const u = f(em.radius).mul(sin(th));
      return { x: u.mul(cos(ang)), y: f(em.radius).mul(zz), z: u.mul(sin(ang)) };
    }
    const zz = h0.mul(2.0).sub(1.0);
    const rr = sqrt(max(0.0, float(1.0).sub(zz.mul(zz))));
    const u = f(em.radius).mul(rr);
    const w = h1.mul(6.2831853);
    return { x: u.mul(cos(w)), y: f(em.radius).mul(zz), z: u.mul(sin(w)) };
  }
  if (em.placement === 'ball') {
    const zz = h0.mul(2.0).sub(1.0);
    const rr = sqrt(max(0.0, float(1.0).sub(zz.mul(zz))));
    const rr3 = pow(h2, f(1 / 3));
    const u = f(em.radius).mul(rr).mul(rr3);
    const v = f(em.radius).mul(zz).mul(rr3);
    const w = h1.mul(6.2831853);
    return { x: u.mul(cos(w)), y: v, z: u.mul(sin(w)) };
  }
  if (em.placement === 'lattice') {
    const side = Math.max(2, em.n | 0);
    const d = side - 1;
    const lx = idx.mod(uint(side));
    const ly = idx.div(uint(side)).mod(uint(side));
    const lz = idx.div(uint(side * side));
    return {
      x: f(em.sizeX).mul(float(lx).div(f(d)).sub(0.5)),
      y: f(em.sizeY).mul(float(ly).div(f(d)).sub(0.5)),
      z: f(em.sizeZ).mul(float(lz).div(f(d)).sub(0.5)),
    };
  }
  // cube / volume
  return {
    x: f(em.size).mul(h0.sub(0.5)),
    y: f(em.size).mul(h1.sub(0.5)),
    z: f(em.size).mul(h2.sub(0.5)),
  };
}

// 往指定 storage 节点里发 setup（写扁平粒子布局）
function emitSetupInto(particles, em, n) {
  const f = f8Num;
  const F = PARTICLE_FIELDS;
  const W = (idx, off) => particles.element(idx.mul(uint(PARTICLE_FIELD_COUNT)).add(uint(off)));
  return Fn(() => {
    const idx = instanceIndex;
    If(idx.lessThan(n), () => {
      let pos = placementNodesTSL(em, idx, n);
      const jitPos = f(em.jitter);
      if (jitPos > 0) {
        const jd = emitDirTsl(hashAtTsl(em.seed, idx, 2), hashAtTsl(em.seed, idx, 3));
        const signed = em.placement === 'sphere' || em.placement === 'ring' || em.placement === 'ball';
        const jr = jitPos.mul(hashAtTsl(em.seed, idx, 4))
          .mul(signed ? hashAtTsl(em.seed, idx, 5).mul(2.0).sub(1.0) : 1.0);
        pos = {
          x: pos.x.add(jd.x.mul(jr)),
          y: pos.y.add(jd.y.mul(jr)),
          z: pos.z.add(jd.z.mul(jr)),
        };
      }
      const dir = emitDirTsl(hashAtTsl(em.seed, idx, 2), hashAtTsl(em.seed, idx, 3));
      const spd = f(em.speed);
      const jitSpd = f(em.speedJitter);
      const mag = spd > 0
        ? spd.mul(jitSpd.mul(hashAtTsl(em.seed, idx, 4).sub(0.5)).mul(2.0).add(1.0))
        : float(0);
      const jitScale = f(em.scaleJitter);
      const baseScale = f(em.scale)
        .mul(jitScale > 0 ? jitScale.mul(hashAtTsl(em.seed, idx, 8).sub(0.5)).mul(2.0).add(1.0) : 1.0);
      const jitLife = f(em.lifeJitter);
      const lifeExpr = Number(em.life) >= 0
        ? f(em.life).mul(jitLife.mul(hashAtTsl(em.seed, idx, 7).sub(0.5)).mul(2.0).add(1.0))
        : float(-1);

      W(idx, F.px).assign(pos.x);
      W(idx, F.py).assign(pos.y);
      W(idx, F.pz).assign(pos.z);
      W(idx, F.vx).assign(dir.x.mul(mag));
      W(idx, F.vy).assign(dir.y.mul(mag));
      W(idx, F.vz).assign(dir.z.mul(mag));
      W(idx, F.cr).assign(1.0);
      W(idx, F.cg).assign(1.0);
      W(idx, F.cb).assign(1.0);
      W(idx, F.ca).assign(1.0);
      W(idx, F.rx).assign(0.0);
      W(idx, F.ry).assign(0.0);
      W(idx, F.rz).assign(0.0);
      W(idx, F.scale).assign(baseScale);
      W(idx, F.sx).assign(baseScale);
      W(idx, F.glow).assign(em.glow ? 1.0 : 0.0);
      W(idx, F.light).assign(f(em.light));
      W(idx, F.life).assign(lifeExpr);
      W(idx, F.billboard).assign(1.0);
      W(idx, F.dx).assign(dir.x);
      W(idx, F.dy).assign(dir.y);
      W(idx, F.dz).assign(dir.z);
      W(idx, F.ix).assign(float(idx));
      W(idx, F.sr).assign(fract(float(idx).mul(0.618033988749895)));
      W(idx, F.bx).assign(pos.x);
      W(idx, F.by).assign(pos.y);
      W(idx, F.bz).assign(pos.z);
    });
  }).compute(n);
}

/**
 * 发射器 setup → TSL compute 节点（一粒子一调用，写扁平存储缓冲）。
 * @param {object} rawShape 发射器参数（与 compileEmitter 同一形状）
 * @returns {{computeFn:object, attr:object, n:number}} attr 为 StorageBufferAttribute（扁平 f32）
 */
export function buildEmitterSetupComputeTSL(rawShape) {
  const em = coerceEmitter(rawShape);
  const n = emitterCount(em);
  const attr = new THREE.StorageBufferAttribute(new Float32Array(n * PARTICLE_FIELD_COUNT), 1);
  const particles = storage(attr, 'float', n * PARTICLE_FIELD_COUNT);
  const computeFn = emitSetupInto(particles, em, n);
  return { computeFn, attr, n };
}

// 逐行为 TSL 语句（在 process Fn 的闭包里执行，直接发 assign）
function emitBehaviorTSL(b, c) {
  const p = b.params || {};
  const f = f8Num;
  const num = (key) => {
    const raw = p[key] !== undefined ? p[key] : 0;
    if (!isCurve(raw)) return { expr: float(f(Number(raw) || 0)) };
    return curveTSL(raw, c.t);
  };
  const posOf = (axis) => {
    const span = c.spans[axis];
    if (!(span > 0)) return float(0);
    const comp = axis === 'x' ? c.px : (axis === 'y' ? c.py : c.pz);
    return span === 1 ? comp : comp.div(f(span));
  };
  const ai = AXIS_INDEX[p.axis] ?? 1;

  if (b.type === 'wave') {
    const amp = num('amp'), freq = num('freq'), speed = num('speed');
    const ph = c.t.div(400.0).mul(speed.expr);
    const wv = amp.expr.mul(sin(posOf('x').mul(freq.expr).add(ph))).mul(cos(posOf('z').mul(freq.expr).sub(ph.mul(0.8))));
    const comps = [c.px, c.py, c.pz];
    comps[ai] = wv;
    c.W(F_PX).assign(comps[0]);
    c.W(F_PY).assign(comps[1]);
    c.W(F_PZ).assign(comps[2]);
    return;
  }
  if (b.type === 'spin') {
    const rot = c.R(F_RX + ai);
    c.W(F_RX + ai).assign(rot.add(num('speed').expr.mul(c.dt).div(1000.0)));
    return;
  }
  if (b.type === 'spectrum') {
    const r = num('r'), g = num('g'), b2 = num('b'), speed = num('speed');
    const baseR = num('baseR'), baseG = num('baseG'), baseB = num('baseB');
    const spatial = num('spatial'), phase = num('phase');
    const ph = c.t.div(400.0).mul(speed.expr).add(phase.expr);
    c.W(F_CR).assign(max(0.0, min(1.0, baseR.expr.add(r.expr.mul(sin(posOf('x').mul(spatial.expr).add(ph)))))));
    c.W(F_CG).assign(max(0.0, min(1.0, baseG.expr.add(g.expr.mul(cos(posOf('z').mul(spatial.expr).sub(ph)))))));
    c.W(F_CB).assign(max(0.0, min(1.0, baseB.expr.add(b2.expr.mul(sin(c.py))))));
    c.W(F_CA).assign(1.0);
    return;
  }
  if (b.type === 'gravity') {
    const g = num('g');
    const dv = g.expr.mul(c.dt).div(1000.0);
    c.W(F_VY).assign(c.vy.add(dv));
    c.W(F_PX).assign(c.px.add(c.R(F_VX).mul(c.dt).div(1000.0)));
    c.W(F_PY).assign(c.R(F_PY).add(c.R(F_VY).mul(c.dt).div(1000.0)));
    c.W(F_PZ).assign(c.pz.add(c.R(F_VZ).mul(c.dt).div(1000.0)));
    return;
  }
  if (b.type === 'drag') {
    const k = max(0.0, float(1.0).sub(num('factor').expr.mul(c.dt).div(1000.0)));
    c.W(F_VX).assign(c.vx.mul(k));
    c.W(F_VY).assign(c.vy.mul(k));
    c.W(F_VZ).assign(c.vz.mul(k));
    return;
  }
  if (b.type === 'spray') {
    const sp = num('speed'), spread = num('spread');
    const jx = hashAtTsl(c.em.seed, c.idx, 4).mul(2.0).sub(1.0);
    const jy = hashAtTsl(c.em.seed, c.idx, 5).mul(2.0).sub(1.0);
    const jz = hashAtTsl(c.em.seed, c.idx, 6).mul(2.0).sub(1.0);
    const dx = c.dx.mul(spread.expr.mul(jx).add(1.0));
    const dy = c.dy.mul(spread.expr.mul(jy).add(1.0));
    const dz = c.dz.mul(spread.expr.mul(jz).add(1.0));
    const dl = max(1e-6, sqrt(dx.mul(dx).add(dy.mul(dy)).add(dz.mul(dz))));
    c.W(F_VX).assign(dx.div(dl).mul(sp.expr));
    c.W(F_VY).assign(dy.div(dl).mul(sp.expr));
    c.W(F_VZ).assign(dz.div(dl).mul(sp.expr));
    c.W(F_PX).assign(c.R(F_PX).add(c.R(F_VX).mul(c.dt).div(1000.0)));
    c.W(F_PY).assign(c.R(F_PY).add(c.R(F_VY).mul(c.dt).div(1000.0)));
    c.W(F_PZ).assign(c.R(F_PZ).add(c.R(F_VZ).mul(c.dt).div(1000.0)));
    return;
  }
  if (b.type === '__gate') {
    const sc = num('sc'), ct = num('ct');
    const total = Math.max(1, Math.round(Number(p.n) || 0));
    if (c.em.placement === 'ring') {
      const ctf = uint(max(1.0, floor(ct.expr)));
      c.W(F_SCALE).assign(c.sx.mul(select(0.0, sc.expr, ct.expr.greaterThan(0.0).and(c.ix.lessThan(float(ctf))))));
    } else {
      c.W(F_SCALE).assign(c.sx.mul(select(0.0, sc.expr, c.sr.mul(f(total)).lessThan(ct.expr))));
    }
    return;
  }
  if (b.type === '__opacity') {
    c.W(F_CA).assign(max(0.0, min(1.0, num('v').expr)));
    return;
  }
  if (b.type === '__color') {
    c.W(F_CR).assign(max(0.0, min(1.0, num('r').expr)));
    c.W(F_CG).assign(max(0.0, min(1.0, num('g').expr)));
    c.W(F_CB).assign(max(0.0, min(1.0, num('b').expr)));
    return;
  }
  if (b.type === '__colorPoints') {
    const points = p.points || [];
    const sums = [float(0), float(0), float(0)];
    const adds = [float(0), float(0), float(0)];
    let tw = null;
    for (const cp of points) {
      const r = Math.max(0.001, Number(cp.radius) || 2);
      const strength = Number.isFinite(Number(cp.strength)) ? Number(cp.strength) : 1;
      const ddx = c.px.sub(f(cp.pos[0]));
      const ddy = c.py.sub(f(cp.pos[1]));
      const ddz = c.pz.sub(f(cp.pos[2]));
      const cw = max(0.0, float(1.0).sub(sqrt(ddx.mul(ddx).add(ddy.mul(ddy)).add(ddz.mul(ddz))).div(f(r)))).mul(f(strength));
      if (cp.blend === 'add') {
        adds[0] = adds[0].add(cw.mul(f(cp._rgb[0])));
        adds[1] = adds[1].add(cw.mul(f(cp._rgb[1])));
        adds[2] = adds[2].add(cw.mul(f(cp._rgb[2])));
      } else {
        tw = tw ? tw.add(cw) : cw;
        sums[0] = sums[0].add(cw.mul(f(cp._rgb[0])));
        sums[1] = sums[1].add(cw.mul(f(cp._rgb[1])));
        sums[2] = sums[2].add(cw.mul(f(cp._rgb[2])));
      }
    }
    if (points.length > 0) {
      const pick = (i, ch) => {
        const base = ch === 'r' ? c.cr : (ch === 'g' ? c.cg : c.cb);
        return tw ? sums[i].div(max(1e-6, tw)).add(adds[i]) : base.add(adds[i]);
      };
      c.W(F_CR).assign(max(0.0, min(1.0, pick(0, 'r'))));
      c.W(F_CG).assign(max(0.0, min(1.0, pick(1, 'g'))));
      c.W(F_CB).assign(max(0.0, min(1.0, pick(2, 'b'))));
    }
    return;
  }
  if (b.type === '__radius') {
    const k = num('v').expr.div(f(p.r0 > 0 ? p.r0 : 1));
    c.W(F_PX).assign(c.bx.mul(k));
    c.W(F_PY).assign(c.by.mul(k));
    c.W(F_PZ).assign(c.bz.mul(k));
    return;
  }
  if (b.type === '__center') {
    c.W(F_PX).assign(c.px.add(num('x').expr.sub(f(p.bx || 0))));
    c.W(F_PY).assign(c.py.add(num('y').expr.sub(f(p.by || 0))));
    c.W(F_PZ).assign(c.pz.add(num('z').expr.sub(f(p.bz || 0))));
    return;
  }
  if (b.type === '__offset') {
    c.W(F_PX).assign(c.px.add(c.fs(FRAME_FIELDS.offDX)));
    c.W(F_PY).assign(c.py.add(c.fs(FRAME_FIELDS.offDY)));
    c.W(F_PZ).assign(c.pz.add(c.fs(FRAME_FIELDS.offDZ)));
    return;
  }
  if (b.type === '__layerRot') {
    const x0 = c.px.sub(c.fs(FRAME_FIELDS.ocX));
    const y0 = c.py.sub(c.fs(FRAME_FIELDS.ocY));
    const z0 = c.pz.sub(c.fs(FRAME_FIELDS.ocZ));
    const y1 = y0.mul(c.fs(FRAME_FIELDS.rotCosX)).sub(z0.mul(c.fs(FRAME_FIELDS.rotSinX)));
    const z1 = y0.mul(c.fs(FRAME_FIELDS.rotSinX)).add(z0.mul(c.fs(FRAME_FIELDS.rotCosX)));
    const x2 = x0.mul(c.fs(FRAME_FIELDS.rotCosY)).add(z1.mul(c.fs(FRAME_FIELDS.rotSinY)));
    const z2 = x0.mul(-1.0).mul(c.fs(FRAME_FIELDS.rotSinY)).add(z1.mul(c.fs(FRAME_FIELDS.rotCosY)));
    const x3 = x2.mul(c.fs(FRAME_FIELDS.rotCosZ)).sub(y1.mul(c.fs(FRAME_FIELDS.rotSinZ)));
    const y3 = x2.mul(c.fs(FRAME_FIELDS.rotSinZ)).add(y1.mul(c.fs(FRAME_FIELDS.rotCosZ)));
    c.W(F_PX).assign(x3.add(c.fs(FRAME_FIELDS.ocX)));
    c.W(F_PY).assign(y3.add(c.fs(FRAME_FIELDS.ocY)));
    c.W(F_PZ).assign(z2.add(c.fs(FRAME_FIELDS.ocZ)));
    return;
  }
  if (b.type === '__evenRing') {
    const total = Math.max(1, Math.round(Number(p.n) || 0));
    const ra = p.fromBase
      ? c.ix.mul(6.2831853).mul(float(1.0).div(c.fs(FRAME_FIELDS.ctfVal)).sub(float(1.0).div(f(total))))
      : c.ix.mul(6.2831853).mul(c.fs(FRAME_FIELDS.ringDelta));
    const rcs = cos(ra);
    const rsn = sin(ra);
    c.W(F_PX).assign(c.px.mul(rcs).add(c.pz.mul(rsn)));
    c.W(F_PY).assign(c.py);
    c.W(F_PZ).assign(c.px.mul(-1.0).mul(rsn).add(c.pz.mul(rcs)));
  }
}

// 字段偏移短名（emitBehaviorTSL 内部用）
const F = PARTICLE_FIELDS;
const F_PX = F.px, F_PY = F.py, F_PZ = F.pz;
const F_VX = F.vx, F_VY = F.vy, F_VZ = F.vz;
const F_CR = F.cr, F_CG = F.cg, F_CB = F.cb, F_CA = F.ca;
const F_RX = F.rx;
const F_SCALE = F.scale;

/**
 * 发射器 setup + process → 一套 TSL compute（setup / 帧前导 / process 三个入口）。
 * @param {object} rawShape 发射器参数
 * @param {object[]} rawBehaviors 行为数组（on:false 会过滤）
 * @param {object} opts 与 compileEmitter 同形状（tracks/colorPoints/rot/offset/centerTracks/centerBase）
 * @returns {{setup:object, frame:object|null, process:object, attr:object, frameAttr:object, time:object, dt:object, n:number, needsFrame:boolean}}
 */
export function buildEmitterComputeTSL(rawShape, rawBehaviors = [], opts = {}) {
  const em = coerceEmitter(rawShape);
  const n = emitterCount(em);
  const behaviors = (rawBehaviors || []).filter(b => b && b.on !== false).map(coerceBehavior).filter(Boolean);
  const { prePseudo, pseudo } = buildEmitterPseudo(em, rawShape, opts, (t) => trackToCurve((opts.tracks || {})[t] ? opts.tracks[t].kf : null), (t) => trackToCurve((opts.centerTracks || {})[t] ? opts.centerTracks[t].kf : null));
  const all = [...prePseudo, ...behaviors, ...pseudo];
  const spans = placementSpan(em);

  const attr = new THREE.StorageBufferAttribute(new Float32Array(n * PARTICLE_FIELD_COUNT), 1);
  const particles = storage(attr, 'float', n * PARTICLE_FIELD_COUNT);
  const evenRing = all.find(b => b.type === '__evenRing');
  const frameAttr = new THREE.StorageBufferAttribute(
    new Float32Array(frameStateInitial(evenRing ? Math.max(1, Math.round(Number(evenRing.params.n) || 0)) : 0)),
    1,
  );
  const frameState = storage(frameAttr, 'float', FRAME_FIELD_COUNT);
  const timeN = uniform(0);
  const dtN = uniform(0);

  const setup = emitSetupInto(particles, em, n);

  // —— 帧前导（单调用）：__offset/__layerRot/__evenRing 的帧级状态更新 ——
  let frame = null;
  const needsFrame = all.some(b => b.type === '__offset' || b.type === '__layerRot' || b.type === '__evenRing');
  if (needsFrame) {
    frame = Fn(() => {
      If(equal(instanceIndex, uint(0)), () => {
        const t = timeN;
        const FS = (off) => frameState.element(uint(off));
        for (const b of all) {
          const p = b.params || {};
          const numF = (key) => {
            const raw = p[key] !== undefined ? p[key] : 0;
            return isCurve(raw) ? curveTSL(raw, t).expr : float(f8Num(Number(raw) || 0));
          };
          if (b.type === '__offset') {
            const x = numF('x'), y = numF('y'), z = numF('z');
            FS(FRAME_FIELDS.offDX).assign(select(x.sub(FS(FRAME_FIELDS.offPrevX)), x, FS(FRAME_FIELDS.offPrevX).lessThan(-9000.0)));
            FS(FRAME_FIELDS.offDY).assign(select(y.sub(FS(FRAME_FIELDS.offPrevY)), y, FS(FRAME_FIELDS.offPrevY).lessThan(-9000.0)));
            FS(FRAME_FIELDS.offDZ).assign(select(z.sub(FS(FRAME_FIELDS.offPrevZ)), z, FS(FRAME_FIELDS.offPrevZ).lessThan(-9000.0)));
            FS(FRAME_FIELDS.offPrevX).assign(x);
            FS(FRAME_FIELDS.offPrevY).assign(y);
            FS(FRAME_FIELDS.offPrevZ).assign(z);
          } else if (b.type === '__layerRot') {
            const deg = ['x', 'y', 'z'].map((a) => numF(a));
            const oc = { x: numF('ox'), y: numF('oy'), z: numF('oz') };
            const axes = [['x', FRAME_FIELDS.rotPrevX, FRAME_FIELDS.rotSinX, FRAME_FIELDS.rotCosX],
              ['y', FRAME_FIELDS.rotPrevY, FRAME_FIELDS.rotSinY, FRAME_FIELDS.rotCosY],
              ['z', FRAME_FIELDS.rotPrevZ, FRAME_FIELDS.rotSinZ, FRAME_FIELDS.rotCosZ]];
            axes.forEach(([a, prevOff, sinOff, cosOff], i) => {
              const rn = deg[i].mul(0.0174532925199433);
              const dn = select(rn.sub(FS(prevOff)), rn, FS(prevOff).lessThan(-9000.0));
              FS(prevOff).assign(rn);
              FS(sinOff).assign(sin(dn));
              FS(cosOff).assign(cos(dn));
            });
            FS(FRAME_FIELDS.ocX).assign(oc.x);
            FS(FRAME_FIELDS.ocY).assign(oc.y);
            FS(FRAME_FIELDS.ocZ).assign(oc.z);
          } else if (b.type === '__evenRing') {
            const ct = numF('ct');
            FS(FRAME_FIELDS.ctfVal).assign(max(1.0, floor(ct)));
            if (!p.fromBase) {
              FS(FRAME_FIELDS.ringDelta).assign(float(1.0).div(FS(FRAME_FIELDS.ctfVal)).sub(float(1.0).div(FS(FRAME_FIELDS.ringPrevC))));
              FS(FRAME_FIELDS.ringPrevC).assign(FS(FRAME_FIELDS.ctfVal));
            }
          }
        }
      });
    })().compute(1);
  }

  // —— 帧状态复位（单调用）：倒退重放时把 FrameState 写回初始值（哨兵 -99999、环初始计数）——
  let reset = null;
  if (needsFrame) {
    const initVals = frameStateInitial(evenRing ? Math.max(1, Math.round(Number(evenRing.params.n) || 0)) : 0);
    reset = Fn(() => {
      If(equal(instanceIndex, uint(0)), () => {
        initVals.forEach((v, i) => {
          frameState.element(uint(i)).assign(v);
        });
      });
    })().compute(1);
  }

  // —— process（逐粒子）——
  const process = Fn(() => {
    const idx = instanceIndex;
    If(idx.lessThan(n), () => {
      const t = timeN;
      const dt = dtN;
      const R = (off) => particles.element(idx.mul(uint(PARTICLE_FIELD_COUNT)).add(uint(off)));
      const W = (off) => particles.element(idx.mul(uint(PARTICLE_FIELD_COUNT)).add(uint(off)));
      const c = {
        em, idx, t, dt, spans,
        R, W,
        fs: (off) => frameState.element(uint(off)),
        px: R(F_PX), py: R(F_PY), pz: R(F_PZ),
        vx: R(F_VX), vy: R(F_VY), vz: R(F_VZ),
        cr: R(F_CR), cg: R(F_CG), cb: R(F_CB), ca: R(F_CA),
        sx: R(F.scale), ix: R(F.ix), sr: R(F.sr),
        dx: R(F.dx), dy: R(F.dy), dz: R(F.dz),
        bx: R(F.bx), by: R(F.by), bz: R(F.bz),
      };
      for (const b of all) emitBehaviorTSL(b, c);
    });
  })().compute(n);

  return { setup, frame, reset, process, attr, frameAttr, time: timeN, dt: dtN, n, needsFrame };
}