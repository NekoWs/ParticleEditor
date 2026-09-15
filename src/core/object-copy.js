// 复制与阵列（§4.3 实例化的前置）：整棵子树复制，副本与原物体**不共享数据**。
//
// 为什么放在 core 而不是 ui：这里是纯数据搬运 + 命令栈，没有 DOM/渲染依赖，
// 于是能在 Node 下裸测「副本改了、原物体不变」这类最容易悄悄坏掉的断言。
// UI 那一层（刷新面板/结构树/预览）在 `ui/object-actions.js` 里包一圈。
//
// ## 为什么必须深拷贝
//
// 物体的完整描述里带 `graph`/`behaviors`/`pins`/`look` 这些嵌套对象。浅拷贝会让副本与
// 原物体指向**同一份数据**：改一个变两个，而撤销快照是深拷贝——回到的是「被改过的」那一份，
// 用户会觉得撤销坏了（不报错，只是行为不像话）。

import { getObject, serializeObjects } from './objects.js';
import { applyCommand, cmdCreateObject, beginTransaction, endTransaction, abortTransaction } from '../state/commands.js';

/** 物体的全部子孙 id（不含自己） */
export function descendantsOf(id) {
  const seen = new Set([id]);
  const out = [];
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of serializeObjects().rows) {
      if (seen.has(row.id)) continue;
      if (row.parent != null && seen.has(row.parent)) {
        seen.add(row.id);
        out.push(row.id);
        grew = true;
      }
    }
  }
  return out;
}

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/**
 * 复制一个物体（含它的整棵子树）并合成一步可撤销的命令。
 *
 * 与 `objects.js` 的单物体 `duplicateObject` 分工：那个只搬一份数据（不进命令栈，
 * 由 `cmdDuplicateObject` 包一层反演）；这个要处理**子树映射与阵列**，所以自己在事务里发命令。
 *
 * @param {string} id 源物体
 * @param {{count?:number, offset?:number[], nameSuffix?:string}} [opts]
 *        `count` 是阵列份数（钳到 1..64），`offset` 是每份递增的位移
 * @returns {{ok:boolean, created?:object[], reason?:string}}
 */
export function copyObjectSubtree(id, opts = {}) {
  const src = getObject(id);
  if (!src) return { ok: false, reason: '物体不存在' };
  const count = Math.max(1, Math.min(64, opts.count == null ? 1 : opts.count | 0));
  const off = Array.isArray(opts.offset) && opts.offset.length >= 3 ? opts.offset.map(Number) : [1, 0, 0];
  const ordered = [id, ...descendantsOf(id)];
  const rows = serializeObjects().rows.filter(r => ordered.includes(r.id));
  const created = [];
  beginTransaction(count > 1 ? 'object.array' : 'object.duplicate');
  try {
    for (let k = 0; k < count; k++) {
      const map = new Map();
      // 顺序很关键：**先本体、后子孙**（子物体要指向刚建出来的副本父级）
      for (const oldId of ordered) {
        const row = rows.find(r => r.id === oldId);
        if (!row) continue;
        const parent = oldId === id ? (src.parent || null) : (map.get(row.parent) || null);
        const name = row.name
          ? row.name + (count > 1 ? ' ' + (k + 1) : (opts.nameSuffix || ''))
          : undefined;
        const made = applyCommand(cmdCreateObject(row.type, {
          params: clone(row.params) || {},
          parent,
          pos: row.transform && Array.isArray(row.transform.pos) ? row.transform.pos.slice() : [0, 0, 0],
          name,
        }));
        if (!made) continue;
        map.set(oldId, made.id);
        const live = getObject(made.id);
        if (!live) continue;
        if (row.transform) live.transform = clone(row.transform);
        if (row.sampling) live.sampling = clone(row.sampling);
        if (row.look) live.look = clone(row.look);
        if (row.emitter) live.emitter = clone(row.emitter);
        if (row.behaviors) live.behaviors = clone(row.behaviors);
        if (row.graph) live.graph = clone(row.graph);
        if (row.pins) live.pins = clone(row.pins);
        if (row.meshAsset) live.meshAsset = row.meshAsset;
        if (row.editMesh) live.editMesh = clone(row.editMesh);
        live.visible = row.visible !== false;
        live.locked = !!row.locked;
        // 阵列位移只加在**本体**上：子物体跟着父级走，再加一次会翻倍
        if (k > 0 && oldId === id) {
          live.transform.pos = [
            live.transform.pos[0] + off[0] * k,
            live.transform.pos[1] + off[1] * k,
            live.transform.pos[2] + off[2] * k,
          ];
        }
        created.push(live);
      }
    }
  } catch (e) {
    abortTransaction();
    return { ok: false, reason: e && e.message ? e.message : String(e) };
  }
  endTransaction();
  return { ok: true, created };
}
