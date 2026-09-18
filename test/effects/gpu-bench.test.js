// 20w 基准效果构造的结构测试（帧耗时部分只能在真机浏览器里跑）。
import { describe, it, expect } from 'vitest';
import { makeBenchEffect } from '../../src/effects/gpu-bench.js';

describe('20w 基准效果构造', () => {
  it('默认两层各 10w 的环 + 重力/自转，混合模式普通/加法各一', () => {
    const fx = makeBenchEffect();
    expect(fx.layers.length).toBe(2);
    expect(fx.layers[0].placement.type).toBe('ring');
    expect(fx.layers[0].placement.params.count).toBe(100000);
    expect(fx.layers[1].placement.params.count).toBe(100000);
    expect(fx.layers[0].blend).toBe('normal');
    expect(fx.layers[1].blend).toBe('additive');
    expect(fx.layers[0].behaviors.map(b => b.type)).toEqual(['gravity', 'spin']);
  });

  it('层数/单层数量/时长可调', () => {
    const fx = makeBenchEffect({ layers: 4, count: 50000, durationMs: 5000 });
    expect(fx.layers.length).toBe(4);
    expect(fx.layers[0].placement.params.count).toBe(50000);
    expect(fx.duration).toBe(5000);
  });
});