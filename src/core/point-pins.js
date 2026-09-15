// 手动钉住的点（编辑模式 G/R/S 的落点，设计依据 docs/editor-v18-design.md §7.1）。
//
// ## 为什么需要它
//
// 粒子是**求值产物**（D2）：物体的点由图/采样现算出来，没有一个可以就地改的坐标数组。
// 所以在编辑模式里挪一个点，必须把「第 k 个点应该在哪」记在某处，否则改动无处存放。
//
// ## 为什么这样存
//
// - **稀疏**：只存被手改过的点。表的大小与「改了几个点」成正比，与总点数无关——
//   这是它和「烘焙点云」的根本区别（烘焙 5 万点是几百 KB，改 10 个点是 10 条记录）。
// - **按序号**：采样是确定性的（同样的参数 + 种子必然产出同一串点），所以序号是稳定标识，
//   不需要额外的 id 分配与迁移。
// - **物体级数据**：它和 `transform` 一样是「用户写进去的资料」，不是图的节点。
//   于是**任何**产生点的路径（图 / 采样 / 程序化采样）都能在后面套一层同样的覆盖，
//   不必给每条路径各发明一套「编辑模式」。
//
// ## 格式
//
// `{ idx: number[], pos: number[] }`，`pos` 是扁平的 xyz（每个 idx 三个数）。
// 扁平数组是为了 `.pdraw` 里的 JSON 紧凑，也便于直接生成程序里的 `const` 数组。
//
// 本模块是纯数据操作：不碰 DOM、不碰图、不碰渲染，可在 Node 下裸测。

/** 空表。**始终返回新对象**：调用方把它写进物体，共享引用会让撤销快照失效。 */
export function emptyPins() { return { idx: [], pos: [] }; }

/** 归一化任意来源的钉子表（存档读入 / 参数面板写入都要过这一道） */
export function coercePins(raw) {
  if (!raw || typeof raw !== 'object') return emptyPins();
  const idx = Array.isArray(raw.idx) ? raw.idx : [];
  const pos = Array.isArray(raw.pos) ? raw.pos : [];
  const outIdx = [];
  const outPos = [];
  const seen = new Set();
  for (let k = 0; k < idx.length; k++) {
    const i = Math.trunc(Number(idx[k]));
    if (!Number.isFinite(i) || i < 0 || seen.has(i)) continue;
    // 每个钉子必须有三个有限分量；缺一个就整条丢弃（宁可少一个钉子，也不要 NaN 位置）
    const x = Number(pos[k * 3]), y = Number(pos[k * 3 + 1]), z = Number(pos[k * 3 + 2]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    seen.add(i);
    outIdx.push(i);
    outPos.push(x, y, z);
  }
  return { idx: outIdx, pos: outPos };
}

/** 钉子数量 */
export function pinCount(pins) {
  const p = coercePins(pins);
  return p.idx.length;
}

export function hasPins(pins) { return pinCount(pins) > 0; }

/** 取第 i 个点的钉子（没有则 null），返回 `[x, y, z]` */
export function pinAt(pins, i) {
  const p = coercePins(pins);
  const k = p.idx.indexOf(i | 0);
  if (k < 0) return null;
  return [p.pos[k * 3], p.pos[k * 3 + 1], p.pos[k * 3 + 2]];
}

/**
 * 写入/覆盖一批钉子。`entries` 是 `[[i, [x,y,z]], …]`。
 * 返回**新表**（不改入参）：撤销快照与预览签名都依赖「表没被就地改过」。
 */
export function setPins(pins, entries) {
  const map = new Map();
  const p = coercePins(pins);
  for (let k = 0; k < p.idx.length; k++) {
    map.set(p.idx[k], [p.pos[k * 3], p.pos[k * 3 + 1], p.pos[k * 3 + 2]]);
  }
  for (const [i, pos] of entries || []) {
    const k = Math.trunc(Number(i));
    if (!Number.isFinite(k) || k < 0) continue;
    const x = Number(pos && pos[0]), y = Number(pos && pos[1]), z = Number(pos && pos[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    map.set(k, [x, y, z]);
  }
  return fromMap(map);
}

/** 去掉一批钉子（编辑模式「取消钉住」/清除选区） */
export function clearPins(pins, indices) {
  const map = new Map();
  const p = coercePins(pins);
  for (let k = 0; k < p.idx.length; k++) {
    map.set(p.idx[k], [p.pos[k * 3], p.pos[k * 3 + 1], p.pos[k * 3 + 2]]);
  }
  for (const i of indices || []) map.delete(Math.trunc(Number(i)));
  return fromMap(map);
}

/** 内部：Map → 扁平表（按序号升序，保证同样的编辑得到同样的文件字节） */
function fromMap(map) {
  const idx = [...map.keys()].sort((a, b) => a - b);
  const pos = [];
  for (const i of idx) {
    const v = map.get(i);
    pos.push(v[0], v[1], v[2]);
  }
  return { idx, pos };
}

/**
 * 把钉子套到点云上，返回**新的** positions 缓冲（长度不变）。
 * 序号越界的钉子直接跳过——点数是会变的（改采样密度、改图），旧钉子在越界后
 * 不该让整条求值链崩掉，也不该悄悄挪到别的点上去。
 */
export function applyPinsToPositions(positions, pins) {
  const p = coercePins(pins);
  if (!p.idx.length || !positions) return positions;
  const count = Math.floor(positions.length / 3);
  const out = Float32Array.from(positions);
  for (let k = 0; k < p.idx.length; k++) {
    const i = p.idx[k];
    if (i >= count) continue;
    out[i * 3] = p.pos[k * 3];
    out[i * 3 + 1] = p.pos[k * 3 + 1];
    out[i * 3 + 2] = p.pos[k * 3 + 2];
  }
  return out;
}

// —— 生成程序片段 ——
// 两条程序化路径（图编译、程序化采样）与烘焙路径共用同一段，避免「预览钉住了、游戏里没钉」。

/** 钉子表的 `const` 声明（表为空时返回空数组，调用方据此跳过注入） */
export function pinProgramConsts(pins, prefix = 'gp_pin') {
  const p = coercePins(pins);
  if (!p.idx.length) return [];
  const perLine = 16;
  const arr = (name, values) => {
    const parts = [];
    for (let i = 0; i < values.length; i += perLine) {
      parts.push('  ' + values.slice(i, i + perLine).map(v => Number(v.toPrecision(8))).join(','));
    }
    return `const ${name} = [\n${parts.join(',\n')}\n]`;
  };
  return [
    `// 手动钉住的点（编辑模式改过 ${p.idx.length} 个）：只存被改过的序号，大小与总点数无关`,
    arr(prefix + 'K', p.idx),
    arr(prefix + 'X', p.idx.map((_, k) => p.pos[k * 3])),
    arr(prefix + 'Y', p.idx.map((_, k) => p.pos[k * 3 + 1])),
    arr(prefix + 'Z', p.idx.map((_, k) => p.pos[k * 3 + 2])),
  ];
}

/**
 * 覆盖语句：在算完位置之后按序号查表覆盖。
 * @param {object} pins
 * @param {string} idxExpr 当前序号表达式（逐点循环里通常是 `i`）
 * @param {string[]} [target] 要覆盖的三个表达式名，默认 `['p.position.x','p.position.y','p.position.z']`
 * @param {string} [prefix] 与 `pinProgramConsts` 的前缀一致
 * @returns {string[]} 每个元素是一条完整语句（调用方自己加缩进）
 */
export function pinProgramBody(pins, idxExpr, target, prefix = 'gp_pin') {
  const p = coercePins(pins);
  if (!p.idx.length) return [];
  const t = target || ['p.position.x', 'p.position.y', 'p.position.z'];
  const j = prefix + 'j';
  return [
    `let ${j} = 0`,
    `while (${j} < ${p.idx.length}) {`,
    `  if (${prefix}K[${j}] == ${idxExpr}) { ${t[0]} = ${prefix}X[${j}]; ${t[1]} = ${prefix}Y[${j}]; ${t[2]} = ${prefix}Z[${j}] }`,
    `  ${j} = ${j} + 1`,
    '}',
  ];
}
