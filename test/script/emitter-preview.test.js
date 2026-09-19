/* emitter-preview.js：预览时刻取整、欧拉角四元数、粒子→缓冲区换算。 */
import { describe, it, expect } from 'vitest';

import {
  PREVIEW_TIME_STEP_MS, quantizePreviewTime, eulerQuat, particleColorInto, emitterParticlesChunk,
} from '../../src/script/emitter-preview.js';
import { PARTICLE_SIZE_FACTOR } from '../../src/state/constants.js';

describe('quantizePreviewTime', () => {
  it('floor 到 50ms 档', () => {
    expect(PREVIEW_TIME_STEP_MS).toBe(50);
    expect(quantizePreviewTime(0)).toBe(0);
    expect(quantizePreviewTime(1)).toBe(0);
    expect(quantizePreviewTime(49)).toBe(0);
    expect(quantizePreviewTime(50)).toBe(50);
    expect(quantizePreviewTime(74)).toBe(50);
    expect(quantizePreviewTime(100)).toBe(100);
    expect(quantizePreviewTime(124)).toBe(100);
    expect(quantizePreviewTime(125)).toBe(100);
    expect(quantizePreviewTime(1900)).toBe(1900);
  });

  it('负数与非法输入按 0 处理', () => {
    expect(quantizePreviewTime(-1)).toBe(0);
    expect(quantizePreviewTime(-50)).toBe(0);
    expect(quantizePreviewTime(NaN)).toBe(0);
    expect(quantizePreviewTime(null)).toBe(0);
    expect(quantizePreviewTime(undefined)).toBe(0);
    expect(quantizePreviewTime('abc')).toBe(0);
    expect(quantizePreviewTime('80')).toBe(50); // 数字字符串先转数
  });
});

describe('eulerQuat', () => {
  it('零角是单位四元数', () => {
    expect(eulerQuat(0, 0, 0)).toEqual([0, 0, 0, 1]);
  });

  it('单轴 90°：半角 √2/2', () => {
    const h = Math.SQRT1_2;
    const qx = eulerQuat(90, 0, 0);
    expect(qx[0]).toBeCloseTo(h, 12);
    expect(qx[1]).toBeCloseTo(0, 12);
    expect(qx[2]).toBeCloseTo(0, 12);
    expect(qx[3]).toBeCloseTo(h, 12);
    const qy = eulerQuat(0, 90, 0);
    expect(qy[1]).toBeCloseTo(h, 12);
    expect(qy[3]).toBeCloseTo(h, 12);
    const qz = eulerQuat(0, 0, 90);
    expect(qz[2]).toBeCloseTo(h, 12);
    expect(qz[3]).toBeCloseTo(h, 12);
  });

  it('两轴组合与已知四元数对照（90°,0,90° = 绕 (1,1,1) 的 120° 旋转）', () => {
    const q = eulerQuat(90, 0, 90);
    expect(q[0]).toBeCloseTo(0.5, 12);
    expect(q[1]).toBeCloseTo(0.5, 12);
    expect(q[2]).toBeCloseTo(0.5, 12);
    expect(q[3]).toBeCloseTo(0.5, 12);
  });

  it('任意角：单位长度，旋转基向量与 Rz·Ry·Rx 矩阵连乘一致', () => {
    // 参考旋转矩阵（内旋 XYZ：先绕 X，再 Y，再 Z）
    const rot = (axis, deg) => {
      const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
      if (axis === 'x') return [[1, 0, 0], [0, c, -s], [0, s, c]];
      if (axis === 'y') return [[c, 0, s], [0, 1, 0], [-s, 0, c]];
      return [[c, -s, 0], [s, c, 0], [0, 0, 1]];
    };
    const mul = (A, B) => A.map((row) => [0, 1, 2].map((j) =>
      row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
    const apply = (M, v) => [0, 1, 2].map((i) =>
      M[i][0] * v[0] + M[i][1] * v[1] + M[i][2] * v[2]);
    const cross = (a, b) => [
      a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
    ];
    const qRotate = (q, v) => {
      const qv = [q[0], q[1], q[2]], w = q[3];
      const t1 = cross(qv, v), t2 = cross(qv, t1);
      return [0, 1, 2].map((i) => v[i] + 2 * w * t1[i] + 2 * t2[i]);
    };
    for (const [x, y, z] of [[30, -45, 60], [15, 25, 35], [90, 0, 90], [-70, 110, 20]]) {
      const M = mul(rot('z', z), mul(rot('y', y), rot('x', x)));
      const q = eulerQuat(x, y, z);
      expect(Math.hypot(q[0], q[1], q[2], q[3])).toBeCloseTo(1, 12);
      for (const v of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
        const viaQ = qRotate(q, v), viaM = apply(M, v);
        for (let i = 0; i < 3; i++) {
          expect(viaQ[i], `${x},${y},${z} 基向量 ${v}`).toBeCloseTo(viaM[i], 9);
        }
      }
    }
  });
});

describe('particleColorInto', () => {
  it('写进指定偏移，缺 alpha 补 1', () => {
    const colors = new Float32Array(8);
    particleColorInto(colors, 0, { color: [0.1, 0.2, 0.3] });
    for (let i = 0; i < 3; i++) expect(colors[i]).toBeCloseTo([0.1, 0.2, 0.3][i], 6);
    expect(colors[3]).toBe(1);
    particleColorInto(colors, 1, { color: [0.5, 0.5, 0.5, 0.25] });
    for (let i = 0; i < 4; i++) expect(colors[4 + i]).toBeCloseTo([0.5, 0.5, 0.5, 0.25][i], 6);
  });

  it('没给颜色用白色', () => {
    const colors = new Float32Array(4);
    particleColorInto(colors, 0, {});
    expect(Array.from(colors)).toEqual([1, 1, 1, 1]);
  });
});

describe('emitterParticlesChunk', () => {
  const p = (extra) => ({ pos: [1, 2, 3], ...extra });

  it('粒子字段换算进对应缓冲', () => {
    const chunk = emitterParticlesChunk([
      p({ color: [0.1, 0.2, 0.3, 0.4], scale: 2, billboard: false, rotation: [0, 90, 0] }),
    ]);
    expect(chunk.count).toBe(1);
    expect(chunk.positions).toBeInstanceOf(Float32Array);
    expect(chunk.positions.length).toBe(3);
    expect(chunk.positions[0]).toBe(1);
    expect(chunk.positions[1]).toBe(2);
    expect(chunk.positions[2]).toBe(3);
    for (let i = 0; i < 4; i++) expect(chunk.colors[i]).toBeCloseTo([0.1, 0.2, 0.3, 0.4][i], 6);
    const s = 2 * PARTICLE_SIZE_FACTOR;
    expect(chunk.sizes[0]).toBeCloseTo(s, 6);   // Float32Array：容差按 float32 精度
    expect(chunk.sizes[1]).toBeCloseTo(s, 6);
    expect(chunk.sizes[2]).toBe(0);                       // billboard=false → 标志位 0
    const h = Math.SQRT1_2;
    expect(chunk.quats[0]).toBeCloseTo(0, 6);
    expect(chunk.quats[1]).toBeCloseTo(h, 6);
    expect(chunk.quats[2]).toBeCloseTo(0, 6);
    expect(chunk.quats[3]).toBeCloseTo(h, 6);
  });

  it('scale 缺省 1、billboard 缺省开、rotation 缺省零角', () => {
    const chunk = emitterParticlesChunk([p({})]);
    expect(chunk.sizes[0]).toBeCloseTo(PARTICLE_SIZE_FACTOR, 6);
    expect(chunk.sizes[1]).toBeCloseTo(PARTICLE_SIZE_FACTOR, 6);
    expect(chunk.sizes[2]).toBe(1);
    expect(Array.from(chunk.quats)).toEqual([0, 0, 0, 1]);
  });

  it('rotation 可以只给 z 分量（180° 自转）', () => {
    const chunk = emitterParticlesChunk([p({ rotation: [0, 0, 180] })]);
    expect(chunk.quats[2]).toBeCloseTo(1, 6);
    expect(chunk.quats[3]).toBeCloseTo(0, 6);
  });

  it('多粒子按序号排布', () => {
    const chunk = emitterParticlesChunk([
      { pos: [1, 0, 0], color: [1, 0, 0, 1] },
      { pos: [2, 0, 0], color: [0, 1, 0, 1] },
    ]);
    expect(chunk.count).toBe(2);
    expect(chunk.positions[0]).toBe(1);
    expect(chunk.positions[3]).toBe(2);
    expect(chunk.colors[0]).toBe(1);
    expect(chunk.colors[4]).toBe(0);
    expect(chunk.colors[5]).toBe(1);
    expect(chunk.sizes[3]).toBeCloseTo(PARTICLE_SIZE_FACTOR, 6);
  });
});