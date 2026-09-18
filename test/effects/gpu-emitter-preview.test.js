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

  it('推进语义与 VM advanceTo 一致（首帧 dt=50；精确时刻单帧；倒退整体重建+剪枝）', () => {
    const p = createGpuEmitterPreview(
      { placement: 'ring', count: 16, radius: 2, seed: 5 },
      [{ type: 'gravity', params: { g: 9.8 } }],
      {},
    );
    const calls = [];
    const nameOf = (fn) => (p.nodes.setup === fn ? 'setup'
      : p.nodes.process === fn ? 'process'
        : p.nodes.frame === fn ? 'frame'
          : p.nodes.reset === fn ? 'reset' : 'prune');
    const fake = { compute: (fn) => calls.push(nameOf(fn)) };
    // setup = spawn + t=0 首帧 process(dt=50) + 剪枝
    p.setup(fake);
    expect(calls).toEqual(['setup', 'process', 'prune']);
    expect(p.timeValue()).toBe(0);
    expect(p.dtValue()).toBe(50);
    // 推进 150：只在精确时刻跑一帧，dt=150
    calls.length = 0;
    p.advance(fake, 150);
    expect(calls).toEqual(['process', 'prune']);
    expect(p.timeValue()).toBe(150);
    expect(p.dtValue()).toBe(150);
    // 倒退 40：整体重建（spawn+首帧）后推进一帧 dt=40
    calls.length = 0;
    p.advance(fake, 40);
    expect(calls).toEqual(['setup', 'process', 'prune', 'process', 'prune']);
    expect(p.timeValue()).toBe(40);
    expect(p.dtValue()).toBe(40);
    // 原地（同帧）不重跑
    calls.length = 0;
    p.advance(fake, 40);
    expect(calls).toEqual([]);
    p.dispose();
  });

  it('带帧前导的层：每帧先 frame 再 process；倒退时先复位帧状态', () => {
    const p = createGpuEmitterPreview(
      { placement: 'disc', count: 8, radius: 2, seed: 4 },
      [],
      { offset: [1, 0, 0], tracks: { 'offset.x': { kf: [[0, 0], [1000, 2]] } } },
    );
    const calls = [];
    const nameOf = (fn) => (p.nodes.setup === fn ? 'setup'
      : p.nodes.process === fn ? 'process'
        : p.nodes.frame === fn ? 'frame'
          : p.nodes.reset === fn ? 'reset' : 'prune');
    const fake = { compute: (fn) => calls.push(nameOf(fn)) };
    p.setup(fake);
    expect(calls).toEqual(['setup', 'reset', 'frame', 'process', 'prune']);
    calls.length = 0;
    p.advance(fake, 120);
    expect(calls).toEqual(['frame', 'process', 'prune']);
    calls.length = 0;
    p.advance(fake, 30);
    expect(calls).toEqual(['setup', 'reset', 'frame', 'process', 'prune', 'frame', 'process', 'prune']);
    p.dispose();
  });
});