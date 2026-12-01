import { BufferGeometry, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments } from 'three';

const SIDES = 40;
const DEG = Math.PI / 180;

function ring(vertices, axis, depth = 0) {
  for (let i = 0; i < SIDES; i++) {
    for (const j of [i, i + 1]) {
      const angle = j * 2 * Math.PI / SIDES;
      const x = Math.cos(angle), y = Math.sin(angle);
      if (axis === 'x') vertices.push(depth, x, y);
      else if (axis === 'y') vertices.push(x, depth, y);
      else vertices.push(x, y, depth);
    }
  }
}

/** 各条线只建一次。锥半角在光照球面上截取圆环，超过 90° 时圆环落在光源后方。 */
export function createLightGuide(color) {
  const object = new Group();
  object.name = 'selectedLayerLight';
  object.visible = false;
  const material = new LineBasicMaterial({ color, transparent: true, opacity: 0.85, depthWrite: false });
  function lines(vertices) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
    const mesh = new LineSegments(geometry, material);
    object.add(mesh);
    return mesh;
  }
  lines([-.12, 0, 0, .12, 0, 0, 0, -.12, 0, 0, .12, 0, 0, 0, -.12, 0, 0, .12]);
  const sphereVertices = [];
  for (const axis of ['x', 'y', 'z']) ring(sphereVertices, axis);
  const sphere = lines(sphereVertices);
  const arrow = lines([0, 0, 0, 0, 0, 1, -.09, 0, .8, 0, 0, 1, .09, 0, .8, 0, 0, 1,
    0, -.09, .8, 0, 0, 1, 0, .09, .8, 0, 0, 1]);
  const coneVertices = [];
  ring(coneVertices, 'z', 1);
  for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) coneVertices.push(0, 0, 0, x, y, 1);
  const outer = lines(coneVertices);
  const inner = outer.clone();
  object.add(inner);
  function cone(mesh, range, angle) {
    const radius = range * Math.sin(angle * DEG);
    mesh.scale.set(radius, radius, range * Math.cos(angle * DEG));
  }
  function update(light) {
    object.visible = !!light;
    if (!light) return;
    const [range, outerAngle, innerAngle, , yaw, pitch] = light.shape;
    const spot = outerAngle > 0;
    object.position.fromArray(light.position);
    object.rotation.set(spot ? -pitch * DEG : 0, spot ? -(yaw % 360) * DEG : 0, 0, 'YXZ');
    sphere.visible = !spot && range > 0;
    if (sphere.visible) sphere.scale.setScalar(range);
    arrow.visible = spot;
    if (spot) arrow.scale.setScalar(Math.min(range || 1, 1));
    outer.visible = spot && range > 0;
    inner.visible = outer.visible && innerAngle !== outerAngle;
    if (outer.visible) cone(outer, range, outerAngle);
    if (inner.visible) cone(inner, range, innerAngle || outerAngle * 0.6);
  }
  return { object, material, update };
}
