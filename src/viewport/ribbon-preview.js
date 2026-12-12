import * as THREE from 'three';

export function makePreviewRibbon(blending, atlas = { value: null }) {
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending,
    side: THREE.DoubleSide,
    uniforms: { uMap: atlas },
    vertexShader: `
      attribute vec3 aTangent;
      attribute float aWidth;
      attribute vec4 aColor;
      varying vec4 vColor;
      varying vec2 vAtlasUV;
      void main() {
        vec3 offset = vec3(0);
        if (aWidth != 0.0) {
          vec3 side = cross(aTangent, cameraPosition - position);
          if (dot(side, side) < 1e-8) {
            side = cross(aTangent, abs(aTangent.y) < 0.9 ? vec3(0,1,0) : vec3(1,0,0));
          }
          float len = length(side);
          if (len > 1e-6) offset = side * (aWidth / len);
        }
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position + offset, 1.0);
        vColor = aColor;
        vAtlasUV = uv;
      }
    `,
    fragmentShader: `
      varying vec4 vColor;
      varying vec2 vAtlasUV;
      uniform sampler2D uMap;
      void main() {
        gl_FragColor = vColor;
        if (vAtlasUV.x >= 0.0) gl_FragColor *= texture2D(uMap, vAtlasUV);
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
  mesh.frustumCulled = false;
  mesh.visible = false;
  return mesh;
}

function writeUV(array, span, rect) {
  const { path, first, count, offset } = span;
  for (let i = first; i < first + count; i++) {
    const j = (offset + i) * 2;
    array[j] = rect[0] + (rect[2] - rect[0]) * path[i * 2];
    array[j + 1] = rect[1] + (rect[3] - rect[1]) * path[i * 2 + 1];
  }
}

// 暂停时只更新真正翻帧的轨迹；位置、几何和冻结的 UV 表达式都可复用。
export function advanceRibbonTextures(mesh) {
  if (!mesh?.visible) return;
  const uv = mesh.geometry.getAttribute('uv');
  for (const span of mesh.userData.animatedSpans || []) {
    const rect = span.sampler.rect();
    if (rect.every((v, i) => v === span.last[i])) continue;
    span.last = rect.slice();
    writeUV(uv.array, span, rect);
    uv.needsUpdate = true;
  }
}

export function updatePreviewRibbon(mesh, chunks = []) {
  const count = chunks.reduce((sum, chunk) => sum + chunk.widths.length, 0);
  mesh.userData.animatedSpans = [];
  mesh.visible = count > 0;
  if (!mesh.visible) return;
  if (mesh.geometry.attributes.position?.count !== count) {
    mesh.geometry.dispose();
    const geometry = new THREE.BufferGeometry();
    for (const [key, size] of [['position', 3], ['aTangent', 3], ['aWidth', 1], ['aColor', 4], ['uv', 2]]) {
      geometry.setAttribute(key, new THREE.BufferAttribute(new Float32Array(count * size), size));
    }
    mesh.geometry = geometry;
  }
  let offset = 0;
  const uv = mesh.geometry.getAttribute('uv');
  uv.array.fill(-1);
  uv.needsUpdate = true;
  const fields = [['position', 'positions'], ['aTangent', 'tangents'], ['aWidth', 'widths'], ['aColor', 'colors']];
  for (const chunk of chunks) {
    for (const [attribute, field] of fields) {
      const buffer = mesh.geometry.getAttribute(attribute);
      buffer.array.set(chunk[field], offset * buffer.itemSize);
      buffer.needsUpdate = true;
    }
    for (const row of chunk.spans || []) {
      const sampler = chunk.textureFor?.(row);
      if (!sampler) continue;
      const rect = sampler.rect();
      const span = { ...row, offset, path: chunk.pathUV, sampler };
      writeUV(uv.array, span, rect);
      if (sampler.animated) {
        span.last = rect.slice();
        mesh.userData.animatedSpans.push(span);
      }
    }
    offset += chunk.widths.length;
  }
}
