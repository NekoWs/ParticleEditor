// 网格资产**注册表**：资产住在 `state.meshAssets` 里，随 `.pdraw` 一起存。
//
// 为什么和 `mesh-assets.js`（解析/量化/边表）分开：
// 那个模块要能被 `object-eval` 那条纯逻辑链引用（它已经在用 constants，但**不能**碰 DOM）。
// 把「读 state」的部分单独放这里，解析与量化就永远是可裸测的纯函数。
//
// 资产在文件里存的是**量化后的整数坐标 + 包围盒**（`data`），内存里另挂一份 `geo` 缓存；
// 读档后第一次求值时才还原（`assetGeometry`），所以打开一个带大模型的工程不会卡在读文件上。

import { state } from './constants.js';
import {
  makeMeshAsset, assetGeometry, meshStats, parseObj, parseObjVertexOnly, dequantizeMesh,
} from './mesh-assets.js';

/** 资产列表（就地初始化，避免调用方拿到 undefined） */
export function listMeshAssets() {
  if (!Array.isArray(state.meshAssets)) state.meshAssets = [];
  return state.meshAssets;
}

export function findMeshAsset(id) {
  if (id == null) return null;
  return listMeshAssets().find(a => a && a.id === id) || null;
}

/** 加一个资产（几何已就绪） */
export function addMeshAsset(name, geo, opts = {}) {
  const asset = makeMeshAsset(name, geo, opts);
  listMeshAssets().push(asset);
  return asset;
}

/**
 * 直接登记一条**已序列化**的资产（量化数据在手、没有几何）。
 * 库条目插入时走这里：条目里存的就是量化数据，没必要先造一份几何再覆盖。
 * @param {object} row {id, name, source, vertices, triangles, vo, data}
 * @param {{id?:string}} [opts] `id` 用于冲突时另起一个 id
 */
export function addSerializedMeshAsset(row, opts = {}) {
  const id = String(opts.id || row.id);
  const asset = {
    id,
    name: String(row.name || id).slice(0, 64),
    source: row.source || 'lib',
    vertices: Number(row.vertices) || (row.data && row.data.count) || 0,
    triangles: Number(row.triangles) || 0,
    vertexOnly: row.vo === 1,
    data: row.data,
    geo: null,
  };
  listMeshAssets().push(asset);
  return asset;
}

/**
 * 导入一段 `.obj` 文本并登记成资产。
 * @returns {{ok:boolean, asset?:object, reason?:string, vertexOnly?:boolean}}
 */
export function importObjAsset(text, name, opts = {}) {
  const r = parseObj(text);
  if (r.ok) {
    const asset = addMeshAsset(name || 'model.obj', r.geo, { source: 'obj', ...opts });
    return { ok: true, asset };
  }
  // 只有顶点没有面的文件（点集扫描件那类）：仍然收下，但采样只能走「顶点」
  const vg = parseObjVertexOnly(text);
  if (vg) {
    const asset = addMeshAsset(name || 'points.obj', vg, { source: 'obj', vertexOnly: true, ...opts });
    return { ok: true, asset, vertexOnly: true };
  }
  return { ok: false, reason: r.reason || '解析失败' };
}

/**
 * 删资产，并把引用它的物体**明确标记**为悬空。
 * 不悄悄改物体的 `params.primitive`：那会让用户以为「删个资产把我的形状换了」，
 * 而是让物体自己报「网格资产不存在」（面板能看到、能改）。
 */
export function removeMeshAsset(id) {
  const list = listMeshAssets();
  const i = list.findIndex(a => a && a.id === id);
  if (i < 0) return false;
  list.splice(i, 1);
  return true;
}

export function renameMeshAsset(id, name) {
  const a = findMeshAsset(id);
  if (!a) return false;
  a.name = String(name || '').slice(0, 64) || a.name;
  return true;
}

/** 序列化：只写量化数据与元信息，不写内存缓存 */
export function serializeMeshAssets() {
  return listMeshAssets().map(a => ({
    id: a.id,
    name: a.name,
    source: a.source || 'obj',
    vertices: a.vertices,
    triangles: a.triangles,
    ...(a.vertexOnly ? { vo: 1 } : {}),
    data: a.data,
  }));
}

/** 读档：整表替换（原地清空，别换数组对象——外部可能持有引用） */
export function loadMeshAssets(rows) {
  const list = listMeshAssets();
  list.length = 0;
  if (!Array.isArray(rows)) return { loaded: 0, skipped: 0 };
  let skipped = 0;
  for (const r of rows) {
    if (!r || !r.id || !r.data || !Array.isArray(r.data.q) || !r.data.count) { skipped++; continue; }
    // 先不还原几何：`geo` 留空，等第一次求值再算（大模型读档不该卡住 UI）
    list.push({
      id: String(r.id),
      name: String(r.name || r.id).slice(0, 64),
      source: r.source || 'obj',
      vertices: Number(r.vertices) || r.data.count,
      triangles: Number(r.triangles) || Math.floor((r.data.idx || []).length / 3),
      vertexOnly: r.vo === 1,
      data: r.data,
      geo: null,
    });
  }
  return { loaded: list.length, skipped };
}

/** 把「对象里存的」与「文件里读的」统一成同一种资产形状，供 io 与测试用 */
export function meshAssetGeometryOf(asset) { return assetGeometry(asset); }
export function meshAssetStatsOf(geo) { return meshStats(geo); }
export { dequantizeMesh, assetGeometry, parseObj, parseObjVertexOnly };
