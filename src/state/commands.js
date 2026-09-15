// 命令式撤销：对象模型的写路径（设计依据 docs/editor-v18-design.md §12）。
//
// 与旧的快照式撤销（state/undo.js）并存：粒子那条线还在用快照，物体这条线用命令。
// 迁移完成前不要互相调用——两套栈混用会让「撤销一步」的粒度变得不可预测。
//
// 三条不变式：
// 1) do 在记录前执行，undo 是它的精确反演；两者都必须能容忍「目标已不存在」。
// 2) 命令只持有引用与差异，绝不持有整份数据（那是快照式的做法，点云规模下不可用）。
// 3) 合并（coalesceWith）只用于连续交互，且合并后的命令必须仍能一步反演。

import {
  createObject, removeObject, getObject, renameObject, setObjectParent,
  setObjectVisible, setObjectLocked, duplicateObject,
} from '../core/objects.js';

const MAX_DEPTH = 200;
const MAX_COALESCE_MS = 600;

export const undoStack = [];
export const redoStack = [];

// —— 与快照栈的排序（§12 迁移期） ——
//
// 两套栈并存，但用户只有一个 Ctrl+Z。所以每条记录都带一个**全局递增的序号**，
// 撤销时谁新就先撤谁、重做时谁旧就先重做（重做的顺序必须与撤销相反）。
// 没有这个序号时，UI 只会去弹快照栈——命令栈里的改动（面板里改形状/外观/采样…）
// 实际上一次都撤不掉，而用户看到的是「撤销弹了别的东西」。
let actionSeq = 0;
export function nextActionSeq() { return ++actionSeq; }
export function currentActionSeq() { return actionSeq; }
export function peekUndoSeq() { return undoStack.length ? undoStack[undoStack.length - 1].seq : -1; }
export function peekRedoSeq() { return redoStack.length ? redoStack[redoStack.length - 1].seq : -1; }
export function stackDepth() { return { undo: undoStack.length, redo: redoStack.length }; }

// 命令执行后通知订阅者（面板/渲染层）。撤销与重做也要通知。
const listeners = new Set();
export function onCommand(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function notify(cmd, phase) {
  for (const fn of listeners) {
    try { fn(cmd, phase); } catch (e) { console.warn('[commands] 订阅者异常:', e); }
  }
}

let lastAt = 0;
let lastCmd = null;

// 是否正在重放（undo/redo 期间不再入栈）
let replaying = false;

export function isReplaying() { return replaying; }

/**
 * 执行并记录一条命令。
 * @param {{name:string, do():any, undo():void, coalesceWith?:function}} cmd
 * @param {{silent?:boolean}} [opts]
 */
export function runCommand(cmd, opts = {}) {
  if (!cmd || typeof cmd.do !== 'function' || typeof cmd.undo !== 'function') {
    throw new TypeError('命令必须有 do() 与 undo()');
  }
  if (typeof cmd.name !== 'string' || !cmd.name) throw new TypeError('命令必须有 name');

  // 先执行：失败就不入栈（避免栈里塞进一条没生效的命令）
  const result = cmd.do();

  if (!replaying && !opts.silent) {
    const now = Date.now();
    const prev = undoStack[undoStack.length - 1];
    const canCoalesce =
      prev && lastCmd === prev && typeof cmd.coalesceWith === 'function' &&
      typeof prev.coalesceWith === 'function' && now - lastAt <= MAX_COALESCE_MS;

    if (canCoalesce) {
      // 让上一条命令吸收本次变化：反演时仍是一步
      const merged = cmd.coalesceWith(prev);
      if (merged) {
        // 合并后的记录沿用 prev 的序号（它代表的还是同一个用户动作）
        if (merged.seq == null) merged.seq = prev.seq;
        undoStack[undoStack.length - 1] = merged;
        lastCmd = merged;
      } else {
        cmd.seq = nextActionSeq();
        undoStack.push(cmd);
        lastCmd = cmd;
      }
    } else {
      cmd.seq = nextActionSeq();
      undoStack.push(cmd);
      lastCmd = cmd;
    }
    if (undoStack.length > MAX_DEPTH) undoStack.shift();
    redoStack.length = 0;
    lastAt = now;
    notify(cmd, 'do');
  }
  return result;
}

// 打断合并窗口：拖动结束、切换选中、开始新交互时调用。
export function breakCoalesce() { lastCmd = null; lastAt = 0; }

export function undo() {
  const cmd = undoStack.pop();
  if (!cmd) return false;
  if (cmd.seq == null) cmd.seq = nextActionSeq();
  replaying = true;
  try {
    cmd.undo();
  } catch (e) {
    // 命令引用的对象可能已被别的操作删掉：跳过而不是让整个撤销栈卡死
    console.warn(`[commands] 撤销 "${cmd.name}" 失败，已跳过:`, e);
  } finally {
    replaying = false;
  }
  redoStack.push(cmd);
  breakCoalesce();
  notify(cmd, 'undo');
  return true;
}

export function redo() {
  const cmd = redoStack.pop();
  if (!cmd) return false;
  replaying = true;
  try {
    cmd.do();
  } catch (e) {
    console.warn(`[commands] 重做 "${cmd.name}" 失败，已跳过:`, e);
  } finally {
    replaying = false;
  }
  undoStack.push(cmd);
  breakCoalesce();
  notify(cmd, 'redo');
  return true;
}

export function canUndo() { return undoStack.length > 0; }
export function canRedo() { return redoStack.length > 0; }
export function clearHistory() {
  undoStack.length = 0;
  redoStack.length = 0;
  breakCoalesce();
}

// —— 事务：把多条命令合成一步 ——
// 连续交互（拖动 gizmo 每帧改一次位置）用它：展开成一个命令组，只占一格栈。
export function beginTransaction(name) {
  if (activeTx) throw new Error('事务不可嵌套');
  activeTx = { name, entries: [] };
}

let activeTx = null;

export function endTransaction() {
  const tx = activeTx;
  activeTx = null;
  if (!tx || tx.entries.length === 0) return null;

  // 只有一条时不必包一层组，但它仍要入栈——直接 return 会让这一步撤销不了。
  const group = tx.entries.length === 1 ? tx.entries[0] : {
    name: tx.name,
    do() { for (const c of tx.entries) c.do(); },
    undo() {
      // 反序反演：后面的命令可能依赖前面的状态
      for (let i = tx.entries.length - 1; i >= 0; i--) tx.entries[i].undo();
    },
  };
  group.seq = nextActionSeq();
  undoStack.push(group);
  if (undoStack.length > MAX_DEPTH) undoStack.shift();
  redoStack.length = 0;
  lastCmd = null;
  notify(group, 'do');
  return group;
}

export function abortTransaction() {
  const tx = activeTx;
  activeTx = null;
  if (!tx) return;
  for (let i = tx.entries.length - 1; i >= 0; i--) {
    try { tx.entries[i].undo(); } catch { /* 已经不在的状态忽略 */ }
  }
}

// runCommand 在事务里改为「只执行 + 收集」，由 endTransaction 统一入栈。
const rawRun = runCommand;

/**
 * 统一的写入口：事务中收集，否则直接入栈。
 * 所有物体命令都走这里，调用方不必关心自己在不在事务里。
 */
export function applyCommand(cmd) {
  if (activeTx) {
    const r = cmd.do();
    activeTx.entries.push(cmd);
    notify(cmd, 'do');
    return r;
  }
  return rawRun(cmd);
}

// —— 通用可逆命令 ——
/**
 * 由「正向 + 反演」两个函数直接造命令。
 * @param {string} name
 * @param {function} forward 返回任意值
 * @param {function} inverse 接收 forward 的返回值
 */
export function reversible(name, forward, inverse) {
  let out;
  return {
    name,
    do() { out = forward(); return out; },
    undo() { inverse(out); },
  };
}

// —— 物体命令 ——
// 每个都返回命令对象，调用方用 applyCommand() 执行。

export function cmdCreateObject(type, opts) {
  let created = null;
  return {
    name: 'object.create',
    do() { created = createObject(type, opts); return created; },
    undo() { if (created) removeObject(created.id); },
  };
}

export function cmdRemoveObject(id) {
  let removed = null;
  let parentId = null;
  return {
    name: 'object.remove',
    do() {
      const o = getObject(id);
      parentId = o ? o.parent : null;
      removed = removeObject(id);
      return removed;
    },
    undo() {
      if (!removed || !removed.length) return;
      // 按原层级顺序重建：父级先于子级（removeObject 已保证顺序）
      for (const row of removed) {
        const dup = createObject(row.type, {
          id: row.id, name: row.name, params: row.params,
          parent: getObject(row.parent) ? row.parent : null,
        });
        // 覆盖回去，保证与删除前逐字段一致。
        // ⚠️ 这是**显式字段清单**：漏一个字段就是「撤销之后那个字段没了」。
        // 加物体级字段时这里必须同步（早先已经漏过 look/meshAsset/pins）。
        Object.assign(dup, {
          visible: row.visible, locked: row.locked, name: row.name,
          nameMeta: row.nameMeta, instanceOf: row.instanceOf, overrides: row.overrides,
          sampling: row.sampling, emitter: row.emitter, behaviors: row.behaviors, graph: row.graph,
          look: row.look, pins: row.pins, meshAsset: row.meshAsset, editMesh: row.editMesh,
        });
        if (row.transform) dup.transform = row.transform;
        // 最后统一修正父级：重建期间父级可能还没到位
        dup.parent = getObject(row.parent) ? row.parent : null;
      }
      // 二次遍历把父级彻底挂对（原顺序可能父子颠倒）
      for (const row of removed) {
        const o = getObject(row.id);
        if (o) o.parent = getObject(row.parent) ? row.parent : null;
      }
      void parentId;
    },
  };
}

export function cmdRenameObject(id, name) {
  let before = null;
  return {
    name: 'object.rename',
    do() {
      const r = renameObject(id, name);
      before = r ? r.before : null;
      return r;
    },
    undo() {
      if (!before) return;
      const o = getObject(id);
      if (!o) return;
      o.name = before.name;
      if (before.nameMeta) o.nameMeta = before.nameMeta;
      else delete o.nameMeta;
    },
  };
}

export function cmdSetParent(id, parentId) {
  let before;
  return {
    name: 'object.parent',
    do() {
      const r = setObjectParent(id, parentId);
      before = r ? r.before : undefined;
      return r;
    },
    undo() {
      if (before === undefined) return;
      const o = getObject(id);
      if (o) o.parent = before;
    },
  };
}

export function cmdSetVisible(id, visible) {
  let before;
  return {
    name: 'object.visible',
    do() {
      const r = setObjectVisible(id, visible);
      before = r ? r.before : undefined;
      return r;
    },
    undo() { if (before !== undefined) { const o = getObject(id); if (o) o.visible = before; } },
  };
}

export function cmdSetLocked(id, locked) {
  let before;
  return {
    name: 'object.locked',
    do() {
      const r = setObjectLocked(id, locked);
      before = r ? r.before : undefined;
      return r;
    },
    undo() { if (before !== undefined) { const o = getObject(id); if (o) o.locked = before; } },
  };
}

// 参数改动：连续拖滑块时合并成一步。
// 合并语义：before 取「本轮第一次改动前」的值，after 取「最近一次改动的值」，
// 这样无论中间改了多少次，撤销都回到起点、重做都到最后一次。
export function cmdSetParams(id, patch, opts = {}) {
  return coalescingCommand('object.params', id, Object.keys(patch), {
    read: () => getObject(id) && getObject(id).params,
    write: (target, values) => { if (target) Object.assign(target, values); },
    values: patch,
    coalesce: opts.coalesce !== false,
  });
}

// 变换改动（gizmo 拖动 / 数值输入）。按字段记录，避免整份 transform 覆盖。
export function cmdSetTransform(id, patch, opts = {}) {
  return coalescingCommand('object.transform', id, Object.keys(patch), {
    read: () => getObject(id) && getObject(id).transform,
    write: (target, values) => {
      if (!target) return;
      for (const [k, v] of Object.entries(values)) target[k] = cloneVal(v);
    },
    values: patch,
    coalesce: opts.coalesce !== false,
  });
}

/**
 * 物体**顶层字段**的字段级可撤销写入（emitter / behaviors / sampling 等）。
 *
 * 与 cmdSetParams 的区别：params 是一袋几何参数，这些是结构字段（回答「谁来产生粒子」）。
 * 字段里存的是对象/数组，所以快照走深拷贝——否则撤销会回到被就地改过的同一份数据。
 *
 * 命令自持两个快照：snapBefore（本轮第一次改动前）与 snapAfter（最近一次要写的值）。
 * 合并就是「起点用更早那条的 before、终点用更晚那条的 after」，连续拖滑块只占一步。
 */
export function cmdSetObjectField(id, patch, opts = {}) {
  const keys = Object.keys(patch);
  const copyOf = (src, from) => {
    const out = {};
    for (const k of keys) out[k] = cloneVal(from[k]);
    return out;
  };
  const cmd = {
    name: opts.name || 'object.field',
    __id: id,
    __keys: [...keys].sort(),
    // 这次写入的「形状」（曲线类型 / 标量 / 数组…）。合并判定用它，见 mergeFieldCmd。
    __shape: fieldShapeOf(patch),
    before: null,
    after: null,
    do() {
      const o = getObject(id);
      if (!o) return null;
      if (!cmd.before) cmd.before = copyOf(keys, o);
      cmd.after = copyOf(keys, patch);
      for (const k of keys) o[k] = cloneVal(cmd.after[k]);
      return o;
    },
    undo() {
      if (!cmd.before) return;
      const o = getObject(id);
      if (!o) return;
      for (const k of keys) o[k] = cloneVal(cmd.before[k]);
    },
  };
  if (opts.coalesce !== false) {
    cmd.coalesceWith = (prev) => mergeFieldCmd(prev, cmd);
  }
  return cmd;
}

// 同类同字段的两条「顶层字段」命令合成一条：before 取 prev、after 取 next。
function mergeFieldCmd(prev, next) {
  if (!prev || prev.name !== next.name || prev.__id !== next.__id) return null;
  if (!Array.isArray(prev.__keys) || prev.__keys.join(',') !== next.__keys.join(',')) return null;
  if (!prev.before) return next;
  // 形状变了就不合并：滑块连拖（同一形状的数值变化）该合成一步，
  // 但「常量 → 关键帧 → 常量」这种**结构变化**必须各占一步。
  // 不这么分的话，用户在曲线上刚调好的关键帧会被后面一次「切回常量」一起吞掉，
  // 撤销一次直接跳回最初的样子（走查 §13.5-9 抓到的）。
  //
  // 比的是显式记下的 `__shape`，不是 `prev.after`：合并的时机是「next.do() 之后、
  // 入栈之前」，那时两个 after 都还在，但一旦命令链更长（prev 本身是合并产物）
  // 就容易读到一个还在变的引用。记一份不可变的形状字符串最稳。
  if (prev.__shape && next.__shape && prev.__shape !== next.__shape) return null;
  const id = next.__id;
  const keys = next.__keys;
  const merged = {
    name: next.name,
    __id: id,
    __keys: keys,
    __shape: next.__shape,
    before: prev.before,
    after: next.after,
    do() {
      const o = getObject(id);
      if (o) for (const k of keys) o[k] = cloneVal(merged.after[k]);
    },
    undo() {
      const o = getObject(id);
      if (o) for (const k of keys) o[k] = cloneVal(merged.before[k]);
    },
  };
  merged.coalesceWith = (p) => mergeFieldCmd(p, merged);
  return merged;
}

// 一份字段值的「形状」签名：足以判断「这还是同一次连续编辑吗」。
// 曲线看**类型**（const/keys/smooth/sine 之间是换了一种东西，不是调了个数，必须各占一步撤销），
// 嵌套对象看内部同名键的形状，其余按标量/数组/null 粗分——不深比内容，否则滑块连拖就再也合并不了。
function fieldShapeOf(patch) {
  const shape = (v) => {
    if (v == null) return 'null';
    if (Array.isArray(v)) return 'array';
    if (typeof v !== 'object') return typeof v;
    const inner = Object.keys(v).sort().map(k => k + ':' + shape(v[k])).join(',');
    return '{' + (v.type ? v.type + '|' : '') + inner + '}';
  };
  const out = {};
  for (const k of Object.keys(patch || {}).sort()) out[k] = shape(patch[k]);
  return JSON.stringify(out);
}

/**
 * 生成一条「字段级、可合并」的命令。
 *
 * 每条命令自己记住两个快照：before（本轮第一次改动前的值）与 after（最近一次要写的值）。
 * 合并就是「起点用更早那条的 before，终点用更晚那条的 after」——
 * 于是无论中间改了多少次，撤销回到起点、重做走到最后一次。
 *
 * keys 限定这条命令只碰哪些字段：key 集不同就不合并，免得把两次无关改动揉成一步。
 */
function coalescingCommand(name, id, keys, io) {
  const sorted = [...keys].sort();
  const snap = (from) => {
    const out = {};
    for (const k of keys) out[k] = cloneVal(from[k]);
    return out;
  };
  const apply = (values) => io.write(io.read(), values);
  const cmd = {
    name,
    __id: id,
    __keys: sorted,
    __io: io,
    before: null,
    after: null,
    do() {
      const target = io.read();
      if (!target) return null;
      if (!cmd.before) cmd.before = snap(target);
      cmd.after = snap(io.values);
      io.write(target, cmd.after);
      return target;
    },
    undo() {
      if (!cmd.before) return;
      apply(cmd.before);
    },
  };
  if (io.coalesce) {
    cmd.coalesceWith = (prev) => mergeFieldCommand(prev, cmd, name, id);
  }
  return cmd;
}

// 同类同字段的两条命令 → 一条：before 取 prev 的，after 取 next 的。
function mergeFieldCommand(prev, next, name, id) {
  if (!prev || prev.name !== name || prev.__id !== id) return null;
  if (!Array.isArray(prev.__keys) || prev.__keys.join(',') !== next.__keys.join(',')) return null;
  if (!prev.before) return next;
  const io = next.__io;
  if (!io) return null;
  const start = prev.before;
  const end = next.after || readCurrent(io, next.__keys);
  const merged = {
    name,
    __id: id,
    __keys: next.__keys,
    __io: io,
    before: start,
    after: end,
    do() { io.write(io.read(), merged.after); },
    undo() { io.write(io.read(), merged.before); },
  };
  merged.coalesceWith = (p) => mergeFieldCommand(p, merged, name, id);
  return merged;
}

function readCurrent(io, keys) {
  const target = io.read();
  if (!target) return null;
  const out = {};
  for (const k of keys) out[k] = cloneVal(target[k]);
  return out;
}

// 参数改动：连续拖滑块时合并成一步。

// 深拷贝。**必须是深拷贝**：命令的 before/after 快照与对象树共享同一批嵌套对象时，
// `do()` 往对象上写新值会连带改掉快照，undo 就「恢复」成了刚写入的值。
// 真实踩坑：`emitter.scale` 从 1 变成曲线、再切回常量，撤销一次却回到 `1`——
// 因为 before 里那个 `{...scale: 曲线}` 的 scale 与被改的 scale 是同一个对象。
// 这里的数据全是纯 JSON（emitter/behaviors/params/transform），没有函数与原型，structuredClone 够用。
function cloneVal(v) {
  if (v == null || typeof v !== 'object') return v;
  if (typeof structuredClone === 'function') {
    try { return structuredClone(v); } catch { /* 含不可克隆值时退到 JSON */ }
  }
  try { return JSON.parse(JSON.stringify(v)); } catch { return v; }
}

export function cmdDuplicateObject(id, opts = {}) {
  let copy = null;
  return {
    name: 'object.duplicate',
    do() { copy = duplicateObject(id, opts); return copy; },
    undo() { if (copy) removeObject(copy.id); },
  };
}

// —— 旧快照式撤销的适配垫片 ——
// 迁移期用：把「先拍快照、失败再恢复」的老写法包装成一条命令。
// 注意快照由调用方提供（本模块不依赖 state/undo.js，避免循环依赖）。
export function cmdFromSnapshot(name, capture, restore) {
  let before = null;
  return {
    name,
    do() { before = capture(); return before; },
    undo() { if (before) restore(before); },
  };
}
