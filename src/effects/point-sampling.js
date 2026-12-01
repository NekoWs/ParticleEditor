// 点集只保存模型局部坐标。OBJ 按面面积分配，贴图按行优先采样。
import { MAX_SET_POINTS } from '../project/point-sets.js';
import { mulberry32 } from '../script/fastmath.js';
import { t, tf } from '../i18n/i18n.js';

export const MAX_OBJ_BYTES = 8 * 1024 * 1024;
const MAX_ELEMENTS = 100000;
const ignoredObjRecords = new Set(['o', 'g', 's', 'usemtl', 'mtllib']);

function addFace(faces, a, b, c) {
  const ab = b.map((v, k) => v - a[k]);
  const ac = c.map((v, k) => v - a[k]);
  const x = ab[1] * ac[2] - ab[2] * ac[1];
  const y = ab[2] * ac[0] - ab[0] * ac[2];
  const z = ab[0] * ac[1] - ab[1] * ac[0];
  const weight = Math.sqrt(x * x + y * y + z * z);
  if (weight > 0) faces.push({ a, ab, ac, end: (faces.at(-1)?.end ?? 0) + weight });
  return Number.isFinite(weight) && Number.isFinite(faces.at(-1)?.end ?? 0);
}

function indexOfRef(ref, length, line) {
  const ordinal = Number(ref);
  if (!/^[+-]?\d+$/.test(ref) || !Number.isSafeInteger(ordinal) || ordinal === 0) {
    throw new Error(tf('sampling.objLine', line));
  }
  const index = ordinal < 0 ? length + ordinal : ordinal - 1;
  if (index < 0 || index >= length) throw new Error(tf('sampling.objLine', line));
  return index;
}

export function readObjSurface(source) {
  if (typeof source !== 'string' || new TextEncoder().encode(source).length > MAX_OBJ_BYTES) {
    throw new Error(t('sampling.objSize'));
  }
  const vertices = [], faces = [];
  let normals = 0, uvs = 0, faceCount = 0;
  for (const [index, row] of source.split(/\r\n|\n|\r/).entries()) {
    const line = index + 1;
    const content = row.split('#', 1)[0].trim();
    if (!content) continue;
    const [type, ...fields] = content.split(/\s+/);
    if (ignoredObjRecords.has(type)) continue;
    if (type === 'f') {
      if (fields.length !== 3) throw new Error(tf('sampling.objTriangle', line));
      const [a, b, c] = fields.map(field => {
        const refs = field.split('/');
        if (refs.length > 3) throw new Error(tf('sampling.objLine', line));
        if (refs[1]) indexOfRef(refs[1], uvs, line);
        if (refs[2]) indexOfRef(refs[2], normals, line);
        return vertices[indexOfRef(refs[0], vertices.length, line)];
      });
      if (!addFace(faces, a, b, c)) throw new Error(tf('sampling.objLine', line));
      faceCount++;
    } else if (type === 'v' || type === 'vn' || type === 'vt') {
      const validLength = type === 'vt' ? fields.length >= 1 && fields.length <= 3 : fields.length === 3;
      const values = fields.map(Number);
      if (!validLength || !values.every(Number.isFinite)) throw new Error(tf('sampling.objLine', line));
      if (type === 'v') vertices.push(values);
      else if (type === 'vn') normals++;
      else uvs++;
    } else throw new Error(tf('sampling.objLine', line));
    if (Math.max(vertices.length, faceCount, normals, uvs) > MAX_ELEMENTS) throw new Error(t('sampling.objLimit'));
  }
  if (faces.length === 0) throw new Error(t('sampling.objEmpty'));
  return faces;
}

function samplerFor(count, seed) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_SET_POINTS) throw new Error(tf('sampling.countRange', MAX_SET_POINTS));
  if (!Number.isInteger(seed) || seed < -2147483648 || seed > 2147483647) throw new Error(t('sampling.seedRange'));
  return mulberry32(seed);
}

function weightedPart(parts, next) {
  const sample = next() * parts.at(-1).end;
  let low = 0, high = parts.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (sample < parts[mid].end) high = mid;
    else low = mid + 1;
  }
  return parts[low];
}

export function sampleSurface(faces, count, seed = 0) {
  const next = samplerFor(count, seed);
  return Array.from({ length: count }, () => {
    const { a, ab, ac } = weightedPart(faces, next);
    const spread = Math.sqrt(next());
    const across = next();
    const b = spread * (1 - across), c = spread * across;
    return a.map((v, k) => v + ab[k] * b + ac[k] * c);
  });
}

// 已有工程把顶点量化在局部包围盒内，用三角形索引引用这些顶点。
export function sampleProjectMesh(asset, mode, count, seed = 0) {
  const data = asset?.data;
  const invalid = () => new Error(tf('sampling.meshInvalid', asset?.name || asset?.id || 'mesh'));
  if (!data || !Number.isInteger(data.count) || data.count < 1 || data.count > MAX_ELEMENTS ||
      !Array.isArray(data.min) || data.min.length !== 3 || !data.min.every(Number.isFinite) ||
      !Number.isFinite(data.scale) || data.scale < 0 || !Array.isArray(data.q) ||
      data.q.length !== data.count * 3 || !data.q.every(Number.isFinite)) throw invalid();
  const vertices = Array.from({ length: data.count }, (_, i) =>
    data.min.map((v, k) => Math.fround(v + data.scale * data.q[3 * i + k])));
  if (vertices.some(p => !p.every(Number.isFinite))) throw invalid();
  const next = samplerFor(count, seed);
  if (mode === 'vertex') return Array.from({ length: count }, (_, i) => [...vertices[Math.floor(i * vertices.length / count)]]);
  if (!Array.isArray(data.idx) || data.idx.length % 3 || data.idx.length > MAX_ELEMENTS * 3 ||
      !data.idx.every(i => Number.isInteger(i) && i >= 0 && i < vertices.length)) throw invalid();
  const parts = [], seen = new Set();
  for (let i = 0; i < data.idx.length; i += 3) {
    const [a, b, c] = data.idx.slice(i, i + 3);
    if (mode === 'surface') {
      if (!addFace(parts, vertices[a], vertices[b], vertices[c])) throw invalid();
    } else if (mode === 'edge') {
      for (const [from, to] of [[a, b], [b, c], [c, a]]) {
        const key = Math.min(from, to) * vertices.length + Math.max(from, to);
        if (seen.has(key)) continue;
        seen.add(key);
        const delta = vertices[to].map((v, k) => v - vertices[from][k]);
        const length = Math.hypot(...delta);
        if (length) parts.push({ origin: vertices[from], delta, end: (parts.at(-1)?.end ?? 0) + length });
      }
    } else throw invalid();
  }
  if (!parts.length) throw invalid();
  if (mode === 'surface') return sampleSurface(parts, count, seed);
  return Array.from({ length: count }, () => {
    const { origin, delta } = weightedPart(parts, next);
    const fraction = next();
    return origin.map((v, k) => v + fraction * delta[k]);
  });
}

export function sampleTexture(texture, { stride = 1, spacing = 0.05, alpha = 0, plane = 'XY' } = {}) {
  const { width, height, data } = texture || {};
  if (![width, height].every(v => Number.isInteger(v) && v > 0 && v <= 4096)
      || width * height > 1048576 || data?.length !== width * height * 4) throw new Error(t('sampling.textureSize'));
  if (!Number.isInteger(stride) || stride < 1 || stride > 256 || !Number.isFinite(spacing) || spacing <= 0
      || !Number.isFinite(alpha) || alpha < 0 || alpha > 1 || !['XY', 'XZ', 'YZ'].includes(plane)) {
    throw new Error(t('sampling.imageOptions'));
  }
  const points = [];
  for (let row = 0; row < height; row += stride) {
    for (let col = 0; col < width; col += stride) {
      if (data[(row * width + col) * 4 + 3] / 255 <= alpha) continue;
      if (points.length >= MAX_SET_POINTS) throw new Error(tf('sampling.imageLimit', MAX_SET_POINTS));
      const x = (col - (width - 1) / 2) * spacing;
      const y = ((height - 1) / 2 - row) * spacing;
      points.push(plane === 'XY' ? [x, y, 0] : plane === 'XZ' ? [x, 0, y] : [0, x, y]);
    }
  }
  if (!points.length) throw new Error(t('sampling.imageEmpty'));
  return points;
}
