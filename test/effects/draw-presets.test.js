import { describe, it, expect } from 'vitest';
import { buildFromTemplate } from '../../src/effects/effect-templates.js';
import { insertEffectFromTemplate } from '../../src/effects/effect-actions.js';
import { previewEffect } from '../../src/effects/effect-preview.js';
import { packProject, unpackProject } from '../../src/project/project-file.js';
import { parseProjectDoc, serializeProjectDoc } from '../../src/project/project-format.js';
import { generateKeyPair } from '../../src/export/crypto.js';
import { exportProjectAsPdrawc } from '../../src/effects/effect-export.js';
import { decodePdrawc } from '../../src/export/pdrawc.js';

function frame(id, params, timeMs = 0) {
  const result = previewEffect(buildFromTemplate(id, params), { timeMs });
  expect(result.errors).toEqual([]);
  return result;
}

describe('快捷绘图', () => {
  it('线段含两端点，光束以一个定向四边形覆盖相同范围', () => {
    const shape = { spanX: 3, spanY: 4, spanZ: 12 };
    const line = frame('line', { ...shape, count: 2 });
    expect([...line.positions]).toEqual([-1.5, -2, -6, 1.5, 2, 6]);
    const tapered = frame('line', { ...shape, count: 2, taper: 1 });
    expect(tapered.sizes[0] / tapered.sizes[3]).toBeCloseTo(0.25);
    const beam = frame('beam', { ...shape, thickness: 0.125 });
    expect(beam.count).toBe(1);
    expect([...beam.sizes]).toEqual([13, 0.125, 0]);
    const [x, y, z, w] = beam.quats;
    const axis = [1 - 2 * (y*y + z*z), 2*(x*y + w*z), 2*(x*z - w*y)];
    [3, 4, 12].forEach((v, i) => expect(axis[i] * 13).toBeCloseTo(v, 5));
    const normal = [2 * (x*z + w*y), 2 * (y*z - w*x), 1 - 2 * (x*x + y*y)];
    [-12, 0, 3].forEach((v, i) => expect(normal[i] * Math.hypot(12, 3)).toBeCloseTo(v, 5));
  });
  it('平面、密度、空心开关与力作用时长改变实际点位', () => {
    expect(frame('triangle', { segments: 4, radius: 2 }).count).toBe(12);
    const star = frame('hexagram', { segments: 1, tiltDeg: 90 });
    expect(star.count).toBe(6);
    expect(star.positions[4]).toBeCloseTo(1.5 * Math.sqrt(3) / 2);
    expect(frame('rect', { density: 3, hollow: 0 }).count).toBe(16);
    expect(frame('cuboid', { density: 3, hollow: 1 }).count).toBe(56);
    expect(frame('field', { vx: 1, ax: 2, forceTicks: 2 }, 150).positions[0]).toBeCloseTo(13);
  });
  it('三维棱线按边与点的累计刻数实际出生，角点只占一个序号', () => {
    const params = { width: 2, height: 4, depth: 6, density: 3, edgeGapTicks: 1, staggerTicks: 1 };
    const expected = [[-1, -2, -3], [0, -2, -3], [1, -2, -3], [1, -2, 0]];
    for (const [ms, count] of [[0, 1], [49, 1], [50, 2], [100, 3], [150, 3], [200, 4]]) {
      const result = frame('cuboidEdges', params, ms);
      expect(result.count).toBe(count);
      expect([...result.positions]).toEqual(expected.slice(0, count).flat());
    }
    const points = frame('cuboidEdges', params, 1500);
    const keys = new Set();
    for (let i = 0; i < points.count; i++) keys.add(points.positions.slice(i * 3, i * 3 + 3).join(','));
    expect(keys.size).toBe(20);
    expect(points.count).toBe(20);
    expect(frame('cuboidEdges', { density: 2, edgeGapTicks: 1 }, 50).count).toBe(3);
    expect(frame('cuboidEdges', { density: 2 }).count).toBe(8);
  });
  it('重开工程并签名导出后保留尺寸、控制变量和源码', async () => {
    const textures = {};
    const fx = buildFromTemplate('beam', { spanX: 0, spanY: 0, spanZ: 4, thickness: 0.25 }, textures);
    fx.start = 1200;
    fx.layers[0].tracks = { 'vars.spanZ': { kf: [[0, 4], [500, 2, -1], [1000, 1, [0, -1, 1, 2]]] } };
    const reopened = parseProjectDoc(unpackProject(packProject(serializeProjectDoc({ effects: [fx] }))).doc).project;
    expect(previewEffect(reopened.effects[0], { timeMs: 1500 }).sizes[0]).toBe(4);
    expect(previewEffect(reopened.effects[0], { timeMs: 1700 }).sizes[0]).toBe(2);
    const key = await generateKeyPair();
    const decoded = await decodePdrawc(await exportProjectAsPdrawc(reopened, { key, textures }));
    expect(decoded.functions[0].source).toBe(fx.layers[0].source);
    const span = decoded.functions[0].vars.find(v => v.name === 'spanZ');
    expect(span.kf).toEqual([[1200, 4, 0], [1700, 2, -1], [2200, 1, [0, -1, 1, 2]]]);
  });

  it('工程内插入光束复用同像素的贴图，保留重名的用户贴图', () => {
    const original = { width: 1, height: 1, data: new Uint8Array([4, 3, 2, 1]) };
    const textures = { 'pdraw-line': original };
    const effects = [];
    for (let i = 0; i < 2; i++) {
      const result = insertEffectFromTemplate(effects, 'beam', { textures });
      expect(result.effect.layers[0].uv.texture).toBe('pdraw-line-2');
    }
    expect(Object.keys(textures)).toEqual(['pdraw-line', 'pdraw-line-2']);
    expect(textures['pdraw-line']).toBe(original);
    const { width, height, data } = textures['pdraw-line-2'];
    expect([width, height]).toEqual([16, 16]);
    const alpha = (x, y) => data[(y * width + x) * 4 + 3];
    expect([alpha(0, 7), alpha(1, 7), alpha(7, 7), alpha(7, 15)]).toEqual([0, 65, 252, 0]);
  });
});
