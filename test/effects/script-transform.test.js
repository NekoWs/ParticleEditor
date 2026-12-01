import { describe, expect, it } from 'vitest';
import { buildFromTemplate } from '../../src/effects/effect-templates.js';
import { previewEffect, previewEffectGroupedCached } from '../../src/effects/effect-preview.js';
import { exportEffectAsPdrawc } from '../../src/effects/effect-export.js';
import { defaultEmitterLayer, normalizeEffect } from '../../src/effects/effect-model.js';
import { generateKeyPair } from '../../src/export/crypto.js';
import { decodePdrawc } from '../../src/export/pdrawc.js';

function movingLayer() {
  const fx = buildFromTemplate('dot');
  fx.start = 1200;
  fx.duration = 300;
  fx.center = [10, 20, 30];
  fx.tracks = { 'center.x': { kf: [[0, 14], [100, 18]] } };
  const layer = fx.layers[0];
  layer.rot = [0, 0, 45];
  layer.tracks = { 'rot.z': { kf: [[0, 0], [100, 90, -1]] } };
  layer.source = `func setup() {
    this.viewScale = 2
    this.viewOffset = [1, 0, 0]
    let p = this.spawn({position: [1, 0, 0]})
    p.billboard = false
  }`;
  return normalizeEffect(fx);
}

describe('脚本层整体变换', () => {
  it('视图缩放和偏移先于绕中心自转，中心轨道在块内插值', async () => {
    const fx = movingLayer();
    const scaled = previewEffect(fx, { timeMs: 1250 });
    expect(scaled.errors).toEqual([]);
    expect(Array.from(scaled.positions)).toEqual([19, 20, 30]);
    expect(scaled.sizes[0]).toBeCloseTo(0.4);
    expect(scaled.sizes[1]).toBeCloseTo(0.4);
    expect(scaled.sizes[2]).toBe(0);
    const rotated = previewEffect(fx, { timeMs: 1300 });
    expect([...rotated.positions]).toEqual([18, 23, 30]);
    expect([...rotated.quats]).toEqual([0, 0, 0, 1]);
    fx.layers.push(defaultEmitterLayer());
    const decoded = await decodePdrawc(await exportEffectAsPdrawc(fx, { key: await generateKeyPair() }));
    expect(decoded.functions[0].spinLocal).toBe(true);
    expect(decoded.tracks).toEqual([
      { pr: 'pos.x', mode: 'op', ids: [{ kind: 2, index: 0 }], kf: [[1200, 4, 0], [1300, 8, 0]] },
      { pr: 'spin.z', mode: 'set', ids: [{ kind: 2, index: 0 }], kf: [[1200, 0, 0], [1300, 90, -1]] },
    ]);
  });

  it('旋转空间和没有关键帧的角度在工程与容器均可还原', async () => {
    const fx = movingLayer();
    const layer = fx.layers[0];
    layer.tracks = {};
    layer.rot = [90, 90, 0];
    expect([...previewEffect(fx, { timeMs: 1200 }).positions]).toEqual([14, 23, 30]);
    layer.spinSpace = 'world';
    const reopened = normalizeEffect(fx);
    expect([...previewEffect(reopened, { timeMs: 1200 }).positions]).toEqual([14, 20, 27]);
    const decoded = await decodePdrawc(await exportEffectAsPdrawc(reopened, { key: await generateKeyPair() }));
    expect(decoded.functions[0].spinLocal).toBe(false);
    for (const track of decoded.tracks.filter(tr => tr.pr.startsWith('spin.'))) {
      expect(track.kf).toEqual([[1200, 90, 0]]);
    }
  });

  it('速度对齐和拖尾可追踪来自中心轨道的移动', () => {
    const fx = movingLayer();
    fx.layers[0].renderOptions = { alignVelocity: true, trailTicks: 4, stretch: 1, trailSides: 0 };
    previewEffectGroupedCached(fx, 1200);
    const frame = previewEffectGroupedCached(fx, 1250).normal;
    expect(frame.ribbonChunks).toHaveLength(1);
    const xs = frame.ribbonChunks[0].positions.filter((_, i) => i % 3 === 0);
    expect(new Set(xs)).toEqual(new Set([17, 19]));
  });

  it('旧工程的带符号种子可保存和预览，导出时检查编码边界', async () => {
    const key = await generateKeyPair();
    const fx = movingLayer();
    for (const seed of [-4, 2147483648]) {
      fx.layers[0].seed = seed;
      const reopened = normalizeEffect(fx);
      expect(reopened.layers[0].seed).toBe(seed);
      expect(previewEffect(reopened, { timeMs: 1250 }).errors).toEqual([]);
      await expect(exportEffectAsPdrawc(reopened, { key })).rejects.toThrow(String(seed));
    }
    fx.layers[0].seed = 2147483647;
    const decoded = await decodePdrawc(await exportEffectAsPdrawc(fx, { key }));
    expect(decoded.functions[0].seed).toBe(2147483647);
  });
});
