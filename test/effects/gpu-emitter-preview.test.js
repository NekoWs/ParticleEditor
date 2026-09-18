// GPU 发射器预览实例：结构测试（Node 里建网格/材质图，不调 renderer.compute）。
import { describe, it, expect } from 'vitest';
import * as THREE from 'three/webgpu';
import { createGpuEmitterPreview, setGpuPreviewCamFade } from '../../src/effects/gpu-emitter-preview.js';

describe('GPU 发射器预览：结构与材质', () => {
  it('环 + 重力：网格/材质/缓冲建得出来（不碰 renderer.compute）', () => {
    const p = createGpuEmitterPreview(
      { placement: 'ring', count: 64, radius: 2, seed: 7 },
      [{ type: 'gravity', params: { g: 9.8 } }],
      {},
    );
    expect(p.n).toBe(64);
    expect(p.mesh.count).toBe(64);
    expect(p.mesh.material.isNodeMaterial).toBe(true);
    expect(p.mesh.frustumCulled).toBe(false);
    expect(p.mesh.material.transparent).toBe(true);
    expect(p.mesh.material.depthWrite).toBe(false);
    p.dispose();
  });

  it('加法混合层用 AdditiveBlending；近景淡出范围可设', () => {
    const p = createGpuEmitterPreview(
      { placement: 'sphere', count: 32, radius: 2, seed: 6 },
      [],
      {},
      THREE.AdditiveBlending,
    );
    expect(p.mesh.material.blending).toBe(THREE.AdditiveBlending);
    setGpuPreviewCamFade([1, 3]);
    p.dispose();
  });

  it('跨帧状态（环 + 数量轨道）：帧前导 + process 都建得出来', () => {
    const p = createGpuEmitterPreview(
      { placement: 'ring', count: 20, radius: 2, seed: 6 },
      [],
      { tracks: { 'emit.count': { kf: [[0, 5], [1000, 20]] } } },
    );
    expect(p.n).toBe(20);
    expect(p.mesh.count).toBe(20);
    p.dispose();
  });
});