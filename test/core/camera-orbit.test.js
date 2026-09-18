/* 摄像机绕目标点公转：rot 轨道的逻辑，防止改坏 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// cameras.js 只用到 scene.js 的 camera（动态应用/渲染路径都会被 mock 掉，这里给最小假对象即可）
vi.mock('../../src/viewport/scene.js', () => ({
  camera: {
    position: { set() {}, x: 0, y: 0, z: 0 },
    up: { set() {} },
    lookAt() {},
    rotateZ() {},
    fov: 50,
    updateProjectionMatrix() {},
    getWorldDirection: () => ({ x: 0, y: 0, z: -1 }),
  },
}));
vi.mock('../../src/objects/generators.js', () => ({ evaluateParticleAt: vi.fn() }));
vi.mock('../../src/ui/object-tree.js', () => ({ groupCentroidValue: vi.fn(() => [0, 0, 0]) }));
vi.mock('../../src/viewport/interaction.js', () => ({
  rotateVector(v, axis, angle) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const dot = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2];
    return [
      v[0] * c + (axis[1] * v[2] - axis[2] * v[1]) * s + axis[0] * dot * (1 - c),
      v[1] * c + (axis[2] * v[0] - axis[0] * v[2]) * s + axis[1] * dot * (1 - c),
      v[2] * c + (axis[0] * v[1] - axis[1] * v[0]) * s + axis[2] * dot * (1 - c),
    ];
  },
}));

import { state } from '../../src/state/constants.js';
import { buildTrackIndex } from '../../src/objects/animation-eval.js';
import { cameraPoseAt, applyCameraOrbit, cameraValueAt } from '../../src/objects/cameras.js';

function setCamera(cam, tracks) {
  state.cameras = [cam];
  state.tracks = tracks;
  buildTrackIndex();
}

beforeEach(() => {
  state.cameras = [];
  state.tracks = [];
  buildTrackIndex();
});

describe('摄像机轨道旋转（rot 轨道绕目标点）', () => {
  it('世界空间：绕世界 Y 轴 90°（与交互轨道 rotatePointAround 一致）', () => {
    setCamera({ id: 'cam1', name: 'c', pos: [2, 0, 0], target: [0, 0, 0], roll: 0, fov: 50, rotSpace: 'world' }, [
      { pr: 'rot.y', m: 'set', ids: ['c:cam1'], kf: [[0, 90, 3]] },
    ]);
    const pose = cameraPoseAt('cam1', 0);
    expect(pose.pos[0]).toBeCloseTo(0, 5);
    expect(pose.pos[1]).toBeCloseTo(0, 5);
    expect(pose.pos[2]).toBeCloseTo(-2, 5);
    // target 不随旋转改变
    expect(pose.target).toEqual([0, 0, 0]);
  });

  it('局部空间（默认）：绕摄像机局部轴公转', () => {
    // 摄像机在 +X 看向原点：局部 +Z = +X、局部 X（right）= (0,0,-1)、局部 Y = (0,1,0)
    // 绕局部 X 转 90°（向上绕相机 X 轴转 → -Y）
    setCamera({ id: 'cam1', name: 'c', pos: [2, 0, 0], target: [0, 0, 0], roll: 0, fov: 50 }, [
      { pr: 'rot.x', m: 'set', ids: ['c:cam1'], kf: [[0, 90, 3]] },
    ]);
    const pose = cameraPoseAt('cam1', 0);
    expect(pose.pos[0]).toBeCloseTo(0, 5);
    expect(pose.pos[1]).toBeCloseTo(-2, 5);
    expect(pose.pos[2]).toBeCloseTo(0, 5);
  });

  it('局部空间：roll 会改变局部轴的方向', () => {
    // 摄像机在 +Z 看向原点，roll=90°：局部 X 转轴变为 (0,1,0)
    // rot.x=90 绕 (0,1,0) 转 90°：(0,0,2) → (2,0,0)
    setCamera({ id: 'cam1', name: 'c', pos: [0, 0, 2], target: [0, 0, 0], roll: 90, fov: 50, rotSpace: 'local' }, [
      { pr: 'rot.x', m: 'set', ids: ['c:cam1'], kf: [[0, 90, 3]] },
    ]);
    const pose = cameraPoseAt('cam1', 0);
    expect(pose.pos[0]).toBeCloseTo(2, 5);
    expect(pose.pos[1]).toBeCloseTo(0, 5);
    expect(pose.pos[2]).toBeCloseTo(0, 5);
    // 对照组：roll=0 时同一 rot 应转到 (0,-2,0)
    setCamera({ id: 'cam1', name: 'c', pos: [0, 0, 2], target: [0, 0, 0], roll: 0, fov: 50, rotSpace: 'local' }, [
      { pr: 'rot.x', m: 'set', ids: ['c:cam1'], kf: [[0, 90, 3]] },
    ]);
    const pose2 = cameraPoseAt('cam1', 0);
    expect(pose2.pos[0]).toBeCloseTo(0, 5);
    expect(pose2.pos[1]).toBeCloseTo(-2, 5);
    expect(pose2.pos[2]).toBeCloseTo(0, 5);
  });

  it('世界空间：roll 不参与（绕世界轴）', () => {
    setCamera({ id: 'cam1', name: 'c', pos: [2, 0, 0], target: [0, 0, 0], roll: 90, fov: 50, rotSpace: 'world' }, [
      { pr: 'rot.y', m: 'set', ids: ['c:cam1'], kf: [[0, 90, 3]] },
    ]);
    const pose = cameraPoseAt('cam1', 0);
    expect(pose.pos[0]).toBeCloseTo(0, 5);
    expect(pose.pos[1]).toBeCloseTo(0, 5);
    expect(pose.pos[2]).toBeCloseTo(-2, 5);
  });

  it('rot 轨道 op 模式为累加（初值 0）', () => {
    setCamera({ id: 'cam1', name: 'c', pos: [2, 0, 0], target: [0, 0, 0], roll: 0, fov: 50, rotSpace: 'world' }, [
      { pr: 'rot.y', m: 'op', ids: ['c:cam1'], kf: [[0, 45, 3]] },
    ]);
    const pose = cameraPoseAt('cam1', 0);
    const s = Math.SQRT2;
    expect(pose.pos[0]).toBeCloseTo(s, 5);
    expect(pose.pos[1]).toBeCloseTo(0, 5);
    expect(pose.pos[2]).toBeCloseTo(-s, 5);
  });

  it('无 rot 轨道/全空时保持位置；与目标点重合时无法旋转', () => {
    setCamera({ id: 'cam1', name: 'c', pos: [2, 0, 0], target: [0, 0, 0], roll: 0, fov: 50, rotSpace: 'local' }, []);
    let pose = cameraPoseAt('cam1', 0);
    expect(pose.pos).toEqual([2, 0, 0]);
    // 与目标点重合，无法旋转（原地返回）
    const out = applyCameraOrbit([0, 0, 0], [0, 0, 0], [90, 0, 0], 'local', 0);
    expect(out).toEqual([0, 0, 0]);
  });

  it('rot 轨道取值：set 模式直接取值，无轨为 0', () => {
    setCamera({ id: 'cam1', name: 'c', pos: [0, 0, 0], target: [0, 0, 0], roll: 0, fov: 50 }, [
      { pr: 'rot.y', m: 'set', ids: ['c:cam1'], kf: [[0, 30, 3], [10, 60, 3]] },
    ]);
    expect(cameraValueAt('cam1', 'rot', 'y', 0)).toBeCloseTo(30);
    expect(cameraValueAt('cam1', 'rot', 'y', 10)).toBeCloseTo(60);
    expect(cameraValueAt('cam1', 'rot', 'x', 10)).toBeCloseTo(0);
  });
});