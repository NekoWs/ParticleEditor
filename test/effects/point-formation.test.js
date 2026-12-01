import { describe, expect, it } from 'vitest';
import { normalizeEffect } from '../../src/effects/effect-model.js';
import { orderPoints, pointFormationEffect, samplePointFormula } from '../../src/effects/point-formation.js';
import { previewEffect } from '../../src/effects/effect-preview.js';
import { collectExportIssues, exportEffectAsPdrawc } from '../../src/effects/effect-export.js';
import { decodePdrawc } from '../../src/export/pdrawc.js';
import { generateKeyPair } from '../../src/export/crypto.js';
import { createPreviewRunner } from '../../src/script/preview-runtime.js';

describe('点集排布与编队形变', () => {
  it('公式按点序求值，支持变换、筛选、稳定排序与可复现打乱', () => {
    const pts = samplePointFormula(4, 'vec3(i, n, u)');
    expect(pts[3]).toEqual([3, 4, 1]);
    expect(samplePointFormula(4, 'vec3(-x, y, z).scale(2)', pts)[3]).toEqual([-6, 8, 2]);
    expect(samplePointFormula(4, 'x >= 2', pts, true)).toEqual(pts.slice(2));
    expect(orderPoints([...pts].reverse(), 'x')).toEqual(pts);
    expect(orderPoints(pts, 'index')).toEqual(pts);
    expect(orderPoints([[0], [-0]], 'x')).toEqual([[-0], [0]]);
    expect(() => samplePointFormula(1, 'vec3(sqrt(-1), 0, 0)')).toThrow();
    expect(samplePointFormula(4, 'false', pts, true)).toEqual([]);
  });

  // 来自 JVM 的 points.shuffled(Random(seed: Long))，覆盖正负种子与有符号 64 位边界。
  it.each([
    [0, [9, 0, 8, 1, 2, 3, 4, 5, 11, 10, 7, 6]],
    [9, [2, 0, 4, 1, 6, 11, 3, 7, 9, 8, 5, 10]],
    [-7, [1, 8, 5, 3, 2, 9, 0, 10, 4, 11, 6, 7]],
    [4294967303, [3, 11, 10, 4, 1, 0, 9, 2, 5, 6, 8, 7]],
    ['-9223372036854775808', [7, 11, 8, 10, 4, 1, 2, 9, 0, 3, 5, 6]],
    ['9223372036854775807', [7, 0, 8, 9, 11, 5, 2, 10, 1, 3, 4, 6]],
  ])('种子 %s 的点序与播放端一致', (seed, expected) => {
    const points = Array.from({ length: 12 }, (_, i) => [i, 0, 0]);
    expect(orderPoints(points, 'shuffle', seed).map(([x]) => x)).toEqual(expected);
  });

  it('越界或已丢失精度的种子会报错', () => {
    for (const seed of ['9223372036854775808', 2 ** 54, '1.5', '']) {
      expect(() => orderPoints([], 'shuffle', seed)).toThrow();
    }
  });

  it('生成的动画携带点集快照，预览与签名导出在开始、中点、结束位置一致', async () => {
    const from = { name: 'A', points: [[-1, 0, 0], [1, 0, 0], [0, -1, 0]] };
    const to = { name: 'B', points: [[0, 1, 0], [0, 2, 0]] };
    const fx = normalizeEffect(pointFormationEffect(from, to, { ticks: 4, easing: 'linear' }));
    fx.start = 500;
    from.points[0][0] = 99;
    to.points.reverse();
    const { functions } = await decodePdrawc(await exportEffectAsPdrawc(fx, { key: await generateKeyPair() }));
    const run = createPreviewRunner(functions[0].source, functions[0]);
    for (const time of [0, 100, 200]) {
      const frame = previewEffect(fx, { timeMs: time + 500 });
      expect(frame.errors).toEqual([]);
      const positions = run.advanceTo(time).particles.flatMap(p => p.pos);
      expect([...frame.positions]).toEqual(positions);
      expect(positions.slice(0, 3)).toEqual([-1 + time / 200, time / 200, 0]);
      expect(positions.slice(-3)).toEqual([0, -1, 0]);
    }
  });

  it('点集缺失或运动选项非法时明确阻止导出', () => {
    const fx = normalizeEffect({ layers: [{ kind: 'emitter', placement: { type: 'pointset' } }] });
    const inspect = () => collectExportIssues({ effects: [fx] });
    expect(inspect().functions).toHaveLength(0);
    fx.layers[0].placement.pointSet = { name: '点', points: [[0, 0, 0]] };
    fx.layers[0].formation = { target: fx.layers[0].placement.pointSet, options: { easing: 'unknown' } };
    expect(inspect().issues.some(i => i.level === 'error' && i.detail.includes('easing'))).toBe(true);
  });

  it('限速延长新建的效果块，终点至少显示一刻', () => {
    const from = { name: 'A', points: [[0, 0, 0]] }, to = { name: 'B', points: [[10, 0, 0]] };
    const fx = normalizeEffect(pointFormationEffect(from, to, { ticks: 4, max_speed: 0.5, easing: 'linear' }));
    expect(fx.duration).toBe(1050);
    const finalFrame = previewEffect(fx, { timeMs: fx.duration - 50 });
    expect([...finalFrame.positions]).toEqual([10, 0, 0]);
  });
});
