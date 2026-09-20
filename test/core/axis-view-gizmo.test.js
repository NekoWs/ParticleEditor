/* 右上角轴球切视图：点哪个球就让哪根轴正对镜头（点 Y 必须是 +Y 视图，不能翻到 -Y）。 */
import { describe, it, expect, vi, beforeAll } from 'vitest';

// 过渡记录：mock 的 setCamTransition 往里塞，用例读最后一条落到目标位姿。
// 走 vi.hoisted 是因为 mock 工厂会被提到 import 之前，拿不到普通模块级变量。
const { transitions } = vi.hoisted(() => ({ transitions: [] }));

vi.mock('../../src/viewport/scene.js', async () => {
  const THREE = await import('three');
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
  const controls = { target: new THREE.Vector3(0, 0, 0), addEventListener() {} };
  const renderer = { domElement: { clientHeight: 800, addEventListener() {}, setPointerCapture() {}, releasePointerCapture() {}, style: {} } };
  return {
    camera, renderer, controls,
    worldAxes: undefined, grid: undefined,
    camTransition: null,
    setCamTransition(v) { transitions.push(v); },
  };
});

import { camera, controls } from '../../src/viewport/scene.js';

let clickAxis, AXIS_DEFS, projectDir, GIZMO_CENTER;

beforeAll(async () => {
  // axis-gizmo 模块顶层要取 #axis-gizmo 画布，补一个最小假画布再加载。
  const canvas = { width: 0, height: 0, style: {}, addEventListener() {}, setPointerCapture() {}, getContext: () => ({}) };
  const prev = document.getElementById.bind(document);
  document.getElementById = (id) => (id === 'axis-gizmo' ? canvas : prev(id));
  const mod = await import('../../src/viewport/axis-gizmo.js');
  clickAxis = mod.clickAxis;
  AXIS_DEFS = mod.AXIS_DEFS;
  projectDir = mod.projectDir;
  GIZMO_CENTER = mod.GIZMO_CENTER;
});

const ball = key => AXIS_DEFS.find(d => d.key === key);

// 每次从斜视图起步（不在任何轴视图上），免得上个用例留下的「上次点击」影响本次
function startFromDefaultView() {
  controls.target.set(0, 0, 0);
  camera.position.set(12, 8, 14);
  camera.up.set(0, 1, 0);
  camera.lookAt(controls.target);
  transitions.length = 0;
}

// 点球后把相机过渡的目标位姿直接落到位（等价于动画播完）
function clickBall(key) {
  clickAxis(ball(key));
  const t = transitions[transitions.length - 1];
  camera.position.copy(t.target).addScaledVector(t.endDir, t.dist);
  camera.up.copy(t.endUp);
  camera.lookAt(t.target);
}

function offsetDir() {
  return camera.position.clone().sub(controls.target).normalize();
}

describe('轴球切视图的朝向', () => {
  it('点 +Y 球：相机落在 +Y 一侧，+Y 球正对镜头（不是 -Y 视图）', () => {
    startFromDefaultView();
    clickBall('+Y');
    const off = offsetDir();
    expect(off.y).toBeGreaterThan(0.99);
    expect(off.x).toBeCloseTo(0, 6);
    expect(off.z).toBeCloseTo(0, 6);
    // 深度 z = +1 的球画在最上层且不透明，也就是用户看到的那一颗
    expect(projectDir(ball('+Y').dir).z).toBeGreaterThan(0.99);
    expect(projectDir(ball('-Y').dir).z).toBeLessThan(-0.99);
  });

  it('点 -Y 球：相机落在 -Y 一侧', () => {
    startFromDefaultView();
    clickBall('-Y');
    expect(offsetDir().y).toBeLessThan(-0.99);
    expect(projectDir(ball('-Y').dir).z).toBeGreaterThan(0.99);
  });

  it('点 ±X / ±Z 球：同样落在所点球的一侧', () => {
    for (const key of ['+X', '-X', '+Z', '-Z']) {
      startFromDefaultView();
      clickBall(key);
      expect(offsetDir().dot(ball(key).dir)).toBeGreaterThan(0.99);
    }
  });

  it('同轴再点一次：翻到反方向视图', () => {
    startFromDefaultView();
    clickBall('+Y');
    expect(offsetDir().y).toBeGreaterThan(0.99);
    clickBall('+Y');
    expect(offsetDir().y).toBeLessThan(-0.99);
  });

  it('离开轴视图后再点同一个球：回到所点球的正视图，不翻面', () => {
    startFromDefaultView();
    clickBall('+Y');
    // 转动视角（或切摄像机打断过渡）后相机不再停在 +Y 视图上
    camera.position.set(12, 8, 14);
    camera.up.set(0, 1, 0);
    camera.lookAt(controls.target);
    clickBall('+Y');
    expect(offsetDir().y).toBeGreaterThan(0.99);
  });

  it('视图切换绕着当前旋转中心，距离不变', () => {
    startFromDefaultView();
    const dist = camera.position.distanceTo(controls.target);
    clickBall('+X');
    expect(camera.position.distanceTo(controls.target)).toBeCloseTo(dist, 6);
  });

  it('俯视角视图（±Y）让 +Z 朝屏幕上方，球心仍落在 gizmo 中心', () => {
    startFromDefaultView();
    clickBall('+Y');
    expect(camera.up.z).toBeCloseTo(1, 6);
    const p = projectDir(ball('+Y').dir);
    expect(p.x).toBeCloseTo(GIZMO_CENTER, 6);
    expect(p.y).toBeCloseTo(GIZMO_CENTER, 6);
  });
});
