// 排布预览缩略图（阶段 3）：10 种排布各画一小图，让「选 ring 还是 disc」一眼可辨。
//
// 分两层：
// - `placementThumbPoints(type, n)` 是**纯数据**（归一化坐标 + 可选深度值），Node 里可单测；
// - `drawPlacementThumb(canvas, type)` 在浏览器里画（canvast 2D），只消费上面那层数据。
// 这样「缩略图长什么样」有测试钉着，不会哪天静默变成一个没有意义的形状。
//
// 与排布的真实几何**同源直觉但不同实现**：缩略图是示意（球面投影成 2D、立方体用等距投影），
// 不承诺与 3D 完全一致——它是「认排布」用的，不是「预览效果」用的（后者走效果预览）。

export const THUMB_TYPES = ['grid', 'line', 'ring', 'disc', 'sphere', 'ball', 'cube', 'volume', 'point', 'lattice', 'mesh'];

// 确定性伪随机（与导出链同款约定：hash 不用 random）
function hash(n, salt) {
  let h = (Math.imul(n | 0, 374761393) + Math.imul(salt | 0, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const PAD = 0.18;   // 缩略图内容边距

/**
 * 缩略图的点（归一化 [0,1]，第三维是深度示意值，0 远 1 近，画的时候用来调透明度）。
 * 点序是确定的：同一 type 两次结果完全一致。
 */
export function placementThumbPoints(type, n = 24) {
  const N = Math.max(1, Math.round(Number(n) || 24));
  const out = [];
  switch (type) {
    case 'grid': {
      const cols = Math.ceil(Math.sqrt(N));
      const rows = Math.ceil(N / cols);
      for (let i = 0; i < N; i++) {
        const c = i % cols, r = Math.floor(i / cols);
        out.push([PAD + (1 - 2 * PAD) * (cols === 1 ? 0.5 : c / (cols - 1)),
                  PAD + (1 - 2 * PAD) * (rows === 1 ? 0.5 : r / (rows - 1)), 1]);
      }
      return out;
    }
    case 'line': {
      for (let i = 0; i < N; i++) out.push([PAD + (1 - 2 * PAD) * (N === 1 ? 0.5 : i / (N - 1)), 0.5, 1]);
      return out;
    }
    case 'ring': {
      for (let i = 0; i < N; i++) {
        const a = (i / N) * Math.PI * 2;
        out.push([0.5 + Math.cos(a) * 0.31, 0.5 + Math.sin(a) * 0.31, 1]);
      }
      return out;
    }
    case 'disc': {
      // 黄金角螺旋铺圆盘：与 sphere 排布的 spiral 同一套路（演示密度均匀）
      for (let i = 0; i < N; i++) {
        const t = Math.sqrt((i + 0.5) / N);
        const a = i * 2.3999632;
        out.push([0.5 + Math.cos(a) * t * 0.31, 0.5 + Math.sin(a) * t * 0.31, 1]);
      }
      return out;
    }
    case 'sphere': {
      // 球面均匀采样 → 投影到 XY，z 做深度示意（画的时候近亮远暗）
      for (let i = 0; i < N; i++) {
        const y = 1 - 2 * ((i + 0.5) / N);
        const t = Math.sqrt(Math.max(0, 1 - y * y));
        const a = i * 2.3999632;
        const x = Math.cos(a) * t, z = Math.sin(a) * t;
        out.push([0.5 + x * 0.31, 0.5 + y * 0.31, 0.5 + 0.5 * z]);
      }
      return out;
    }
    case 'ball': {
      // 实心球：半径按 cbrt 补偿铺满内部（与排布几何同款思路），投影到 XY 示意
      for (let i = 0; i < N; i++) {
        const y = 1 - 2 * hash(i, 5);
        const t = Math.sqrt(Math.max(0, 1 - y * y));
        const a = i * 2.3999632;
        const rr = Math.cbrt(hash(i, 17));
        const x = Math.cos(a) * t * rr, z = Math.sin(a) * t * rr;
        out.push([0.5 + x * 0.31, 0.5 + y * 0.31 * rr, 0.5 + 0.5 * z]);
      }
      return out;
    }
    case 'cube': {
      // 等距投影的立方体角点 + 棱中点
      const iso = (x, y, z) => [0.5 + (x - y) * 0.16, 0.5 + (x + y) * 0.09 - z * 0.24, 0.5 + 0.5 * (z + 1) / 2];
      for (let i = 0; i < 8; i++) {
        const x = (i & 1) ? 1 : -1, y = (i & 2) ? 1 : -1, z = (i & 4) ? 1 : -1;
        out.push(iso(x, y, z));
      }
      for (const [a, b] of [[0, 1], [0, 2], [1, 3], [2, 3], [4, 5], [4, 6], [5, 7], [6, 7], [0, 4], [1, 5], [2, 6], [3, 7]]) {
        out.push([(out[a][0] + out[b][0]) / 2, (out[a][1] + out[b][1]) / 2, (out[a][2] + out[b][2]) / 2]);
      }
      return out;
    }
    case 'volume': {
      for (let i = 0; i < N; i++) {
        out.push([PAD + (1 - 2 * PAD) * hash(i, 11), PAD + (1 - 2 * PAD) * hash(i, 23), 0.4 + 0.6 * hash(i, 37)]);
      }
      return out;
    }
    case 'point':
      return [[0.5, 0.5, 1]];
    case 'lattice': {
      for (let i = 0; i < 9; i++) {
        const c = i % 3, r = Math.floor(i / 3);
        out.push([PAD + (1 - 2 * PAD) * (c / 2), PAD + (1 - 2 * PAD) * (r / 2), 1]);
      }
      return out;
    }
    case 'mesh': {
      // 三角形线框示意（网格排布是「从导入网格采样」）
      const A = [0.5, PAD], B = [1 - PAD, 1 - PAD], C = [PAD, 1 - PAD];
      out.push([...A, 1], [...B, 1], [...C, 1]);
      out.push([(A[0] + B[0]) / 2, (A[1] + B[1]) / 2, 1], [(B[0] + C[0]) / 2, (B[1] + C[1]) / 2, 1], [(C[0] + A[0]) / 2, (C[1] + A[1]) / 2, 1]);
      return out;
    }
    default:
      return [[0.5, 0.5, 1]];
  }
}

/**
 * 把缩略图画到 canvas（会自动按 devicePixelRatio 放大画布，返回 CSS 尺寸）。
 * @param {HTMLCanvasElement} canvas
 * @param {string} type THUMB_TYPES 之一
 * @param {number} [cssSize=40]
 */
export function drawPlacementThumb(canvas, type, cssSize = 40) {
  const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  const s = Math.max(16, Math.round(cssSize));
  canvas.width = s * dpr;
  canvas.height = s * dpr;
  canvas.style.width = s + 'px';
  canvas.style.height = s + 'px';
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, s, s);
  ctx.fillStyle = 'rgba(122, 162, 247, 0.10)';
  ctx.beginPath();
  ctx.roundRect(1, 1, s - 2, s - 2, 5);
  ctx.fill();
  const pts = placementThumbPoints(type, type === 'cube' ? 8 : 24);
  for (const [x, y, z] of pts) {
    ctx.fillStyle = 'rgba(122, 162, 247, ' + (0.25 + 0.75 * (z == null ? 1 : z)).toFixed(3) + ')';
    ctx.beginPath();
    ctx.arc(1 + x * (s - 2), 1 + y * (s - 2), type === 'point' ? 2.2 : 1.1, 0, Math.PI * 2);
    ctx.fill();
  }
  return { width: s, height: s };
}