import * as THREE from 'three';

export function makePreviewRibbon(blending) {
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending,
    side: THREE.DoubleSide,
    vertexShader: `
      attribute vec3 aTangent;
      attribute float aWidth;
      attribute vec4 aColor;
      varying vec4 vColor;
      void main() {
        vec3 side = cross(aTangent, cameraPosition - position);
        if (dot(side, side) < 1e-12) {
          side = cross(aTangent, abs(aTangent.y) > abs(aTangent.x) ? vec3(1,0,0) : vec3(0,1,0));
        }
        float len = length(side);
        vec3 offset = len > 1e-6 ? side * (aWidth / len) : vec3(0);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position + offset, 1.0);
        vColor = aColor;
      }
    `,
    fragmentShader: `
      varying vec4 vColor;
      void main() {
        gl_FragColor = vColor;
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
  mesh.frustumCulled = false;
  mesh.visible = false;
  return mesh;
}

export function updatePreviewRibbon(mesh, chunks = []) {
  const count = chunks.reduce((sum, chunk) => sum + chunk.widths.length, 0);
  mesh.visible = count > 0;
  if (!mesh.visible) return;
  if (mesh.geometry.attributes.position?.count !== count) {
    mesh.geometry.dispose();
    const geometry = new THREE.BufferGeometry();
    for (const [key, size] of [['position', 3], ['aTangent', 3], ['aWidth', 1], ['aColor', 4]]) {
      geometry.setAttribute(key, new THREE.BufferAttribute(new Float32Array(count * size), size));
    }
    mesh.geometry = geometry;
  }
  let offset = 0;
  const fields = [['position', 'positions'], ['aTangent', 'tangents'], ['aWidth', 'widths'], ['aColor', 'colors']];
  for (const chunk of chunks) {
    for (const [attribute, field] of fields) {
      const buffer = mesh.geometry.getAttribute(attribute);
      buffer.array.set(chunk[field], offset * buffer.itemSize);
      buffer.needsUpdate = true;
    }
    offset += chunk.widths.length;
  }
}
