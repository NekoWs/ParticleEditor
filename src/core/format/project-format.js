// 工程文件格式闸门与序列化（v19）。
//
// 为什么单独一个文件：**读工程是唯一能污染全局 state 的入口**，也是最容易「悄悄降级」的地方。
// 所以把「版本判定」抽成纯函数，让 io.js 只负责把结果接到 UI，测试可以直接断言判定结果。
//
// ⚠️ 保存路径分叉：真正的保存/另存为走 io.exportProject()（.pdraw 的 p/f/tex 等粒子与
// 函数对象字段都在那里写）。本文件的 serializeProjectDoc 只写 {v, effects, timeline,
// textures, meshes} 五段——它是**格式层的最小序列化，供往返测试用**，不是存盘入口；
// 用它的输出存盘会把粒子/轨道/函数对象/贴图数据全部丢掉。
//
// 硬规则（AGENT.md §2.2 共识 11、§7.3）：
// - 新格式从 v19 起（effects/layers 模型）。
// - **旧工程一律拒绝，不做迁移**：v<19 报 version-too-old，v>19 报 version-too-new。
//   两者都给结构化原因（code/version/required），UI 必须把版本号如实显示给用户。
// - 序列化必须**确定性**：同一份数据两次写出的字节完全一致（键序固定、数组序保留），
//   否则「存读往返逐位一致」无法验证，版本控制里也会出现假 diff。

import { PROJECT_VERSION, normalizeProject } from '../effects/effect-model.js';

export { PROJECT_VERSION };

// 判定一个已 JSON.parse 的对象能不能当 v19 工程读。
// 返回 { ok:true, version } 或 { ok:false, code, version?, required, reason }
export function checkProjectVersion(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'not-a-project', required: PROJECT_VERSION, reason: '顶层不是对象' };
  }
  const v = Number(raw.v);
  if (!Number.isFinite(v)) {
    return { ok: false, code: 'no-version', required: PROJECT_VERSION, reason: '缺少版本号字段 v' };
  }
  if (v < PROJECT_VERSION) {
    return { ok: false, code: 'version-too-old', version: v, required: PROJECT_VERSION, reason: '工程版本过旧' };
  }
  if (v > PROJECT_VERSION) {
    return { ok: false, code: 'version-too-new', version: v, required: PROJECT_VERSION, reason: '工程由更新版本的编辑器创建' };
  }
  return { ok: true, version: v };
}

// 读：闸门 + 归一化。失败时**不返回半成品**（不部分应用、不补缺省假装能读）。
export function parseProjectDoc(raw) {
  const gate = checkProjectVersion(raw);
  if (!gate.ok) return gate;
  return { ok: true, version: gate.version, project: normalizeProject(raw) };
}

// 写：归一化 + 版本号。返回可直接 JSON.stringify 的普通对象。
export function serializeProjectDoc(project) {
  const p = normalizeProject(project);
  return {
    v: PROJECT_VERSION,
    effects: p.effects,
    timeline: p.timeline,
    textures: p.textures,
    meshes: p.meshes,
  };
}

// 确定性序列化：键按字典序输出，数组顺序原样保留。
// 用于「逐位一致」断言与需要稳定 diff 的场景（工程另存、效果包指纹）。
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
