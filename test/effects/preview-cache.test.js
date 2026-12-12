import { it, expect } from 'vitest';
import { previewEffectGroupedCached as sample, uvSceneCountAt } from '../../src/effects/effect-preview.js';

function effect(id = 'fx') {
  const layer = x => ({ kind: 'script', name: String(x), source: 'func setup() { this.spawn({ pos: [' + x + ', 0, 0] }) }' });
  return { id, start: 100, duration: 1500, center: [2, 0, 0], layers: [layer(1), layer(2)] };
}

it('超过 24 个效果后静态缓冲仍可跨帧复用，进出时间区间和改动参数正确失效', () => {
  const effects = Array.from({ length: 35 }, (_, i) => effect(String(i)));
  const first = effects.map(fx => sample(fx, 100));
  for (const [i, fx] of effects.entries()) {
    expect(sample(fx, 100)).toBe(first[i]);
    expect(sample(fx, 200.5).normal).toBe(first[i].normal);
    expect(sample(fx, 200.5).time).toBe(200.5);
    expect(sample(fx, 1600).count).toBe(0);
    expect(sample(fx, 0).gated).toBe(true);
    expect(sample(fx, 200).count).toBe(2);
    fx.center[0] = 7;
    expect([...sample(fx, 200).normal.positions]).toEqual([8, 0, 0, 9, 0, 0]);
  }
});

it('同一时间可切换独显层和全场。UV 的 this.count 仍包含其它效果和普通粒子', () => {
  const fx = effect(), other = effect('other');
  expect(sample(fx, 100).count).toBe(2);
  const one = sample(fx, 100, fx.layers[1]);
  expect([...one.normal.positions]).toEqual([4, 0, 0]);
  expect(uvSceneCountAt({ particles: [{}], effects: [fx, other] }, 100)).toBe(5);
  expect(sample(fx, 100).count).toBe(2);
});

it('寿命、脚本过程和中心轨道均不能被静态缓存吞掉', () => {
  const fx = effect();
  fx.layers[0].source = 'func setup() { this.spawn({ life: 100 }) }';
  fx.layers[1].source += ' func process() { for (const p of this.particles) { p.pos = [this.time, 0, 0] } }';
  expect(sample(fx, 100).count).toBe(2);
  expect([...sample(fx, 250).normal.positions]).toEqual([152, 0, 0]);
  expect(sample(fx, 100).count).toBe(2);
  const tracked = effect();
  tracked.tracks = { 'center.x': { kf: [[0, 2], [100, 6]] } };
  expect(sample(tracked, 100).normal.positions[0]).toBe(3);
  expect(sample(tracked, 200).normal.positions[0]).toBe(7);
});
