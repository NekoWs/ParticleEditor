import { describe, expect, it } from 'vitest';
import { sampleSurface, readObjSurface, sampleProjectMesh, sampleTexture } from '../../src/effects/point-sampling.js';

it('工程量化网格支持顶点、等概率表面和按长度采样的棱', () => {
  const data = { min: [1, 2, 3], count: 3, scale: 0.5, q: [0,0,0, 4,0,0, 0,4,0], idx: [0, 1, 2] };
  const mesh = { id: 'm1', data };
  expect(sampleProjectMesh(mesh, 'vertex', 3)).toEqual([[1,2,3], [3,2,3], [1,4,3]]);
  const faces = readObjSurface('v 1 2 3\nv 3 2 3\nv 1 4 3\nf 1 2 3');
  expect(sampleProjectMesh(mesh, 'surface', 30, -8)).toEqual(sampleSurface(faces, 30, -8));
  const points = sampleProjectMesh(mesh, 'edge', 32);
  expect(points.every(([x, y, z]) => z === 3 && (x === 1 || y === 2 || Math.abs(x + y - 5) < 1e-12))).toBe(true);
  expect(() => sampleProjectMesh({ data: { ...data, idx: [0, 1, 9] } }, 'edge', 2)).toThrow();
});

describe('OBJ 表面点集', () => {
  const model = 'v 0 0 0\nv 4 0 0\nv 0 4 0\nv 0 0 2\nv 1 0 2\nv 0 1 2\nvt 0.5 0.5\nvn 0 0 1\nf 1/1/1 2/1/1 3/1/1\nf -3 -2 -1';
  it('面面积加权、同种子复现，保留局部坐标与负索引', () => {
    const faces = readObjSurface(model);
    const points = sampleSurface(faces, 4096, 42);
    expect(points).toEqual(sampleSurface(faces, 4096, 42));
    const small = points.filter(p => p[2] === 2);
    expect(small.length).toBeGreaterThan(180);
    expect(small.length).toBeLessThan(320);
    for (const p of points) expect(p[0] + p[1]).toBeLessThanOrEqual(p[2] === 2 ? 1 : 4);
  });
  it('标出无效行号，拒绝非法引用、非三角面、退化模型及超限样本', () => {
    expect(() => readObjSurface(model + '\nf 1 2 3 4')).toThrow(/11/);
    expect(() => readObjSurface(model + '\nf 1 2 0')).toThrow(/11/);
    expect(() => readObjSurface('v 1 0 0\nf 1 1 1')).toThrow();
    expect(() => sampleSurface(readObjSurface(model), 8193)).toThrow();
    expect(() => sampleSurface(readObjSurface(model), 1, 0.5)).toThrow();
  });
});

describe('工程贴图点集', () => {
  const image = { width: 3, height: 2, data: Uint8Array.from([255, 128, 0, 0, 0, 255].flatMap(a => [0, 0, 0, a])) };
  it('中心、Y 轴朝向、平面映射和行序与像素位置一致', () => {
    expect(sampleTexture(image, { spacing: 2, plane: 'XY' })).toEqual([[-2, 1, 0], [0, 1, 0], [2, -1, 0]]);
    expect(sampleTexture(image, { spacing: 2, plane: 'YZ', alpha: 128 / 255 })).toEqual([[0, -2, 1], [0, 2, -1]]);
    expect(sampleTexture(image, { spacing: 2, plane: 'XZ', stride: 2 })).toEqual([[-2, 0, 1]]);
  });
  it('空结果、非法选项和超限结果都会提示', () => {
    expect(() => sampleTexture(image, { alpha: 1 })).toThrow();
    expect(() => sampleTexture(image, { stride: 0 })).toThrow();
    expect(() => sampleTexture({ width: 100, height: 100, data: new Uint8Array(40000).fill(255) })).toThrow(/8192/);
  });
});
