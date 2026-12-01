import { t, tf } from '../i18n/i18n.js';

// 点集保存有序的局部坐标。编辑时替换整个条目，已插入的效果保留自己的快照。
export const MAX_POINT_SETS = 256;
export const MAX_SET_POINTS = 8192;

export function checkPoints(points, allowEmpty = false) {
  if (!Array.isArray(points) || (!allowEmpty && !points.length) || points.length > MAX_SET_POINTS) {
    throw new Error(tf('points.pointRange', allowEmpty ? 0 : 1, MAX_SET_POINTS));
  }
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)) {
      throw new Error(tf('points.coordinateInvalid', i));
    }
  }
  return points;
}

export function readPointSets(raw = []) {
  if (!Array.isArray(raw) || raw.length > MAX_POINT_SETS) throw new Error(tf('points.setLimit', MAX_POINT_SETS));
  const names = new Set();
  return raw.map((entry, i) => {
    if (typeof entry?.name !== 'string' || !entry.name.trim() || names.has(entry.name)) {
      throw new Error('pointSets[' + i + '].name · ' + t('points.nameInvalid'));
    }
    names.add(entry.name);
    return { name: entry.name, points: checkPoints(entry.points, true).map(p => [...p]) };
  });
}

export function pointListSource(points) {
  return '[\n    ' + checkPoints(points).map(p => 'vec3(' + p.join(', ') + ')').join(',\n    ') + '\n  ]';
}
