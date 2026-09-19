// 手写脚本层 GPU 预览：结构与回退判定测试（Node 里建图，不调 renderer.compute）。
import { describe, it, expect } from 'vitest';
import * as THREE from 'three/webgpu';
import { createGpuScriptPreview } from '../../src/effects/gpu-script-preview.js';
import { PARTICLE_FIELD_COUNT, PARTICLE_FIELDS } from '../../src/script/emit-wgsl.js';

const SPAWN_PROCESS = `
func setup() {
  let i = 0
  while (i < 4) {
    this.spawn({ position: [i, 0, 0], color: [1, 0.5, 0.2, 1], scale: 2, life: 1000 })
    i = i + 1
  }
}
func process() {
  let g = 0.49
  for (const p of this.particles) {
    p.velocity = p.velocity + vec3(0, g, 0)
    p.position = p.position + p.velocity
    p.scale = sin(p.position.x) * 0.5 + 1
  }
}
`;

describe('手写脚本层 GPU 预览', () => {
  it('全 GPU 脚本 → gpu 模式，初始 spawn 粒子数与网格容量正确', () => {
    const p = createGpuScriptPreview(SPAWN_PROCESS, { cap: 16, blending: THREE.AdditiveBlending });
    expect(p.mode).toBe('gpu');
    expect(p.cap).toBe(16);
    expect(p.n).toBe(4);
    expect(p.mesh.count).toBe(16);
    expect(p.mesh.material.blending).toBe(THREE.AdditiveBlending);
    p.dispose();
  });

  it('GPU 模式的网格/材质就位，setup/advance 接口齐全', () => {
    const p = createGpuScriptPreview(SPAWN_PROCESS, { cap: 8 });
    expect(p.mode).toBe('gpu');
    expect(typeof p.setup).toBe('function');
    expect(typeof p.advance).toBe('function');
    expect(typeof p.dispose).toBe('function');
    expect(p.mesh.material.isNodeMaterial).toBe(true);
    p.dispose();
  });

  it('noise 等未实现内建 → cpu 模式并点名', () => {
    const p = createGpuScriptPreview(`
func setup() {
  this.spawn({ position: [0, 0, 0], color: [1, 1, 1, 1], life: 100 })
}
func process() {
  for (const p of this.particles) {
    p.scale = noise(p.position.x, p.position.y, 0)
  }
}
`, { cap: 8 });
    expect(p.mode).toBe('cpu');
    expect(String(p.reason)).toContain('noise');
  });

  it('含 tick → cpu 模式', () => {
    const p = createGpuScriptPreview(`
let g = 0
func tick() { g = g + 1 }
func setup() { this.spawn({ position: [0, 0, 0], color: [1, 1, 1, 1], life: 100 }) }
func process() {
  for (const p of this.particles) { p.scale = 1 }
}
`, { cap: 8 });
    expect(p.mode).toBe('cpu');
    expect(String(p.reason)).toContain('tick');
  });

  it('process 里 spawn → cpu 模式（动态粒子数，回退 VM）', () => {
    const p = createGpuScriptPreview(`
func process() {
  this.spawn({ position: [0, 0, 0], color: [1, 1, 1, 1], life: 100 })
}
`, { cap: 8 });
    expect(p.mode).toBe('cpu');
  });

  it('字段布局校验（27 f32/粒子，与发射器同布局）', () => {
    expect(PARTICLE_FIELD_COUNT).toBe(27);
    expect(PARTICLE_FIELDS.life).toBe(17);
    expect(PARTICLE_FIELDS.scale).toBe(13);
  });

  it('自定义字段脚本 → gpu 模式，步长 28，初始上传映射 VM 自定义字段', () => {
    const p = createGpuScriptPreview(`
func setup() {
  let i = 0
  while (i < 4) {
    let q = this.spawn({ position: [i, 0, 0], color: [1, 1, 1, 1], life: 100 })
    q.f = i * 10
    i = i + 1
  }
}
func process() {
  for (const p of this.particles) {
    p.position.y = p.f
  }
}
`, { cap: 8 });
    expect(p.mode).toBe('gpu');
    expect(p.stride).toBe(28);
    const arr = /** @type {Float32Array} */ (p.attr.array);
    expect(arr[27]).toBe(0);        // 0 号粒子自定义字段槽 = VM w.cf.f
    expect(arr[1 * 28 + 27]).toBe(10);
    p.dispose();
  });

  it('对象级免同步段（字符串）→ gpu 模式，advance 时 VM 代跑不抛', () => {
    const p = createGpuScriptPreview(`
func setup() { this.spawn({ position: [0, 0, 0], color: [1, 1, 1, 1], life: 100 }) }
func process() {
  let s = "hi"
  for (const p of this.particles) { p.scale = 1 }
}
`, { cap: 8 });
    expect(p.mode).toBe('gpu');
    const fakeRenderer = { compute: () => {} };
    p.setup(fakeRenderer);
    p.advance(fakeRenderer, 100);   // 免同步段 VM 代跑 + GPU compute（fake）不抛
    p.advance(fakeRenderer, 0);     // 倒退复位路径
    p.dispose();
  });
});