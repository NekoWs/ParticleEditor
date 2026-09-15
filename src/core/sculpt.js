// 雕刻笔刷（§7.1 编辑模式的算子）：把「在某个点周围推一把」算成一组新的控制点坐标。
//
// ## 为什么单独成模块
//
// 笔刷的参数（半径、力度、衰减）是**手感**，而手感靠的是「多推一点会怎样、推在外面会怎样」
// 这类可枚举的事实——那些断言只能在没有 DOM/Three 的纯函数上跑。指针事件与撤销留在
// `interaction.js`，这里只回答「给定这一批点、一个中心和一次拖动，哪些点该挪到哪」。
//
// ## 与 D2 的关系
//
// 粒子是求值产物，没有可以就地改的坐标数组，所以笔刷的产物是**钉子表条目**
// （`core/point-pins.js`：稀疏的 `{idx, pos}`），由求值管线在最后一步覆盖。
// 本模块因此返回 `[序号, 新位置]` 的数组，调用方直接喂给 `setPins` 即可。
//
// ## 坐标系
//
// 全部在**物体局部空间**里算：调用方负责把刷子中心与拖动位移换算成局部量
// （世界 → 局部用物体世界矩阵求逆，见 `interaction.js` 的 `worldDeltaToLocal`）。
// 这样本模块不必知道层级与变换。

/**
 * 衰减权重（0..1）：中心 1、边缘 0，中间平滑。
 *
 * 用 `(1 - t²)²`（t = d/r）：中心附近平、接近边缘时快速归零，
 * 比线性衰减更像 Blender 的 Draw 笔刷（线性会留下明显的硬边）。
 */
export function brushFalloff(dist, radius) {
  const r = Math.max(1e-9, Number(radius) || 0);
  const t = Math.min(1, Math.max(0, (Number(dist) || 0) / r));
  const k = 1 - t * t;
  return k * k;
}

/**
 * 算一次笔刷推动。
 *
 * @param {Float32Array|number[]} points 物体局部空间的点（扁平 xyz）
 * @param {number} count 点数
 * @param {object} brush
 *   `center` 刷子中心的**局部**坐标；`radius` 局部半径；
 *   `delta` 本次拖动的**局部位移**（方向与长度都算进去了）；
 *   `strength` 力度（0..1，乘在 delta 上）；`invert` 为真时反向推（Ctrl 常映射到这里）。
 * @returns {{indices:number[], entries:Array<[number, number[]]>, hit:number}}
 *   `hit` 是受影响的点数（面板/提示要用）
 */
export function sculptOffsets(points, count, brush = {}) {
  const n = Math.max(0, count | 0);
  const center = brush.center || [0, 0, 0];
  const radius = Number(brush.radius) || 0;
  const strength = Math.min(1, Math.max(0, brush.strength == null ? 1 : Number(brush.strength)));
  const sign = brush.invert ? -1 : 1;
  const d = brush.delta || [0, 0, 0];
  const dx = (Number(d[0]) || 0) * strength * sign;
  const dy = (Number(d[1]) || 0) * strength * sign;
  const dz = (Number(d[2]) || 0) * strength * sign;
  const indices = [];
  const entries = [];
  if (!(radius > 0) || !(strength > 0) || (!dx && !dy && !dz)) return { indices, entries, hit: 0 };
  const r2 = radius * radius;
  for (let i = 0; i < n; i++) {
    const x = points[i * 3], y = points[i * 3 + 1], z = points[i * 3 + 2];
    const ox = x - center[0], oy = y - center[1], oz = z - center[2];
    const dist2 = ox * ox + oy * oy + oz * oz;
    if (dist2 > r2) continue;
    const w = brushFalloff(Math.sqrt(dist2), radius);
    if (w <= 0) continue;
    indices.push(i);
    entries.push([i, [x + dx * w, y + dy * w, z + dz * w]]);
  }
  return { indices, entries, hit: entries.length };
}

/**
 * 把两次笔刷推动叠在**同一笔**里：后一次要在前一次的结果上继续推，
 * 否则一划之内每个事件都从原始位置算起，点会被反复拉回（划痕断断续续）。
 *
 * @param {Map<number, number[]>} acc 累计结果（序号 → 新位置）
 * @param {Float32Array|number[]} points 原始点（未被动过的参照）
 */
export function accumulateStroke(acc, points, result) {
  for (const [i, pos] of result.entries) acc.set(i, pos);
  void points;
  return acc;
}
