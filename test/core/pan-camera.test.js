/* 右键平移：平移沿相机局部轴、落在视平面内，俯视时垂直拖动不再只改高度。 */
import { describe, it, expect, vi, beforeAll } from 'vitest';

vi.mock('../../src/viewport/scene.js', async () => {
  const THREE = await import('three');
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
  const controls = { target: new THREE.Vector3(0, 0, 0), addEventListener() {} };
  const renderer = { domElement: { clientHeight: 800, addEventListener() {}, setPointerCapture() {}, releasePointerCapture() {}, style: {} } };
  return {
    camera, renderer, controls,
    grid: undefined, worldAxes: undefined, setWorldAxisVisible() {},
    camTransition: null, setCamTransition() {},
  };
});

import { camera, controls } from '../../src/viewport/scene.js';

let panCamera;

beforeAll(async () => {
  // axis-gizmo 模块顶层要取 #axis-gizmo 画布，补一个最小假画布再加载。
  const canvas = { width: 0, height: 0, style: {}, addEventListener() {}, setPointerCapture() {}, getContext: () => ({}) };
  const prev = document.getElementById.bind(document);
  document.getElementById = (id) => (id === 'axis-gizmo' ? canvas : prev(id));
  panCamera = (await import('../../src/viewport/axis-gizmo.js')).panCamera;
});

function scaleFor() {
  const dist = camera.position.distanceTo(controls.target);
  return 2 * dist * Math.tan(Math.PI * camera.fov / 360) / 800;
}

describe('panCamera 视平面平移', () => {
  it('俯视时垂直拖动不改变高度，沿屏幕上方在水平面内平移', () => {
    camera.position.set(0, 10, 0);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 0, 0);
    controls.target.set(0, 0, 0);
    const s = scaleFor();
    panCamera(0, 20);
    expect(camera.position.x).toBeCloseTo(0, 6);
    expect(Math.abs(camera.position.y - 10)).toBeLessThan(0.01);
    expect(Math.abs(camera.position.z)).toBeCloseTo(20 * s, 3);
    expect(Number.isFinite(camera.position.z)).toBe(true);
    expect(Math.abs(controls.target.y)).toBeLessThan(0.001);
    expect(controls.target.x).toBeCloseTo(camera.position.x, 6);
    expect(controls.target.z).toBeCloseTo(camera.position.z, 6);
  });

  it('45° 俯视：垂直拖动沿屏幕上方（世界 Y 与水平方向各占 √2/2）平移', () => {
    camera.position.set(0, 5, 5);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 0, 0);
    controls.target.set(0, 0, 0);
    const s = scaleFor();
    const k = Math.SQRT1_2;
    panCamera(0, 100);
    expect(camera.position.x).toBeCloseTo(0, 6);
    expect(camera.position.y).toBeCloseTo(5 + 100 * s * k, 5);
    expect(camera.position.z).toBeCloseTo(5 - 100 * s * k, 5);
  });

  it('水平拖动方向不变：沿屏幕右（局部 X）反向平移', () => {
    camera.position.set(0, 5, 5);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 0, 0);
    controls.target.set(0, 0, 0);
    const s = scaleFor();
    panCamera(50, 0);
    expect(camera.position.x).toBeCloseTo(-50 * s, 5);
    expect(camera.position.y).toBeCloseTo(5, 8);
    expect(camera.position.z).toBeCloseTo(5, 8);
  });
});