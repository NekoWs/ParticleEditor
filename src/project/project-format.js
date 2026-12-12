// v21 增加拖尾几何，旧 v20 未指定几何时沿用丝带或规则管面。

import { PROJECT_VERSION, normalizeProject } from '../effects/effect-model.js';
import { readPointSets } from './point-sets.js';

export { PROJECT_VERSION };

// 判定一个已 JSON.parse 的对象是否属于支持的工程版本。
// 返回 { ok:true, version } 或 { ok:false, code, version?, required, reason }
export function checkProjectVersion(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'not-a-project', required: PROJECT_VERSION, reason: '顶层不是对象' };
  }
  const v = Number(raw.v);
  if (!Number.isInteger(v)) {
    return { ok: false, code: 'no-version', required: PROJECT_VERSION, reason: '缺少版本号字段 v' };
  }
  if (v < 20) {
    return { ok: false, code: 'version-too-old', version: v, required: PROJECT_VERSION, reason: '工程版本过旧' };
  }
  if (v > PROJECT_VERSION) {
    return { ok: false, code: 'version-too-new', version: v, required: PROJECT_VERSION, reason: '工程由更新版本的编辑器创建' };
  }
  return { ok: true, version: v };
}

// 读：版本检查 + 整理成标准形式。失败时**不返回半成品**（不做一半、不补缺省假装能读）。
export function parseProjectDoc(raw) {
  const gate = checkProjectVersion(raw);
  if (!gate.ok) return gate;
  let pointSets;
  try { pointSets = readPointSets(raw.pointSets); }
  catch (e) { return { ok: false, code: 'point-sets-invalid', reason: e.message }; }
  return { ok: true, version: gate.version, project: { ...normalizeProject(raw), pointSets } };
}

// 写：整理成标准形式 + 版本号。返回可直接 JSON.stringify 的普通对象。
export function serializeProjectDoc(project) {
  const p = normalizeProject(project);
  const pointSets = readPointSets(project?.pointSets);
  return {
    v: PROJECT_VERSION,
    effects: p.effects,
    timeline: p.timeline,
    textures: p.textures,
    meshes: p.meshes,
    ...(pointSets.length ? { pointSets } : {}),
  };
}

// 稳定写出：键按字典序输出，数组顺序原样保留。
// 用于「结果完全相同」的检查与需要稳定 diff 的场景（工程另存、效果包指纹）。
export function stableStringify(value) {
  return JSON.stringify(sortDeep(value));
}

function sortDeep(v) {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (!v || typeof v !== 'object') return v;
  const out = {};
  for (const k of Object.keys(v).sort()) out[k] = sortDeep(v[k]);
  return out;
}
