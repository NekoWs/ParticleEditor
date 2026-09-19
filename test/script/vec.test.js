/* vec.js：向量/矩阵构造与判定、vec3 变换函数、VEC_METHODS 实例方法。 */
import { describe, it, expect } from 'vitest';

import {
  vec2, vec3, vec4, mat3, mat4, isVec, isMat, vecDim, vecComps, mkVec,
  rotateXVec3, rotateYVec3, rotateZVec3, translateVec3, scaleVec3, VEC_METHODS,
} from '../../src/script/vec.js';

describe('构造与判定', () => {
  it('vec2/vec3/vec4 记录各分量', () => {
    expect(vec2(1, 2)).toEqual({ t: 'vec2', x: 1, y: 2 });
    expect(vec3(1, 2, 3)).toEqual({ t: 'vec3', x: 1, y: 2, z: 3 });
    expect(vec4(1, 2, 3, 4)).toEqual({ t: 'vec4', x: 1, y: 2, z: 3, w: 4 });
  });

  it('mat3/mat4 原样存矩阵数组', () => {
    expect(mat3([[1, 0, 0], [0, 1, 0], [0, 0, 1]]).t).toBe('mat3');
    expect(mat4([[1], [2]]).t).toBe('mat4');
  });

  it('isVec/isMat 只认自己的类型', () => {
    expect(isVec(vec2(0, 0))).toBe(true);
    expect(isVec(vec4(0, 0, 0, 0))).toBe(true);
    expect(isVec(mat3([]))).toBe(false);
    expect(isVec(null)).toBe(false);
    expect(isVec(3)).toBe(false);
    expect(isMat(mat3([]))).toBe(true);
    expect(isMat(mat4([]))).toBe(true);
    expect(isMat(vec3(0, 0, 0))).toBe(false);
  });

  it('vecDim/vecComps 按类型给出维数与分量顺序', () => {
    expect(vecDim(vec2(0, 0))).toBe(2);
    expect(vecDim(vec3(0, 0, 0))).toBe(3);
    expect(vecDim(vec4(0, 0, 0, 0))).toBe(4);
    expect(vecComps(vec2(1, 2))).toEqual([1, 2]);
    expect(vecComps(vec3(1, 2, 3))).toEqual([1, 2, 3]);
    expect(vecComps(vec4(1, 2, 3, 4))).toEqual([1, 2, 3, 4]);
  });

  it('mkVec 按维数装回对应构造', () => {
    expect(mkVec(2, [1, 2]).t).toBe('vec2');
    expect(mkVec(3, [1, 2, 3]).t).toBe('vec3');
    expect(mkVec(4, [1, 2, 3, 4])).toEqual(vec4(1, 2, 3, 4));
  });
});

describe('vec3 变换函数', () => {
  it('rotateXVec3：90° 把 +Y 转到 +Z', () => {
    const r = rotateXVec3(vec3(0, 1, 0), Math.PI / 2);
    expect(r.y).toBeCloseTo(0, 12);
    expect(r.z).toBeCloseTo(1, 12);
  });

  it('rotateYVec3：90° 把 +X 转到 -Z', () => {
    const r = rotateYVec3(vec3(1, 0, 0), Math.PI / 2);
    expect(r.x).toBeCloseTo(0, 12);
    expect(r.z).toBeCloseTo(-1, 12);
  });

  it('rotateZVec3：90° 把 +X 转到 +Y，z 分量不动', () => {
    const r = rotateZVec3(vec3(1, 0, 5), Math.PI / 2);
    expect(r.x).toBeCloseTo(0, 12);
    expect(r.y).toBeCloseTo(1, 12);
    expect(r.z).toBe(5);
  });

  it('三个旋转都不改变长度', () => {
    const v = vec3(2, -3, 4);
    for (const fn of [rotateXVec3, rotateYVec3, rotateZVec3]) {
      const r = fn(v, 0.7);
      expect(Math.hypot(r.x, r.y, r.z)).toBeCloseTo(Math.hypot(2, 3, 4), 12);
    }
  });

  it('translateVec3 三分量平移', () => {
    expect(translateVec3(vec3(1, 2, 3), 4, -5, 0.5)).toEqual(vec3(5, -3, 3.5));
  });

  it('scaleVec3：标量与 vec3 两种缩放', () => {
    expect(scaleVec3(vec3(1, 2, 3), 2)).toEqual(vec3(2, 4, 6));
    expect(scaleVec3(vec3(1, 2, 3), vec3(2, 3, 4))).toEqual(vec3(2, 6, 12));
  });

  it('变换函数参数错误：类型与维数都报错', () => {
    expect(() => rotateXVec3(5, 1)).toThrow('rotateX requires a vec');
    expect(() => rotateXVec3(vec2(1, 2), 1)).toThrow('rotateX requires a vec3');
    expect(() => rotateZVec3(vec4(1, 2, 3, 4), 1)).toThrow('rotateZ requires a vec3');
    expect(() => rotateYVec3(vec3(0, 0, 0), 'x')).toThrow('rotateY angle requires a num');
    expect(() => translateVec3(vec2(1, 2), 1, 2, 3)).toThrow('translate requires a vec3');
    expect(() => translateVec3(vec3(0, 0, 0), 'x', 0, 0)).toThrow('translate dx requires a num');
    expect(() => scaleVec3(vec3(1, 1, 1), 'x')).toThrow('scale requires a scalar or vec3');
    expect(() => scaleVec3(vec3(1, 1, 1), vec2(1, 2))).toThrow('scale requires a scalar or vec3');
  });
});

describe('VEC_METHODS：基础运算', () => {
  it('normalize 长度归一且不改原向量', () => {
    const v = vec3(3, 4, 0);
    const n = VEC_METHODS.normalize(v, []);
    expect(VEC_METHODS.len(n, [])).toBeCloseTo(1, 12);
    expect(n.x).toBeCloseTo(0.6, 12);
    expect(n.y).toBeCloseTo(0.8, 12);
    expect(v).toEqual(vec3(3, 4, 0));
    expect(VEC_METHODS.normalize(vec2(0, 5), [])).toEqual(vec2(0, 1));
    expect(VEC_METHODS.normalize(vec4(0, 0, 3, 4), []).w).toBeCloseTo(0.8, 12);
  });

  it('normalize 零向量与非向量报错', () => {
    expect(() => VEC_METHODS.normalize(vec3(0, 0, 0), [])).toThrow('cannot normalize a zero-length vector');
    expect(() => VEC_METHODS.normalize(5, [])).toThrow('normalize requires a vec');
    expect(() => VEC_METHODS.normalize(vec3(1, 0, 0), [1])).toThrow('normalize expects 0 argument(s), got 1');
  });

  it('dot/len/len2/dist 数值', () => {
    expect(VEC_METHODS.dot(vec2(1, 2), [vec2(3, 4)])).toBe(11);
    expect(VEC_METHODS.len(vec3(3, 4, 0), [])).toBe(5);
    expect(VEC_METHODS.len2(vec3(3, 4, 0), [])).toBe(25);
    expect(VEC_METHODS.dist(vec2(0, 0), [vec2(3, 4)])).toBe(5);
    expect(VEC_METHODS.dist(vec4(0, 0, 0, 0), [vec4(1, 2, 2, 4)])).toBe(5);
  });

  it('dot/dist 参数错误', () => {
    expect(() => VEC_METHODS.dot(vec2(1, 2), [])).toThrow('dot expects 1 argument(s), got 0');
    expect(() => VEC_METHODS.dot(vec2(1, 2), [5])).toThrow('dot requires a vec');
    expect(() => VEC_METHODS.dot(vec2(1, 2), [vec3(1, 2, 3)])).toThrow('vector dimension mismatch');
    expect(() => VEC_METHODS.dist(vec2(0, 0), [vec3(0, 0, 0)])).toThrow('vector dimension mismatch');
  });

  it('angleTo：垂直 90°、同向 0°、维数不匹配报错', () => {
    expect(VEC_METHODS.angleTo(vec3(1, 0, 0), [vec3(0, 1, 0)])).toBeCloseTo(Math.PI / 2, 12);
    // 归一化带浮点尾差，同向只要求接近 0
    expect(VEC_METHODS.angleTo(vec2(1, 1), [vec2(2, 2)])).toBeLessThan(1e-7);
    expect(VEC_METHODS.angleTo(vec2(1, 1), [vec2(1, 1)])).toBeLessThan(1e-7);
    expect(() => VEC_METHODS.angleTo(vec2(1, 0), [vec3(0, 1, 0)])).toThrow('vector dimension mismatch');
    // 零向量归一化成零向量，夹角按 π/2 给出（不报错）
    expect(VEC_METHODS.angleTo(vec3(0, 0, 0), [vec3(1, 0, 0)])).toBeCloseTo(Math.PI / 2, 12);
  });
});

describe('VEC_METHODS：project/reflect/lerp', () => {
  it('project 投影到目标方向', () => {
    expect(VEC_METHODS.project(vec3(3, 4, 5), [vec3(1, 0, 0)])).toEqual(vec3(3, 0, 0));
    expect(VEC_METHODS.project(vec2(3, 4), [vec2(1, 0)])).toEqual(vec2(3, 0));
  });

  it('project 到零向量报错', () => {
    expect(() => VEC_METHODS.project(vec3(1, 2, 3), [vec3(0, 0, 0)])).toThrow('project onto zero-length vector');
    expect(() => VEC_METHODS.project(vec3(1, 2, 3), [vec2(0, 0)])).toThrow('vector dimension mismatch');
  });

  it('reflect 关于坐标轴镜像', () => {
    expect(VEC_METHODS.reflect(vec3(1, 1, 0), [vec3(1, 0, 0)])).toEqual(vec3(-1, 1, 0));
    expect(VEC_METHODS.reflect(vec2(1, 0), [vec2(0, 1)])).toEqual(vec2(1, 0));
    expect(() => VEC_METHODS.reflect(vec2(1, 0), [vec3(0, 1, 0)])).toThrow('vector dimension mismatch');
  });

  it('lerp：t=0/1 端点与中点插值', () => {
    const a = vec2(0, 0), b = vec2(10, 20);
    expect(VEC_METHODS.lerp(a, [b, 0])).toEqual(a);
    expect(VEC_METHODS.lerp(a, [b, 1])).toEqual(b);
    expect(VEC_METHODS.lerp(a, [b, 0.5])).toEqual(vec2(5, 10));
    expect(() => VEC_METHODS.lerp(a, [b, 'x'])).toThrow('lerp t requires a num');
    expect(() => VEC_METHODS.lerp(a, [vec3(0, 0, 0), 0.5])).toThrow('vector dimension mismatch');
    expect(() => VEC_METHODS.lerp(a, [b])).toThrow('lerp expects 2 argument(s), got 1');
  });
});

describe('VEC_METHODS：旋转、平移与缩放', () => {
  it('rotateX/rotateY/rotateZ 与对应变换函数一致', () => {
    expect(VEC_METHODS.rotateZ(vec3(1, 0, 0), [Math.PI / 2]).y).toBeCloseTo(1, 12);
    expect(VEC_METHODS.rotateX(vec3(0, 1, 0), [Math.PI / 2]).z).toBeCloseTo(1, 12);
    expect(VEC_METHODS.rotateY(vec3(1, 0, 0), [Math.PI / 2]).z).toBeCloseTo(-1, 12);
    expect(() => VEC_METHODS.rotateZ(vec3(1, 0, 0), ['x'])).toThrow('rotateZ angle requires a num');
  });

  it('vec2/vec4 上 cross/rotate 报错', () => {
    expect(() => VEC_METHODS.cross(vec2(1, 0), [vec2(0, 1)])).toThrow('cross requires vec3 operands');
    expect(() => VEC_METHODS.cross(vec4(1, 0, 0, 0), [vec4(0, 1, 0, 0)])).toThrow('cross requires vec3 operands');
    expect(() => VEC_METHODS.rotateZ(vec2(1, 0), [1])).toThrow('rotateZ requires a vec3');
    expect(() => VEC_METHODS.rotateX(vec4(1, 0, 0, 0), [1])).toThrow('rotateX requires a vec3');
  });

  it('cross 右手系', () => {
    expect(VEC_METHODS.cross(vec3(1, 0, 0), [vec3(0, 1, 0)])).toEqual(vec3(0, 0, 1));
    expect(VEC_METHODS.cross(vec3(0, 1, 0), [vec3(1, 0, 0)])).toEqual(vec3(0, 0, -1));
    expect(() => VEC_METHODS.cross(vec3(1, 0, 0), [5])).toThrow('cross requires a vec');
  });

  it('translate 按维数要求参数个数', () => {
    expect(VEC_METHODS.translate(vec2(1, 2), [10, 20])).toEqual(vec2(11, 22));
    expect(VEC_METHODS.translate(vec4(1, 2, 3, 4), [1, 1, 1, 1])).toEqual(vec4(2, 3, 4, 5));
    expect(() => VEC_METHODS.translate(vec2(1, 2), [1])).toThrow('translate expects 2 argument(s), got 1');
    expect(() => VEC_METHODS.translate(vec3(1, 2, 3), [1, 2])).toThrow('translate expects 3 argument(s), got 2');
    expect(() => VEC_METHODS.translate(5, [1, 2])).toThrow('translate requires a vec');
  });

  it('scale 标量/同维 vec/错误类型', () => {
    expect(VEC_METHODS.scale(vec2(1, 2), [3])).toEqual(vec2(3, 6));
    expect(VEC_METHODS.scale(vec3(1, 2, 3), [vec3(2, 3, 4)])).toEqual(vec3(2, 6, 12));
    expect(VEC_METHODS.scale(vec4(1, 2, 3, 4), [vec4(1, 2, 3, 4)])).toEqual(vec4(1, 4, 9, 16));
    expect(() => VEC_METHODS.scale(vec3(1, 2, 3), [vec2(1, 2)])).toThrow('scale requires a scalar or same-dimension vec');
    expect(() => VEC_METHODS.scale(vec3(1, 2, 3), ['x'])).toThrow('scale requires a scalar or vec');
    expect(() => VEC_METHODS.scale(vec3(1, 2, 3), [])).toThrow('scale expects 1 argument(s), got 0');
    expect(() => VEC_METHODS.scale(vec3(1, 2, 3), [1, 2])).toThrow('scale expects 1 argument(s), got 2');
  });
});