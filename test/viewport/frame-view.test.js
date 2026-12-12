import { expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { frameParticles } from '../../src/viewport/frame-view.js';

it.each([2.4, 0.5])('视口宽高比 %s 取景时保留视角，所有有效粒子都留在画面内', aspect => {
  const camera = new PerspectiveCamera(55, aspect, 0.1, 500);
  const target = new Vector3();
  camera.position.set(10, 11, 12);
  camera.lookAt(target);
  const rotation = camera.quaternion.clone();
  const data = [-6, 5, 2, 2, 4, 3, 11, 5, -2, 2, 8, 1, NaN, 0, 0];
  frameParticles(camera, target, include => {
    for (let i = 0; i < data.length / 3; i++) include(data, i);
  });
  camera.lookAt(target);
  camera.updateMatrixWorld();
  expect(camera.quaternion.angleTo(rotation)).toBeCloseTo(0, 5);
  let max = 0;
  for (let i = 0; i < 4; i++) {
    const { x, y, z } = new Vector3().fromArray(data, i * 3).project(camera);
    expect(Math.abs(z)).toBeLessThan(1);
    max = Math.max(max, Math.abs(x), Math.abs(y));
  }
  expect(max).toBeCloseTo(0.82);
});

it('效果尚未入场时对准效果中心，空工程保留原相机', () => {
  const camera = new PerspectiveCamera();
  const target = new Vector3();
  frameParticles(camera, target, () => {}, 2, [12, 3, 1]);
  expect(target.toArray()).toEqual([12, 3, 1]);
  expect(camera.position.toArray()).toEqual([12, 3, 3]);
  frameParticles(camera, target, () => {});
  expect(camera.position.toArray()).toEqual([12, 3, 3]);
});
