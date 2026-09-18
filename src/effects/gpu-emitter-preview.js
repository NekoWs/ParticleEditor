// 发射器层的 GPU 预览（P1 主路径）：setup/frame/process 三个 compute 全走 emit-tsl 的节点图，
// 渲染材质直接读**同一个**粒子存储缓冲（零回读）。
// 仅 WebGPU 后端可用：StorageBufferAttribute 是 WebGPU 专有，WebGL 回退路径由调用方走 VM。
// 不依赖 scene.js（它顶层建渲染器/摸 DOM，Node 测试加载不了），四边形几何复用 particle-quad.js。
// TSL 节点是 Proxy 构造的：.mul/.toVarying/Fn 调用对 WebStorm 类型不可见（与 emit-tsl 同款误报），文件级压掉。
//noinspection JSUnresolvedFunction, JSUnresolvedVariable, JSCheckFunctionSignatures

import * as THREE from 'three/webgpu';
import {
  storage, instanceIndex, uniform, vec3, vec4, Fn, select, cross, sin, cos, smoothstep,
  positionGeometry, modelViewMatrix, modelViewProjection, uint,
} from 'three/tsl';
import { makeParticleQuadGeometry } from '../viewport/particle-quad.js';
import { buildEmitterComputeTSL } from '../script/emit-tsl.js';
import { PARTICLE_FIELDS, PARTICLE_FIELD_COUNT } from '../script/emit-wgsl.js';
import { PARTICLE_SIZE_FACTOR } from '../state/constants.js';

// 近景淡出范围（GPU 预览材质自己的 uniform；main 接线时与 VM 预览材质同步设同一组值）
const gpuCamFade = uniform(new THREE.Vector2(0, 0));
export function setGpuPreviewCamFade(range) {
  gpuCamFade.value = new THREE.Vector2(Number(range && range[0]) || 0, Number(range && range[1]) || 0);
}

// 逐粒子四元数旋转（q·v·q⁻¹ 化简；与 scene.js 的粒子材质同式）
const quatRotateTsl = Fn(([q, v]) => {
  const t = cross(q.xyz, v).mul(2.0);
  return v.add(q.w.mul(t)).add(cross(q.xyz, t));
});
// 欧拉角（度，内旋 XYZ）→ 四元数（与 emitter-preview 的 eulerQuat 同式）
const eulerQuatTsl = Fn(([x, y, z]) => {
  const d = 0.0174532925199433 / 2.0; // 度 → 半角弧度
  const xh = x.mul(d), yh = y.mul(d), zh = z.mul(d);
  const cx = cos(xh), sx = sin(xh), cy = cos(yh), sy = sin(yh), cz = cos(zh), sz = sin(zh);
  return vec4(
    sx.mul(cy).mul(cz).sub(cx.mul(sy).mul(sz)),
    cx.mul(sy).mul(cz).add(sx.mul(cy).mul(sz)),
    cx.mul(cy).mul(sz).sub(sx.mul(sy).mul(cz)),
    cx.mul(cy).mul(cz).add(sx.mul(sy).mul(sz)),
  );
});

// 读存储缓冲里的粒子字段（扁平 27 f32/粒子，布局见 emit-wgsl）。
// 导出：手写脚本层的 GPU 预览复用同一份材质（同一布局）。
export function makeGpuPreviewMaterial(particlesNode, blending) {
  const F = PARTICLE_FIELDS;
  const R = (off) => particlesNode.element(instanceIndex.mul(uint(PARTICLE_FIELD_COUNT)).add(uint(off)));
  const vColor = vec4(R(F.cr), R(F.cg), R(F.cb), R(F.ca)).toVarying('vColor');
  let vCamDist = null;
  const vertexNode = Fn(() => {
    const camRight = vec3(modelViewMatrix[0][0], modelViewMatrix[1][0], modelViewMatrix[2][0]);
    const camUp = vec3(modelViewMatrix[0][1], modelViewMatrix[1][1], modelViewMatrix[2][1]);
    const quat = eulerQuatTsl(R(F.rx), R(F.ry), R(F.rz));
    const size = R(F.scale).mul(PARTICLE_SIZE_FACTOR);
    const bill = R(F.billboard);
    const billRight = quatRotateTsl(quat, camRight);
    const billUp = quatRotateTsl(quat, camUp);
    const localRight = quatRotateTsl(quat, vec3(1.0, 0.0, 0.0));
    const localUp = quatRotateTsl(quat, vec3(0.0, 1.0, 0.0));
    const offset = select(
      bill.greaterThan(0.5),
      billRight.mul(positionGeometry.x.mul(size)).add(billUp.mul(positionGeometry.y.mul(size))),
      localRight.mul(positionGeometry.x.mul(size)).add(localUp.mul(positionGeometry.y.mul(size))),
    );
    const worldPos = vec4(vec3(R(F.px), R(F.py), R(F.pz)).add(offset), 1.0);
    vCamDist = modelViewMatrix.mul(worldPos).z.negate().toVarying('vCamDist');
    return modelViewProjection.mul(worldPos);
  })();
  const fragmentNode = Fn(() => {
    const alpha = select(
      gpuCamFade.y.greaterThan(gpuCamFade.x),
      vColor.a.mul(smoothstep(gpuCamFade.x, gpuCamFade.y, vCamDist)),
      vColor.a,
    );
    alpha.lessThan(0.003).discard();
    return vec4(vColor.rgb, alpha);
  })();
  const m = new THREE.NodeMaterial();
  m.transparent = true;
  m.depthWrite = false;
  m.blending = blending;
  m.vertexNode = vertexNode;
  m.fragmentNode = fragmentNode;
  return m;
}

/**
 * 建一个发射器层的 GPU 预览实例（网格 + 驱动入口）。
 * 调用方负责把 mesh 加进场景，并按帧调 update；WebGPU 后端判定由调用方做。
 * @param {object} rawShape 发射器参数（与 compileEmitter 同一形状）
 * @param {object[]} rawBehaviors 行为数组
 * @param {object} opts 与 compileEmitter 同形状（tracks/colorPoints/rot/offset/centerTracks/centerBase）
 * @param {number} [blending] 混合模式（Normal/Additive，按层 blend）
 * @returns {{mesh:object, n:number, setup:(renderer:object)=>void, advance:(renderer:object,timeMs:number)=>void, dispose:()=>void}}
 */
export function createGpuEmitterPreview(rawShape, rawBehaviors, opts, blending = THREE.NormalBlending) {
  const built = buildEmitterComputeTSL(rawShape, rawBehaviors, opts);
  const particles = storage(/** @type {THREE.BufferAttribute} */ (built.attr), 'float', built.n * PARTICLE_FIELD_COUNT);
  const material = makeGpuPreviewMaterial(particles, blending);
  const geo = makeParticleQuadGeometry();
  const mesh = new THREE.InstancedMesh(geo, material, built.n);
  mesh.frustumCulled = false;
  // 推进状态：与 VM runner 的 advanceTo 同一套语义（tick 50ms 网格 + 末帧精确步长 + 倒退全量重建）
  const st = { lastT: -50, lastTick: 0, lastProcessT: -50 };
  return {
    mesh,
    n: built.n,
    /** 粒子存储缓冲（P3 拾取回读用：backend.getArrayBufferAsync(attr)） */
    attr: built.attr,
    /** 首次创建时调用一次（跑 spawn/setup compute） */
    setup(renderer) {
      renderer.compute(built.setup);
    },
    /** 推进到 timeMs（局部时间，毫秒；与 VM 同样的步进语义，倒退时复位帧状态并重放） */
    advance(renderer, timeMs) {
      const T = Math.max(0, Number(timeMs) || 0);
      if (T < st.lastT) {
        st.lastT = -50;
        st.lastTick = 0;
        st.lastProcessT = -50;
        if (built.reset) renderer.compute(built.reset);
      }
      while (st.lastTick + 50 <= T) {
        st.lastTick += 50;
        built.time.value = st.lastTick;
        built.dt.value = 50;
        if (built.frame) renderer.compute(built.frame);
        renderer.compute(built.process);
      }
      if (T !== st.lastProcessT) {
        built.time.value = T;
        built.dt.value = T - st.lastProcessT;
        if (built.frame) renderer.compute(built.frame);
        renderer.compute(built.process);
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