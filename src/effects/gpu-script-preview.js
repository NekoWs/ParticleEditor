// 手写脚本层的 GPU 预览（P2 主路径）：process 走 script-tsl 的 TSL compute。
// 初始数据：VM 在 t=0 跑一次 setup + 首帧 process，把结果写进存储缓冲的 CPU 侧数组——
// 缓冲首次创建时随队上传，之后全部 GPU 写（零回读）。
// 倒退重放：spawn 快照缓冲 + 单调用复位 compute 把粒子缓冲还原到初始状态。
// 引擎级「寿命到期移除」（pruneExpired）：全 GPU 脚本的 spawn 只在 setup（t=0 时刻），
// 所以到期条件退化为 life>=0 && time>=life，由剪枝 compute 把到期粒子压成 0。
// 只接受「全 GPU」脚本：含 tick / 免同步段 / process 里 spawn 的都会回退 CPU（见 script-tsl）。
// TSL 节点是 Proxy 构造的，文件级压掉 WebStorm 对 .lessThan 等的误报。
//noinspection JSUnresolvedFunction, JSUnresolvedVariable

import * as THREE from 'three/webgpu';
import { storage, instanceIndex, Fn, If, uint } from 'three/tsl';
import { makeParticleQuadGeometry } from '../viewport/particle-quad.js';
import { makeGpuPreviewMaterial } from './gpu-emitter-preview.js';
import { compileScriptProcessTSL } from '../script/script-tsl.js';
import { createPreviewRunner } from '../script/preview-runtime.js';
import { parseProgram } from '../script/parser.js';
import { PARTICLE_FIELDS } from '../script/emit-wgsl.js';

const F = PARTICLE_FIELDS;

// VM 粒子记录 → 扁平 stride f32（标准 27 字段 + 自定义字段槽；dir/uv 等脚本层不用的字段给默认）
function writeParticle(arr, i, w, stride, custom) {
  const o = i * stride;
  const F = PARTICLE_FIELDS;
  arr[o + F.px] = w.pos[0]; arr[o + F.py] = w.pos[1]; arr[o + F.pz] = w.pos[2];
  arr[o + F.vx] = w.vel[0]; arr[o + F.vy] = w.vel[1]; arr[o + F.vz] = w.vel[2];
  arr[o + F.cr] = w.color[0]; arr[o + F.cg] = w.color[1]; arr[o + F.cb] = w.color[2]; arr[o + F.ca] = w.color[3];
  arr[o + F.rx] = (w.rotation && w.rotation[0]) || 0;
  arr[o + F.ry] = (w.rotation && w.rotation[1]) || 0;
  arr[o + F.rz] = (w.rotation && w.rotation[2]) || 0;
  arr[o + F.scale] = w.scale;
  arr[o + F.sx] = w.scale;
  arr[o + F.glow] = w.glow ? 1 : 0;
  arr[o + F.light] = Number(w.light) || 0;
  arr[o + F.life] = w.life;
  arr[o + F.billboard] = w.billboard === false ? 0 : 1;
  arr[o + F.dx] = 0; arr[o + F.dy] = 0; arr[o + F.dz] = 0;
  arr[o + F.ix] = i;
  arr[o + F.sr] = (i * 0.618033988749895) % 1;
  arr[o + F.bx] = w.pos[0]; arr[o + F.by] = w.pos[1]; arr[o + F.bz] = w.pos[2];
  // 自定义字段：VM 侧存在 w.cf 里，按编译器注册的槽位写入
  if (custom && w.cf) {
    for (const [name, off] of custom) {
      const v = w.cf[name];
      arr[o + off] = typeof v === 'number' ? v : 0;
    }
  }
}

/**
 * 建一个手写脚本层的 GPU 预览。不适用时返回 { mode:'cpu', reason }（调用方走 VM 并明示）。
 * @param {string} source 脚本源码
 * @param {{cap?:number, blending?:number}} [opts]
 * @returns {{mode:string, reason?:string, mesh?:object, n?:number, cap?:number, setup?:function, advance?:function, dispose?:function}}
 */
export function createGpuScriptPreview(source, opts = {}) {
  const cap = Math.max(1, Number(opts.cap) | 0 || 20000);
  const compiled = compileScriptProcessTSL(source, { cap });
  if (!compiled.ok) return { mode: 'cpu', reason: compiled.reason };
  // tick 阶段会改全局状态，GPU 路径暂不覆盖（有 tick 一律回退，不悄悄丢行为）
  try {
    if (parseProgram(String(source || '')).tick) return { mode: 'cpu', reason: '含 tick 阶段，暂不支持 GPU 预览' };
  } catch (e) {
    return { mode: 'cpu', reason: '脚本语法错误：' + String(e && e.message ? e.message : e) };
  }
  let init;
  try {
    const runner = createPreviewRunner(source, { seed: 0, maxParticles: cap });
    const r = runner.advanceTo(0);
    init = r.particles;
  } catch (e) {
    return { mode: 'cpu', reason: 'VM 初始化失败：' + String(e && e.message ? e.message : e) };
  }
  // 免同步段：对象级 CPU 语句（不碰粒子）由 VM 每帧代跑；cap=1 只是占位，粒子循环体空转不产生输出
  let freeRunner = null;
  let freeWarned = false;
  if (compiled.mixedFree) {
    try {
      freeRunner = createPreviewRunner(source, { seed: 0, maxParticles: 1 });
      freeRunner.advanceTo(0);
    } catch (e) {
      return { mode: 'cpu', reason: '免同步段 VM 初始化失败：' + String(e && e.message ? e.message : e) };
    }
  }
  // 初始数据写进缓冲的 CPU 侧数组：首次 GPU 使用时随队上传；空槽位记「已死」（life=0）
  const stride = compiled.stride;
  const custom = compiled.custom;
  const arr = /** @type {Float32Array} */ (compiled.attr.array);
  for (let i = 0; i < cap; i++) {
    if (i < init.length) writeParticle(arr, i, init[i], stride, custom);
    else {
      const o = i * stride;
      arr[o + F.life] = 0;
      arr[o + F.scale] = 0;
      arr[o + F.sx] = 0;
    }
  }
  const particles = storage(/** @type {THREE.BufferAttribute} */ (compiled.attr), 'float', cap * stride);
  const spawnAttr = new THREE.StorageBufferAttribute(new Float32Array(arr), 1);
  const spawnBuf = storage(spawnAttr, 'float', cap * stride);
  const E = (buf, idx, off) => buf.element(idx.mul(uint(stride)).add(uint(off)));
  // 复位 compute：倒退重放时把粒子缓冲还原到初始（spawn 快照）
  const resetFn = Fn(() => {
    const idx = instanceIndex;
    If(idx.lessThan(cap), () => {
      for (let off = 0; off < stride; off++) {
        E(particles, idx, off).assign(E(spawnBuf, idx, off));
      }
    });
  })().compute(cap);
  // 剪枝 compute：寿命到期（life>=0 且 time>=life）压成 0，与 VM pruneExpired 同语义
  const pruneFn = Fn(() => {
    const idx = instanceIndex;
    If(idx.lessThan(cap), () => {
      const life = E(particles, idx, F.life);
      const expired = life.greaterThanEqual(0.0).and(compiled.time.greaterThanEqual(life));
      If(expired, () => {
        E(particles, idx, F.scale).assign(0.0);
      });
    });
  })().compute(cap);
  const material = makeGpuPreviewMaterial(particles, opts.blending == null ? THREE.NormalBlending : opts.blending, stride);
  const geo = makeParticleQuadGeometry();
  const mesh = new THREE.InstancedMesh(geo, material, cap);
  mesh.frustumCulled = false;
  const st = { lastT: 0, lastProcessT: 0 };
  return {
    mode: 'gpu',
    mesh,
    n: init.length,
    cap,
    /** 每粒子 f32 步长（27 + 自定义字段数；拾取回读与材质都用它） */
    stride,
    /** 粒子存储缓冲（P3 拾取回读用） */
    attr: compiled.attr,
    /** 首次创建时调用一次：让两个缓冲带着初始数据完成创建（复位一次，幂等） */
    setup(renderer) {
      renderer.compute(resetFn);
    },
    /** 推进到 timeMs（局部毫秒）；倒退时复位重放。tick 不存在（有 tick 的脚本已回退）。 */
    advance(renderer, timeMs) {
      const T = Math.max(0, Number(timeMs) || 0);
      if (freeRunner) {
        try { freeRunner.advanceTo(T); }
        catch (e) {
          if (!freeWarned) {
            freeWarned = true;
            console.warn('免同步段 VM 推进失败：', e);
          }
        }
      }
      if (T < st.lastT) {
        renderer.compute(resetFn);
        st.lastT = 0;
        st.lastProcessT = 0;
      }
      if (T !== st.lastProcessT) {
        compiled.time.value = T;
        renderer.compute(compiled.computeFn);
        renderer.compute(pruneFn);
        st.lastProcessT = T;
      }
      st.lastT = T;
    },
    dispose() {
      mesh.removeFromParent();
      geo.dispose();
      material.dispose();
    },
  };
}