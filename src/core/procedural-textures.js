// 内置程序贴图库：不依赖 canvas，直接算 RGBA 像素——所以能在 Node 里单测，
// 也能在导出时原样转成 PNG（播放端把贴图 PNG 内嵌进 .pdrawc，见文档 §5.3 第 4 条）。
//
// 约定（与 scene.js 的 makeSquareTexture 一致，非常重要）：
//   **RGB 恒为 255（纯白），形状只编码在 alpha 里**。
//   粒子片元着色器把贴图与粒子色 vColor 相乘，纯白是乘法单位元——一旦这里染色，
//   面板上调颜色就会调不动（颜色被贴图固定死）。所以程序贴图只做「遮罩」，不做颜色。
//
// 确定性：同一 kind + size + seed 必须每次得到完全相同的像素（导出可复现、测试可断言），
// 因此随机一律走 hash，不用 Math.random（与导出链的约定一致，见 emit-compile 的 hash(seed,salt)）。

export const PROCEDURAL_KINDS = ['soft', 'ring', 'rune', 'glow', 'star', 'noise'];

// 贴图库目录：面板按这个表生成「一键新建内置贴图」的按钮。
// labelKey 指向 i18n（阶段 2 接面板时在 langs.js 里补上 tex.proc.* 文案）。
export const PROCEDURAL_CATALOG = [
  { kind: 'soft', labelKey: 'tex.proc.soft', size: 64, params: {} },
  { kind: 'ring', labelKey: 'tex.proc.ring', size: 64, params: { thickness: 0.18 } },
  { kind: 'rune', labelKey: 'tex.proc.rune', size: 128, params: { ticks: 24, thickness: 0.06 } },
  { kind: 'glow', labelKey: 'tex.proc.glow', size: 64, params: { falloff: 2.2 } },
  { kind: 'star', labelKey: 'tex.proc.star', size: 64, params: { points: 5, sharp: 0.55 } },
  { kind: 'noise', labelKey: 'tex.proc.noise', size: 64, params: { seed: 1, scale: 6, density: 0.55 } },
];

export const DEFAULT_PROCEDURAL_SIZE = 64;

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (e0, e1, x) => {
  if (e1 === e0) return x < e0 ? 0 : 1;
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

// 整数 hash（与导出链同款思路：确定性、无随机源）
function hash2(x, y, seed) {
  let h = (x | 0) * 374761393 + (y | 0) * 668265263 + (seed | 0) * 2246822519;
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// 双线性插值的值噪声（alpha 用）
function valueNoise(x, y, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const a = hash2(xi, yi, seed), b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed), d = hash2(xi + 1, yi + 1, seed);
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  return (a * (1 - ux) + b * ux) * (1 - uy) + (c * (1 - ux) + d * ux) * uy;
}

// 归一化坐标 → alpha（0..1）。中心 (0,0)，边缘到 ±1。
function alphaAt(kind, nx, ny, p) {
  const r = Math.hypot(nx, ny);
  switch (kind) {
    case 'soft':
      // 软圆：中心实、边缘平滑收掉（最通用的粒子形状）
      return 1 - smoothstep(0.55, 1, r);
    case 'ring': {
      // 圆环：细环 + 内外都平滑
      const th = p.thickness != null ? p.thickness : 0.18;
      const d = Math.abs(r - 0.75);
      return 1 - smoothstep(th * 0.5, th, d);
    }
    case 'rune': {
      // 符文环：外圈细环 + 一圈等分刻痕（魔法阵的地基）
      const th = p.thickness != null ? p.thickness : 0.06;
      const ticks = Math.max(4, p.ticks | 0 || 24);
      const outer = 1 - smoothstep(th * 0.5, th, Math.abs(r - 0.9));
      const inner = 1 - smoothstep(th * 0.5, th, Math.abs(r - 0.78));
      const ang = Math.atan2(ny, nx);
      // 刻痕：角向用 cos 做等分条纹，只落在两环之间的带里
      const band = 1 - smoothstep(0.06, 0.12, Math.abs(r - 0.84));
      const tickMask = clamp01(Math.cos(ang * ticks) * 2.2 - 0.6);
      return clamp01(Math.max(outer, inner, band * tickMask));
    }
    case 'glow': {
      // 光斑：比 soft 更"糊"的高斯衰减
      const f = p.falloff != null ? p.falloff : 2.2;
      return Math.pow(clamp01(1 - r), f);
    }
    case 'star': {
      // 星形：角向调制半径（points 个尖角），sharp 控制尖角锐度
      const pts = Math.max(3, p.points | 0 || 5);
      const sharp = p.sharp != null ? p.sharp : 0.55;
      const ang = Math.atan2(ny, nx);
      const mod = 1 - sharp * 0.5 * (1 - Math.cos(ang * pts));   // 0.55..1 之间起伏
      const edge = 0.85 * mod;
      return 1 - smoothstep(edge - 0.18, edge, r);
    }
    case 'noise': {
      // 噪声：给烟尘/碎屑用；中心略微加权，避免整张都是噪点
      const scale = p.scale != null ? p.scale : 6;
      const density = p.density != null ? p.density : 0.55;
      const n = valueNoise(nx * scale + 16, ny * scale + 16, p.seed | 0 || 1);
      const falloff = 1 - smoothstep(0.7, 1, r);
      return clamp01((n - (1 - density)) / density) * falloff;
    }
    default:
      return 1 - smoothstep(0.55, 1, r);   // 未知类型按软圆处理（不抛异常，面板不该因为一个名字炸掉）
  }
}

// 生成 RGBA 像素。kind 未知时按 soft 处理；size 非法时回退 64。
export function generateTextureData(kind, size = DEFAULT_PROCEDURAL_SIZE, params = {}) {
  const s = Math.max(4, Math.min(512, Math.round(Number(size) || DEFAULT_PROCEDURAL_SIZE)));
  const data = new Uint8ClampedArray(s * s * 4);
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const nx = ((x + 0.5) / s) * 2 - 1;
      const ny = ((y + 0.5) / s) * 2 - 1;
      const a = clamp01(alphaAt(kind, nx, ny, params || {}));
      const i = (y * s + x) * 4;
      data[i] = 255; data[i + 1] = 255; data[i + 2] = 255;   // RGB 恒白：颜色由粒子色决定
      data[i + 3] = Math.round(a * 255);
    }
  }
  return data;
}

// 生成一张可直接塞进 state.textures 的贴图（形状与 makeTexture 的产物一致）
export function makeProceduralTexture(kind, opts = {}) {
  const entry = PROCEDURAL_CATALOG.find(e => e.kind === kind) || null;
  const size = opts.size || (entry ? entry.size : DEFAULT_PROCEDURAL_SIZE);
  const params = { ...(entry ? entry.params : {}), ...(opts.params || {}) };
  return { name: opts.name || ('proc:' + kind), width: size, height: size, data: generateTextureData(kind, size, params) };
}

// 面板用：目录 + 每种贴图的中文/英文名（走 i18n）+ 该用多大尺寸
export function proceduralCatalog() {
  return PROCEDURAL_CATALOG.map(e => ({ ...e }));
}
