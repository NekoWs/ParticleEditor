// 物体模型：层级、查询、增删改。
//
// 粒子不再是对象，物体才是（设计依据 docs/editor-v18-design.md §4.2）。
// 本模块只负责「物体是什么、谁是谁的父级」，不含求值、不含渲染、不含撤销；
// 所有写操作返回改动前后的值，交给命令层（state/commands.js）包装成可撤销命令。
//
// 两条刻意的约束：
// 1) 存储可注入：默认是模块内单例，编辑器运行时把自己那份 state.objects 接进来。
//    与 core/constants.js 的 state 解耦，是因为 constants.js 会连带拉起 Three.js，
//    而物体模型必须能在 Node 下独立测试。
// 2) store.objects 数组**绝不整体替换**（只 in-place 增删）：外部持有者拿到的
//    数组引用必须一直有效，否则会出现「面板读旧数组、模型写新数组」的幽灵 bug。

import { getObjectType, hasObjectType, normalizeParams, validateParams } from './object-registry.js';

// 物体形态（§4.2）。source / sampling / emitters / behaviors / graph 后续阶段填充，
// 这里先给完整骨架，避免后面加字段时到处漏默认值。
export function blankObject(id, type, params, name) {
  return {
    id,
    type,
    name: name || '',
    visible: true,
    locked: false,
    parent: null,
    instanceOf: null,
    overrides: {},
    transform: {
      pos: [0, 0, 0],
      rot: [0, 0, 0],
      scl: [1, 1, 1],
      spinSpace: 'local',
      rotSpace: 'local',
      billboard: true,
    },
    params: params || {},
    // jitter = 1：均匀铺满整个三角形（**默认必须是 1**）。
    // jitter < 1 会把重心坐标朝重心收缩，每个三角形只覆盖中间一小块：
    // 立方体每张面只有两个三角形，于是面上只剩两团中央色块 —— 用户看到的
    // 「完全不像立方体」就是这个。jitter 仍然是可调的风格开关（见 §4.5 采样）。
    sampling: { method: 'surface', density: 8, seed: 0, jitter: 0 },
    // 外观：**物体自己**的粒子长什么样（颜色/大小/自发光/光照/寿命）。
    // 为什么放在物体上而不是只留给图的输出节点：不建图就没法设颜色的话，
    // 「导入一个模型、铺成青色棱线」这种最基本的诉求都表达不了（示例重做时撞上的）。
    // 图存在时输出节点上的同名参数**覆盖**这里（图是核心，物体字段是默认值）。
    look: {
      color: [1, 1, 1, 1],
      scale: 1,
      glow: false,
      light: 0,
      life: -1,
    },
    // emitter: null = 用采样铺点（几何源）；对象 = 改用「发射器 + 行为」生成（§4.2、Phase 1）。
    // behaviors 只在 emitter 模式下有意义。放在物体顶层而不是 params 里：
    // 它们是**结构**（谁来产生粒子），不是几何参数。
    emitter: null,
    behaviors: [],
    graph: { nodes: [], edges: [], output: null },
    // 可编辑网格（§7.1.3）：**一旦进入编辑模式动过顶点**，物体的几何就由这份网格决定，
    // 原来的图元参数退为只读（与 Blender 里「立方体就是一个网格」一致）。
    // 放在物体顶层而不是 `params` 里：`validateParams` 会把 `params` 里不认识的键当错误拒绝。
    // 值为 `null`（还没编辑过）或 `mesh.serializeMesh()` 的量化形式。
    editMesh: null,
  };
}

export function newObjectStore() {
  return {
    objects: [],
    byId: new Map(),
    nameSeq: 1,
  };
}

let store = newObjectStore();

export function setObjectStore(next) {
  if (!next || !Array.isArray(next.objects) || !(next.byId instanceof Map)) {
    throw new TypeError('setObjectStore 需要一个 newObjectStore() 创建的对象');
  }
  store = next;
}

export function getObjectStore() { return store; }

// 物体在轨道系统里的属主 id：'o:<objId>'（与组 g: / 函数对象 f: / 摄像机 c: / 文字 t: 同族）。
// 前缀的真源在 object-registry.js 的 trackPrefixFor，这里只做拼接。
export function objectTrackId(id) {
  return 'o:' + id;
}

// 索引重建。所有会改动 store 的路径结束时都要调一次。
function reindex() {
  if (!store.byId) store.byId = new Map();
  store.byId.clear();
  for (const o of store.objects) store.byId.set(o.id, o);
}

// 索引可能因外部直接改写 store 而失真（例如没走过 setObjectStore 就直接用），
// 读取前自检并自愈——让这个模块在 Node / 独立加载下也能直接工作。
function ensureIndex() {
  if (!store.byId || store.byId.size !== store.objects.length) reindex();
}

export function getObject(id) {
  ensureIndex();
  return store.byId.get(id) || null;
}

export function listObjects() { return store.objects; }

export function objectCount() { return store.objects.length; }

// 未占用的物体 id：o1、o2……（与旧 nextFunctionId 同风格的短 id）
export function nextObjectId() {
  let n = 1;
  while (store.byId.has('o' + n)) n++;
  return 'o' + n;
}

// 默认名的元数据：只给出 i18n 键与序号，由 UI 本地化。
// 不在这里拼字符串，也不依赖 i18n（本模块要能在 Node 下裸测）。
export function nextObjectNameMeta() {
  const seq = store.nameSeq++;
  return { key: 'obj.defaultName', seq };
}

// 显示名：有自定义名就用它；否则交给调用方的翻译函数（没有就退化成 id）
export function objectDisplayName(obj, translate) {
  if (!obj) return '';
  if (obj.name) return obj.name;
  const meta = obj.nameMeta || { key: 'obj.defaultName', seq: 1 };
  if (typeof translate === 'function') return translate(meta.key, meta.seq);
  if (meta.key === 'obj.defaultName') return 'Object ' + meta.seq;
  return meta.key + meta.seq;
}

/**
 * 新建物体。
 * @param {string} type 注册表里的类型 id
 * @param {object} [opts] { params, name, parent, id, pos }
 * @returns {object} 新物体（已进 store）
 * @throws 类型未注册 / 参数非法 / id 冲突 / 父级不存在
 */
export function createObject(type, opts = {}) {
  ensureIndex();
  if (!hasObjectType(type)) throw new Error(`未注册的物体类型: ${type}`);
  const desc = getObjectType(type);
  // 先校验**原始**参数再归一化：图元名决定合法键集，归一化会把它默认成 box，
  // 那一来球体的 radius 就会被误判成「未知参数」。
  const errs = validateParams(type, opts.params || {});
  if (errs.length) throw new Error(`物体参数非法: ${[...new Set(errs)].join('; ')}`);
  const params = normalizeParams(type, opts.params);

  if (opts.parent != null && !store.byId.has(opts.parent)) {
    throw new Error(`父物体不存在: ${opts.parent}`);
  }
  const id = opts.id == null ? nextObjectId() : opts.id;
  if (store.byId.has(id)) throw new Error(`物体 id 已存在: ${id}`);

  const obj = blankObject(id, type, params, opts.name);
  if (!opts.name) obj.nameMeta = nextObjectNameMeta();
  obj.parent = opts.parent || null;
  if (Array.isArray(opts.pos)) obj.transform.pos = opts.pos.slice(0, 3);
  if (opts.emitter) obj.emitter = deepCopy(opts.emitter);
  if (Array.isArray(opts.behaviors)) obj.behaviors = deepCopy(opts.behaviors);
  // 无变换的物体（采样器之外的纯资产）没有 transform 段
  if (desc.transform === false) obj.transform = null;

  store.objects.push(obj);
  store.byId.set(id, obj);
  return obj;
}

// 连带删除整棵子树。返回被删掉的物体数组（供上层清轨道、清图引用）。
export function removeObject(id) {
  ensureIndex();
  if (!store.byId.has(id)) return [];
  const doomed = new Set([id, ...descendantsOf(id).map(o => o.id)]);
  const removed = [];
  for (let i = store.objects.length - 1; i >= 0; i--) {
    if (doomed.has(store.objects[i].id)) removed.unshift(store.objects.splice(i, 1)[0]);
  }
  reindex();
  return removed;
}

export function renameObject(id, name) {
  const obj = getObject(id);
  if (!obj) return null;
  const before = { name: obj.name, nameMeta: obj.nameMeta };
  obj.name = name || '';
  if (obj.name) delete obj.nameMeta;
  else if (!obj.nameMeta) obj.nameMeta = nextObjectNameMeta();
  return { obj, before, after: { name: obj.name, nameMeta: obj.nameMeta } };
}

export function setObjectVisible(id, visible) {
  const obj = getObject(id);
  if (!obj) return null;
  const before = obj.visible;
  obj.visible = !!visible;
  return { obj, prop: 'visible', before, after: obj.visible };
}

export function setObjectLocked(id, locked) {
  const obj = getObject(id);
  if (!obj) return null;
  const before = obj.locked;
  obj.locked = !!locked;
  return { obj, prop: 'locked', before, after: obj.locked };
}

// target 是否在 id 的子树里（含自身）
export function isAncestor(id, targetId) {
  if (id === targetId) return true;
  const seen = new Set();
  let cur = getObject(targetId);
  while (cur && cur.parent != null) {
    if (seen.has(cur.id)) break; // 数据已损坏时不要死循环
    seen.add(cur.id);
    if (cur.parent === id) return true;
    cur = getObject(cur.parent);
  }
  return false;
}

/**
 * 改父级。拒绝自环与成环（新父级不能是自己的后代）。
 * @returns {{obj:object, before:string|null, after:string|null}|null}
 */
export function setObjectParent(id, parentId) {
  ensureIndex();
  const obj = getObject(id);
  if (!obj) return null;
  if (parentId === id) throw new Error('物体不能作为自己的父级');
  if (parentId != null) {
    if (!store.byId.has(parentId)) throw new Error(`父物体不存在: ${parentId}`);
    if (isAncestor(id, parentId)) throw new Error('父子关系成环');
  }
  const before = obj.parent;
  obj.parent = parentId || null;
  return { obj, before, after: obj.parent };
}

export function parentOf(id) {
  const obj = getObject(id);
  return obj && obj.parent != null ? getObject(obj.parent) : null;
}

export function childrenOf(id) {
  return store.objects.filter(o => o.parent === id);
}

// 深度优先的整棵子树（不含自身），父级先于子级。
export function descendantsOf(id) {
  ensureIndex();
  const out = [];
  const walk = (pid) => {
    for (const o of store.objects) {
      if (o.parent === pid) { out.push(o); walk(o.id); }
    }
  };
  walk(id);
  return out;
}

// 祖先链（不含自身），由近到远。
export function ancestorsOf(id) {
  const out = [];
  const seen = new Set([id]);
  let cur = parentOf(id);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.push(cur);
    cur = parentOf(cur.id);
  }
  return out;
}

// 顶层物体（无父级），按 store 顺序。
export function rootObjects() {
  return store.objects.filter(o => o.parent == null);
}

// 由父到子的稳定顺序（导出与求值都要求父级先于子级）。
// 数据损坏（成环/父级缺失）时不抛错，把问题物体放到末尾，避免导出整块失败。
export function objectsInHierarchyOrder() {
  ensureIndex();
  const out = [];
  const seen = new Set();
  const visit = (o) => {
    if (seen.has(o.id)) return;
    seen.add(o.id);
    out.push(o);
    for (const c of childrenOf(o.id)) visit(c);
  };
  for (const o of rootObjects()) visit(o);
  for (const o of store.objects) if (!seen.has(o.id)) out.push(o);
  return out;
}

function deepCopy(v) {
  return v == null ? v : JSON.parse(JSON.stringify(v));
}

/**
 * 复制物体（阵列/克隆的基础）。复制出的是独立副本；
 * 共享定义 + 覆盖参数的那种「实例」走 instanceOf，不在这里。
 */
export function duplicateObject(id, opts = {}) {
  const src = getObject(id);
  if (!src) throw new Error(`物体不存在: ${id}`);
  const copy = createObject(src.type, {
    params: deepCopy(src.params),
    name: opts.name != null ? opts.name : '',
    parent: opts.parent !== undefined ? opts.parent : src.parent,
  });
  copy.visible = src.visible;
  copy.locked = src.locked;
  copy.transform = deepCopy(src.transform);
  copy.sampling = deepCopy(src.sampling);
  copy.emitter = deepCopy(src.emitter);
  copy.behaviors = deepCopy(src.behaviors);
  copy.graph = deepCopy(src.graph);
  // look / meshAsset / pins 也要带上：漏了它们，「复制一个物体」会悄悄丢外观、
  // 丢网格引用、丢手改过的控制点——而那三样都是用户在面板里精心调过的。
  copy.look = deepCopy(src.look);
  if (src.meshAsset) copy.meshAsset = src.meshAsset;
  if (src.pins && src.pins.idx && src.pins.idx.length) copy.pins = deepCopy(src.pins);
  // 可编辑网格也要深拷贝：浅拷贝会让副本与原件共用同一份顶点/面表——
  // 「改副本的顶点，原件跟着变」（与 look/graph/pins 是同一类坑，见上面那条注释）。
  if (src.editMesh) copy.editMesh = deepCopy(src.editMesh);
  copy.instanceOf = src.instanceOf;
  copy.overrides = deepCopy(src.overrides) || {};
  return copy;
}

/**
 * 实例解析（§4.3）：把「定义物体 + 实例覆盖」合并成一份**可求值的视图**。
 *
 * 为什么需要它：实例自己只带位置/名字/可见性这些**每实例**的东西，形状/采样/外观/图
 * 都在定义上。求值、导出、面板显示都要先合并再读——否则实例会以「空参数」被求值
 * （面板显示默认值、导出出一个盒子）。
 *
 * 合并规则：
 *   - 对象型字段（params/look/graph/sampling）**逐键覆盖**，这样覆盖一个半径不会把
 *     定义里其它参数一起抹掉；
 *   - 数组/标量型字段（behaviors/emitter/meshAsset/pins）**整体替换**（数组没法逐键合并）；
 *   - id/name/transform/parent/visible/locked 用实例自己的（这些天然是每实例的）。
 *
 * 定义被删掉时返回原样（面板会显示「定义已丢失」），不抛异常——半个场景不该因为
 * 一个定义没了就打不开。
 */
export function resolveInstance(obj) {
  if (!obj || !obj.instanceOf) return obj;
  const def = getObject(obj.instanceOf);
  if (!def) return obj;
  const ov = obj.overrides || {};
  const merged = { ...def, ...obj, instanceOf: obj.instanceOf, defId: def.id, defName: def.name || '' };
  const OBJ_FIELDS = ['params', 'look', 'sampling', 'graph'];
  // 可编辑网格属于「整体替换」：顶点表没法逐键合并
  const WHOLE_FIELDS = ['behaviors', 'emitter', 'meshAsset', 'pins', 'editMesh'];
  for (const f of OBJ_FIELDS) {
    const a = def[f];
    const b = ov[f];
    if (a == null && b == null) { delete merged[f]; continue; }
    if (a && typeof a === 'object' && !Array.isArray(a)) merged[f] = { ...a, ...(b || {}) };
    else merged[f] = b !== undefined ? b : a;
  }
  for (const f of WHOLE_FIELDS) {
    // 注意不能靠 `{...def, ...obj}` 的覆盖顺序：实例自己的 `behaviors`/`emitter` 有默认值
    // （`[]` / `null`），会**盖掉定义上的值**，于是实例丢了行为、丢了发射器。
    // 这几类字段的语义就是「定义上的，除非 overrides 里明确覆盖」。
    merged[f] = ov[f] !== undefined ? ov[f] : def[f];
  }
  // `overrides` 保留**实例自己的那份**（不要从定义上合并）：
  // 求值层（`evalObject`）与导出层（`estimateObject`）都会各自调一次本函数，
  // 而调用方也可能先把解析结果再传进来——不幂等的话第二次解析会把覆盖吃掉，
  // 于是「实例预览 195 点、导出一算 779 点」这种最难查的分岔就出现了。
  merged.overrides = ov;
  return merged;
}

/** 这个物体是不是实例（用于面板/菜单判断） */
export function isInstance(obj) { return !!(obj && obj.instanceOf); }

/** 实例的定义物体（丢失时返回 null） */
export function instanceDefinition(obj) {
  if (!isInstance(obj)) return null;
  return getObject(obj.instanceOf);
}

// 序列化：按层级顺序输出纯数据。
//
// **必须深拷贝**：撤销快照直接用它；返回引用的话「快照后再改物体」会把快照一起改掉，
// 撤销就会回到改动后的值（踩过：params/sampling/transform/图 都是可变对象）。
export function serializeObjects(nameSeq) {
  return {
    nameSeq: nameSeq != null ? nameSeq : store.nameSeq,
    rows: objectsInHierarchyOrder().map(o => {
      const row = {
        id: o.id,
        type: o.type,
        parent: o.parent,
        visible: o.visible,
        locked: o.locked,
        transform: deepCopy(o.transform),
        params: deepCopy(o.params),
        sampling: deepCopy(o.sampling),
        look: deepCopy(o.look),
        emitter: deepCopy(o.emitter),
        behaviors: deepCopy(o.behaviors),
        graph: deepCopy(o.graph),
        instanceOf: o.instanceOf,
        overrides: deepCopy(o.overrides),
      };
      // 只在有值时才写：网格引用与钉子表都是**可选**字段，写一堆 null 会让文件更长、
      // 也让「这个物体到底有没有钉过点」看不出来。
      if (o.meshAsset) row.meshAsset = o.meshAsset;
      if (o.pins && o.pins.idx && o.pins.idx.length) row.pins = deepCopy(o.pins);
      if (o.editMesh) row.editMesh = deepCopy(o.editMesh);
      if (o.name) row.name = o.name;
      else if (o.nameMeta) row.nameMeta = { ...o.nameMeta };
      return row;
    }),
  };
}

/**
 * 反序列化：把当前 store **原地**重建（不替换 store 对象，外部引用继续有效）。
 * 未注册的类型跳过并记进 skipped；父级缺失时挂到顶层而不是整块失败。
 * @returns {{skipped:string[]}} skipped = 被跳过的物体 id
 */
export function loadObjects(payload) {
  const rows = Array.isArray(payload) ? payload : (payload && payload.rows) || [];
  const nameSeq = Array.isArray(payload) ? 1 : (payload && payload.nameSeq) || 1;

  store.objects.length = 0;
  store.byId.clear();
  store.nameSeq = Math.max(1, nameSeq | 0);

  const skipped = [];
  // 先建无父级的，再建其余：父级还没建出来时不至于整块失败。
  const sorted = [...rows].sort((a, b) => (a && a.parent == null ? 0 : 1) - (b && b.parent == null ? 0 : 1));
  for (const row of sorted) {
    if (!row || !hasObjectType(row.type)) { if (row && row.id) skipped.push(row.id); continue; }
    const obj = createObject(row.type, {
      id: row.id,
      params: row.params,
      name: row.name,
      parent: store.byId.has(row.parent) ? row.parent : null,
    });
    if (!row.name && row.nameMeta) obj.nameMeta = row.nameMeta;
    obj.visible = row.visible !== false;
    obj.locked = !!row.locked;
    const desc = getObjectType(row.type);
    if (row.transform && desc.transform !== false && obj.transform) {
      obj.transform = { ...obj.transform, ...row.transform };
    }
    if (row.sampling) obj.sampling = { ...obj.sampling, ...row.sampling };
    if (row.look) obj.look = { ...obj.look, ...row.look };
    if (row.meshAsset) obj.meshAsset = row.meshAsset;
    if (row.pins) obj.pins = row.pins;
    if (row.editMesh) obj.editMesh = row.editMesh;
    if (row.emitter) obj.emitter = row.emitter;
    if (Array.isArray(row.behaviors)) obj.behaviors = row.behaviors;
    if (row.graph) obj.graph = row.graph;
    obj.instanceOf = row.instanceOf != null ? row.instanceOf : null;
    obj.overrides = row.overrides || {};
  }
  return { skipped };
}

// 仅测试用：清空当前 store。
export function _clearObjects() {
  store.objects.length = 0;
  store.byId.clear();
  store.nameSeq = 1;
}
