// 发射器 → TSL 计算节点（P1 预览 GPU 化的集成层）。
// three 的 renderer.compute 只吃 TSL 节点图，原生 WGSL 字符串进不了管线，所以这里用 TSL
// 把 setup 阶段的数学再生成一份（与 emit-wgsl 的 WGSL/模型同一套公式与舍入）。
// 粒子写进扁平 Float32 StorageBufferAttribute（布局见 emit-wgsl 的 PARTICLE_FIELDS），
// 之后该 attribute 可直接挂到渲染几何上当实例属性——零回读。
// process 阶段的 TSL 生成在后续轮次补。
// TSL 节点是 Proxy 构造的：.assign/.lessThan/Fn 调用等对 WebStorm 类型不可见（三.js 官方源码
// 同样用 noinspection 压这类误报），这里文件级压掉。
//noinspection JSUnresolvedFunction, JSUnresolvedVariable, JSCheckFunctionSignatures

import * as THREE from 'three/webgpu';
import {
  Fn, If, storage, instanceIndex, vec3, sin, cos, sqrt, pow, floor, max, fract,
  bitXor, bitAnd, shiftRight, float, uint,
} from 'three/tsl';
import { coerceEmitter, emitterCount } from './emitters.js';
import { PARTICLE_FIELD_COUNT, PARTICLE_FIELDS, f8Num } from './emit-wgsl.js';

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
  const rr = sqrt(max(0.0, 1.0.sub(bb.mul(bb))));
  return vec3(rr.mul(cos(aa)), bb, rr.mul(sin(aa)));
});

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
    const rr = sqrt(max(0.0, 1.0.sub(zz.mul(zz))));
    const u = f(em.radius).mul(rr);
    const w = h1.mul(6.2831853);
    return { x: u.mul(cos(w)), y: f(em.radius).mul(zz), z: u.mul(sin(w)) };
  }
  if (em.placement === 'ball') {
    const zz = h0.mul(2.0).sub(1.0);
    const rr = sqrt(max(0.0, 1.0.sub(zz.mul(zz))));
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

/**
 * 发射器 setup → TSL compute 节点（一粒子一调用，写扁平存储缓冲）。
 * @param {object} rawShape 发射器参数（与 compileEmitter 同一形状）
 * @returns {{computeFn:object, attr:object, n:number}} attr 为 StorageBufferAttribute（扁平 f32）
 */
export function buildEmitterSetupComputeTSL(rawShape) {
  const em = coerceEmitter(rawShape);
  const n = emitterCount(em);
  const f = f8Num;
  const F = PARTICLE_FIELDS;
  const attr = new THREE.StorageBufferAttribute(new Float32Array(n * PARTICLE_FIELD_COUNT), 1);
  const particles = storage(attr, 'float', n * PARTICLE_FIELD_COUNT);
  // 写入口：idx*27+字段偏移 → f32 元素
  const W = (idx, off) => particles.element(idx.mul(uint(PARTICLE_FIELD_COUNT)).add(uint(off)));

  const computeFn = Fn(() => {
    const idx = instanceIndex;
    If(idx.lessThan(n), () => {
      let pos = placementNodesTSL(em, idx, n);
      // 初始位置抖动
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
      // 基础方向与初速
      const dir = emitDirTsl(hashAtTsl(em.seed, idx, 2), hashAtTsl(em.seed, idx, 3));
      const spd = f(em.speed);
      const jitSpd = f(em.speedJitter);
      const mag = spd > 0
        ? spd.mul(1.0.add(jitSpd.mul(hashAtTsl(em.seed, idx, 4).sub(0.5)).mul(2.0)))
        : float(0);
      const jitScale = f(em.scaleJitter);
      const baseScale = f(em.scale)
        .mul(jitScale > 0 ? 1.0.add(jitScale.mul(hashAtTsl(em.seed, idx, 8).sub(0.5)).mul(2.0)) : 1.0);
      const jitLife = f(em.lifeJitter);
      const lifeExpr = Number(em.life) >= 0
        ? f(em.life).mul(1.0.add(jitLife.mul(hashAtTsl(em.seed, idx, 7).sub(0.5)).mul(2.0)))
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
  })().compute(n);

  return { computeFn, attr, n };
}