// 粒子渲染共用的单位四边形（4 顶点 2 三角形，uv 0..1）。
// 渲染时在顶点着色器里按相机右/上轴展开成朝向相机的 billboard，
// 绕开 GL_POINTS 的硬件最大点尺寸限制（手机 GPU 常见 64~256px）。
// 从 scene.js 移出独立成文件：GPU 预览等模块要复用，而 scene.js 顶层会建渲染器/摸 DOM，Node 测试加载不了。
import * as THREE from 'three/webgpu';

export function makeParticleQuadGeometry() {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
    -0.5, -0.5, 0,   0.5, -0.5, 0,   0.5, 0.5, 0,   -0.5, 0.5, 0,
  ]), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([
    0, 0,   1, 0,   1, 1,   0, 1,
  ]), 2));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  return geo;
}