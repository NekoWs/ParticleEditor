import { Box3, Vector3 } from 'three';

// 在相机坐标系内取景。分别检查水平、垂直视角和每个点的深度，斜看扁平效果时也能用足画面。
export function frameParticles(camera, target, visit, minDistance = 2, fallback = null) {
  if (!(camera.aspect > 0)) return;
  const inverse = camera.quaternion.clone().invert();
  const box = new Box3(), point = new Vector3();
  const each = fn => visit((positions, index) => {
    point.fromArray(positions, index * 3);
    if (Number.isFinite(point.x + point.y + point.z)) fn(point.applyQuaternion(inverse));
  });
  each(p => box.expandByPoint(p));
  if (box.isEmpty()) {
    if (!fallback) return;
    box.expandByPoint(point.fromArray(fallback).applyQuaternion(inverse));
  }
  const center = box.getCenter(new Vector3());
  const tanY = 0.82 * Math.tan(camera.getEffectiveFOV() * Math.PI / 360);
  const tanX = tanY * camera.aspect;
  let distance = minDistance;
  each(p => {
    p.sub(center);
    distance = Math.max(distance, p.z + Math.max(1.2, Math.abs(p.x) / tanX, Math.abs(p.y) / tanY));
  });
  target.copy(center).applyQuaternion(camera.quaternion);
  camera.position.set(0, 0, distance).applyQuaternion(camera.quaternion).add(target);
}
