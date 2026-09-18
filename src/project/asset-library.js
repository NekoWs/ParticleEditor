// 资产库：把物体打包成可跨工程复用的库条目（id + semver + 依赖声明；内容内嵌或外链；校验失败给具体原因、不悄悄降低标准）。
// 注意：物体模型已从界面摘除，本模块当前无 UI 入口——效果线的分发走效果包 .pdpack（effects/effect-pack.js），改动这里前先确认调用方现状。

// 库文件版本。**字段含义变化就必须改它**（加可选字段 = 次版本，改字段含义 = 主版本）。
export const LIB_VERSION = 1;

// semver 子集：只支持 1.2.3 三段式与 ^/~/*——支持太多语法只会让「为什么不满足」难解释。

/** 把 `1.2.3` 拆成 {major,minor,patch}；非法返回 null（不抛异常，调用方要能报错） */
export function parseVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v == null ? '' : v).trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

export function formatVersion(parsed) {
  return `${parsed.major}.${parsed.minor}.${parsed.patch}`;
}

/** 版本比较：a>b 返回 1，a<b 返回 -1，相等 0；非法版本抛错（调用方已在读入时校验过） */
export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) throw new Error(`非法版本号: ${!pa ? a : b}`);
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  return 0;
}

/**
 * `version` 是否满足 `range`。
 * 支持：`*`（任意）、`1.2.3`（完全相同）、`^1.2.3`（同主版本、且 ≥）、`~1.2.3`（同主次、且 ≥）。
 * 其他写法**明确报错**而不是当成满足——悄悄当成满足会让依赖检查形同虚设。
 */
export function satisfies(version, range) {
  const r = String(range == null ? '*' : range).trim();
  // 先检查 version：`*` 也不能把「abc」这种非法版本当成满足——
  // 依赖检查若能被一个坏版本号糊弄过去，它就白写了。
  const pv = parseVersion(version);
  if (!pv) return false;
  if (r === '' || r === '*') return true;
  if (r.startsWith('^')) {
    const pr = parseVersion(r.slice(1));
    if (!pr) throw new Error(`非法的版本范围: ${range}`);
    return pv.major === pr.major && compareVersions(version, formatVersion(pr)) >= 0;
  }
  if (r.startsWith('~')) {
    const pr = parseVersion(r.slice(1));
    if (!pr) throw new Error(`非法的版本范围: ${range}`);
    return pv.major === pr.major && pv.minor === pr.minor && compareVersions(version, formatVersion(pr)) >= 0;
  }
  const pr = parseVersion(r);
  if (!pr) throw new Error(`非法的版本范围: ${range}（支持 * / 1.2.3 / ^1.2.3 / ~1.2.3）`);
  return compareVersions(version, r) === 0;
}

/** 条目 id：只允许字母数字点划线与下划线（它要进文件名与键，别让用户写出奇怪的东西） */
export function isValidItemId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(id);
}

export function emptyLibrary(name = '资产库', author = '') {
  return { v: LIB_VERSION, name: String(name || '资产库').slice(0, 64), author: String(author || '').slice(0, 64), items: [] };
}

/**
 * 由物体的写出记录造一个库条目。
 *
 * @param {object} row `serializeObjects()` 里的一行（物体的完整描述）
 * @param {{id?:string, version?:string, name?:string, meshes?:object[],
 *          dependencies?:object[], notes?:string}} [meta]
 * @returns {{ok:boolean, item?:object, reason?:string}}
 */
export function makeLibraryItem(row, meta = {}) {
  if (!row || !row.id || !row.type) return { ok: false, reason: '物体数据不完整（缺 id/type）' };
  const name = String(meta.name || row.name || row.id).slice(0, 64);
  const id = meta.id || slugifyId(name) || slugifyId(row.id);
  if (!isValidItemId(id)) return { ok: false, reason: `条目 id 非法: ${id}（只允许字母数字 . _ -）` };
  const version = meta.version || '1.0.0';
  if (!parseVersion(version)) return { ok: false, reason: `版本号非法: ${version}（要 1.2.3 这种三段式）` };
  // 库条目**自己带全**：父级不跟着走（否则插进别的工程会指向不存在的父级）
  const obj = { ...row };
  delete obj.parent;
  // 节点 id 在导入时要重新编号（两条条目里都可能有 n1），导出时保留原样并由插入方处理
  return {
    ok: true,
    item: {
      id,
      version,
      kind: meta.kind || 'object',
      name,
      obj,
      // 依赖的网格资产**内容随条目走**（取整后的数据），这样条目自己带全
      meshes: Array.isArray(meta.meshes) ? meta.meshes : [],
      requires: Array.isArray(meta.dependencies) ? meta.dependencies : [],
      ...(meta.notes ? { notes: String(meta.notes).slice(0, 300) } : {}),
    },
  };
}

/** 名字 → id（中文名会变成空，由调用方补一个默认 id） */
export function slugifyId(name) {
  const s = String(name || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return s.slice(0, 64);
}

/**
 * 读入并检查库文件。
 * @param {string|object} raw
 * @returns {{ok:boolean, lib?:object, reason?:string}}
 */
export function parseLibrary(raw) {
  let data = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch (e) {
      return { ok: false, reason: '不是合法的 JSON：' + (e && e.message ? e.message : '') };
    }
  }
  if (!data || typeof data !== 'object') return { ok: false, reason: '库文件内容不是对象' };
  const v = Number(data.v);
  if (!Number.isFinite(v) || v < 1) return { ok: false, reason: `缺少或非法的库版本 v=${data.v}` };
  if (v > LIB_VERSION) {
    return { ok: false, reason: `这个库文件是更新的版本（v${v}，本编辑器只认到 v${LIB_VERSION}）` };
  }
  if (!Array.isArray(data.items)) return { ok: false, reason: '缺少 items 数组' };
  const items = [];
  const seen = new Set();
  for (let i = 0; i < data.items.length; i++) {
    const it = data.items[i];
    const at = `第 ${i + 1} 个条目`;
    if (!it || typeof it !== 'object') return { ok: false, reason: `${at}不是对象` };
    if (!isValidItemId(it.id)) return { ok: false, reason: `${at}的 id 非法: ${it.id}` };
    if (!parseVersion(it.version)) return { ok: false, reason: `${at}（${it.id}）的版本号非法: ${it.version}` };
    if (!it.obj || typeof it.obj !== 'object' || !it.obj.type) return { ok: false, reason: `${at}（${it.id}）缺少物体数据` };
    const key = it.id + '@' + it.version;
    if (seen.has(key)) return { ok: false, reason: `重复条目: ${key}` };
    seen.add(key);
    let requires = [];
    if (it.requires != null) {
      if (!Array.isArray(it.requires)) return { ok: false, reason: `${at}（${it.id}）的 requires 不是数组` };
      for (const req of it.requires) {
        if (!req || !isValidItemId(req.id)) return { ok: false, reason: `${at}的依赖 id 非法: ${req && req.id}` };
        try {
          // 范围写法在读入时就要报错（不然等到用的时候才发现）
          satisfies('1.0.0', req.version == null ? '*' : req.version);
        } catch (e) {
          return { ok: false, reason: `${at}的依赖范围非法: ${e.message}` };
        }
        requires.push({ id: req.id, version: req.version == null ? '*' : String(req.version) });
      }
    }
    items.push({
      id: it.id,
      version: it.version,
      kind: it.kind || 'object',
      name: String(it.name || it.id).slice(0, 64),
      obj: it.obj,
      meshes: Array.isArray(it.meshes) ? it.meshes : [],
      requires,
      ...(it.notes ? { notes: String(it.notes).slice(0, 300) } : {}),
    });
  }
  return {
    ok: true,
    lib: {
      v,
      name: String(data.name || '资产库').slice(0, 64),
      author: String(data.author || '').slice(0, 64),
      items,
      // 签名块随库走：丢掉它会让「已签名」的库一存盘就变成未签名
      ...(data.sig && data.sig.sig && data.sig.publicKey ? { sig: data.sig } : {}),
    },
  };
}

/** 写出（只写必要字段，读回来的东西与写出去的一致；签名块原样保留，否则一存盘签名就丢） */
export function serializeLibrary(lib) {
  return {
    v: LIB_VERSION,
    name: lib && lib.name ? String(lib.name) : '资产库',
    author: lib && lib.author ? String(lib.author) : '',
    items: ((lib && lib.items) || []).map(it => ({
      id: it.id,
      version: it.version,
      kind: it.kind || 'object',
      name: it.name,
      obj: it.obj,
      ...(it.meshes && it.meshes.length ? { meshes: it.meshes } : {}),
      ...(it.requires && it.requires.length ? { requires: it.requires } : {}),
      ...(it.notes ? { notes: it.notes } : {}),
    })),
    ...(lib && lib.sig ? { sig: lib.sig } : {}),
  };
}

/**
 * 依赖检查：条目声明的依赖在**当前可用的条目**里是否都满足。
 * @param {object} item
 * @param {Map<string,string>|object} available id → version
 * @returns {{ok:boolean, missing:object[], mismatched:object[]}}
 */
export function checkRequirements(item, available) {
  const get = (id) => {
    if (available instanceof Map) return available.get(id);
    return available ? available[id] : undefined;
  };
  const missing = [];
  const mismatched = [];
  for (const req of (item && item.requires) || []) {
    const have = get(req.id);
    if (have == null) { missing.push({ ...req }); continue; }
    let okRange = true;
    try {
      okRange = satisfies(have, req.version);
    } catch { okRange = false; }
    if (!okRange) mismatched.push({ ...req, have });
  }
  return { ok: missing.length === 0 && mismatched.length === 0, missing, mismatched };
}

/**
 * 合并一个库到当前库：**冲突只在 id + 版本都相同**时算「同一个」。
 * 同一个 id 的不同版本都保留（工程可能还在用旧的），并把「有更新」标出来。
 *
 * @returns {{added:object[], updated:object[], same:object[], conflicts:object[]}}
 */
export function mergeLibrary(current, incoming) {
  const out = { added: [], updated: [], same: [], conflicts: [] };
  const list = (current && current.items) || [];
  for (const it of (incoming && incoming.items) || []) {
    const exact = list.find(x => x.id === it.id && x.version === it.version);
    if (exact) { out.same.push({ id: it.id, version: it.version }); continue; }
    const older = list.filter(x => x.id === it.id);
    list.push(it);
    if (older.length) {
      // 已经用过这个 id 的别的版本：可能是升级也可能是降级，交给调用方提示
      const cmp = compareVersions(it.version, older[older.length - 1].version);
      out.updated.push({ id: it.id, version: it.version, from: older[older.length - 1].version, direction: cmp > 0 ? 'up' : 'down' });
    } else {
      out.added.push({ id: it.id, version: it.version });
    }
  }
  return out;
}

/** 库条目一览：给面板/日志用 */
export function libraryIndex(lib) {
  const map = new Map();
  for (const it of (lib && lib.items) || []) map.set(it.id, it.version);
  return map;
}

/** 条目统计：点数与大概体积（面板要能看出「这条资产多大」） */
export function itemStats(item) {
  const obj = (item && item.obj) || {};
  const meshes = (item && item.meshes) || [];
  let meshVerts = 0;
  for (const m of meshes) meshVerts += Number(m.vertices) || 0;
  return {
    kind: item ? item.kind || 'object' : '',
    type: obj.type || '',
    primitive: obj.params && obj.params.primitive ? obj.params.primitive : '',
    hasGraph: !!(obj.graph && obj.graph.nodes && obj.graph.nodes.length),
    hasEmitter: !!obj.emitter,
    meshVerts,
    bytes: JSON.stringify(item || {}).length,
  };
}
