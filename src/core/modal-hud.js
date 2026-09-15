// 模态操作的 HUD：吸附规则 + 角度盘几何（设计依据 docs/editor-v18-design.md §13.1.1）。
//
// 为什么要单独一层：`interaction.js` 里的模态算子已经很长（grab/scale/rotate 各有
// camera/fx/group/粒子四种分支），如果 HUD 的绘制与吸附规则也塞进去，会同时出现
// 「拽得对不对」和「画得对不对」两类问题，查起来互相干扰。
// 所以这里只做**纯计算**：
//   - 吸附：Ctrl 吸附到整数度/步长，Ctrl+Shift 更粗/更细；
//   - 圆盘几何：刻度线、指针、角度弧；
//   - 读数规格：操作名 + 轴向 + 数值 + 单位 + 是否已吸附。
// DOM 那一层（`src/ui/modal-hud.js`）只负责把这里算出来的东西塞进 SVG。
//
// 角度约定：**0° = 正上方，顺时针为正**。这是「量角器」的约定，不是数学坐标系的约定——
// 圆盘是给人读数的，读数的方向感应该和秒针一致。

// —— 吸附步长 ——
// 数值来源与理由：
//   - 角度 1°：用户要求「Ctrl 吸附整数度数」；Ctrl+Shift 用 15° 便于转大角度。
//   - 位置 1 个世界单位：与 `constants.js` 的 `SNAP_STEP` 同义（栅格吸附）。
//   - 缩放 0.1（Ctrl）/ 0.01（Ctrl+Shift）：缩放读数是倍数，0.1 的台阶正好是「一成」。
export const SNAP_ROT_DEG = 1;
export const SNAP_ROT_COARSE_DEG = 15;
export const SNAP_MOVE_STEP = 1;
export const SNAP_MOVE_FINE_STEP = 0.1;
export const SNAP_SCALE_STEP = 0.1;
export const SNAP_SCALE_FINE_STEP = 0.01;

// 角度盘几何常量。
//
// ## 约定：**0° = 局部 +X，逆时针为正**（数学习惯），不是「正上方 / 顺时针」
//
// 盘是画在**旋转轴所在的那个平面**上的（3D），所以它的局部 X/Y 必须与算角度用的
// 基向量对齐：`interaction.js` 的 `angleInBasis` 是 `atan2(·v, ·u)`，即从 u 转向 v 为正。
// 盘面取「局部 X = u、局部 Y = v、局部 Z = 轴」，读数与指针就自动同源了。
// 早先那版盘是屏幕浮层（0° 在正上方、顺时针为正），与 u/v 无关，所以只能当「量角器读数」看。
//
// `DIAL_RADIUS_PX` 是**屏幕半径目标**：3D 盘的局部半径是 1，每帧按
// `半径 × 视线深度 / focalLengthPx` 缩放，于是无论远近，屏幕上都是这么大。
export const DIAL_RADIUS_PX = 68;
export const DIAL_TICK_MAJOR = 0.16;   // 主刻度占半径的比例
export const DIAL_TICK_MINOR = 0.08;
export const DIAL_MAJOR_EVERY = 15;
export const DIAL_MINOR_EVERY = 5;
export const DIAL_LABEL_EVERY = 90;

/** 吸附开关：Ctrl 起作用；Shift 与 Ctrl 同时按 = 更细/更粗的那一档 */
export function snapModifier(mods = {}) {
  const ctrl = !!mods.ctrl;
  return { active: ctrl, fine: ctrl && !!mods.shift };
}

/** 把角度（度）吸附到步长。返回 { value, snapped } */
export function snapAngle(deg, mods = {}) {
  const { active, fine } = snapModifier(mods);
  if (!active) return { value: deg, snapped: false };
  const step = fine ? SNAP_ROT_COARSE_DEG : SNAP_ROT_DEG;
  return { value: Math.round(deg / step) * step, snapped: true };
}

/** 把距离（世界单位）吸附到步长 */
export function snapDistance(v, mods = {}) {
  const { active, fine } = snapModifier(mods);
  if (!active) return { value: v, snapped: false };
  const step = fine ? SNAP_MOVE_FINE_STEP : SNAP_MOVE_STEP;
  return { value: Math.round(v / step) * step, snapped: true };
}

/** 把缩放倍数吸附到步长（下限 0.01，避免吸附到 0 或负数） */
export function snapScale(v, mods = {}) {
  const { active, fine } = snapModifier(mods);
  if (!active) return { value: v, snapped: false };
  const step = fine ? SNAP_SCALE_FINE_STEP : SNAP_SCALE_STEP;
  return { value: Math.max(step, Math.round(v / step) * step), snapped: true };
}

/**
 * 把角度折到 (-180, 180]，用于读数显示。
 * 圆盘上的指针可以转多圈，但读数只显示等价角——「370°」和「10°」对用户是同一件事。
 */
export function normalizeDeg(deg) {
  let d = deg % 360;
  if (d > 180) d -= 360;
  else if (d <= -180) d += 360;
  // -0 会打印成 "-0°"，统一成 0
  return d === 0 ? 0 : d;
}

/** 角度 → 盘面局部平面的点（0° = +X，逆时针为正） */
export function dialPoint(deg, radius, cx = 0, cy = 0) {
  const rad = deg * Math.PI / 180;
  return { x: cx + Math.cos(rad) * radius, y: cy + Math.sin(rad) * radius };
}

/**
 * 盘的刻度线。返回 `[{ deg, major, x1, y1, x2, y2 }]`，坐标在**局部平面**里
 * （圆心为原点，半径按 `radius` 归一）。
 */
export function dialTicks(opts = {}) {
  const radius = opts.radius == null ? 1 : opts.radius;
  const majorEvery = opts.majorEvery == null ? DIAL_MAJOR_EVERY : opts.majorEvery;
  const minorEvery = opts.minorEvery == null ? DIAL_MINOR_EVERY : opts.minorEvery;
  const majorLen = opts.majorLen == null ? DIAL_TICK_MAJOR : opts.majorLen;
  const minorLen = opts.minorLen == null ? DIAL_TICK_MINOR : opts.minorLen;
  const out = [];
  if (!(minorEvery > 0)) return out;
  for (let deg = 0; deg < 360; deg += minorEvery) {
    const major = deg % majorEvery === 0;
    const len = (major ? majorLen : minorLen) * radius;
    const a = dialPoint(deg, radius);
    const b = dialPoint(deg, radius - len);
    out.push({ deg, major, x1: a.x, y1: a.y, x2: b.x, y2: b.y });
  }
  return out;
}

/** 盘上要写度数的刻度位置（只给四个正方向，避免一圈数字挤在一起） */
export function dialLabels(opts = {}) {
  const radius = opts.radius == null ? 1 : opts.radius;
  const every = opts.labelEvery == null ? DIAL_LABEL_EVERY : opts.labelEvery;
  const inset = opts.inset == null ? (DIAL_TICK_MAJOR + 0.12) * radius : opts.inset;
  const out = [];
  if (!(every > 0)) return out;
  for (let deg = 0; deg < 360; deg += every) {
    const p = dialPoint(deg, radius - inset);
    out.push({ deg, text: String(deg), x: p.x, y: p.y });
  }
  return out;
}

/**
 * 从 `fromDeg` 到 `toDeg` 的角度弧，返回折线点列 `[[x, y], …]`。
 *
 * 走**实际扫过的方向**（不做短弧归一）：这条弧的角跨度就是读数上的度数，
 * 转 270° 就该画出 270° 的弧——用短弧会让「弧长」与「读数」对不上。
 */
export function dialArcPoints(fromDeg, toDeg, radius, opts = {}) {
  const maxStep = opts.maxStep == null ? 6 : opts.maxStep;  // 每段最多 6°，细分够圆滑
  const sweep = toDeg - fromDeg;
  if (!Number.isFinite(sweep) || Math.abs(sweep) < 1e-6) return [];
  const steps = Math.max(2, Math.ceil(Math.abs(sweep) / maxStep));
  const pts = [];
  for (let k = 0; k <= steps; k++) {
    const p = dialPoint(fromDeg + (sweep * k) / steps, radius);
    pts.push([p.x, p.y]);
  }
  return pts;
}

/** 指针：从圆心附近到角度处的一段线（坐标在局部平面里） */
export function dialNeedle(deg, radius, inner = 0.14) {
  const a = dialPoint(deg, inner * radius);
  const b = dialPoint(deg, radius - DIAL_TICK_MAJOR * radius * 0.5);
  return { x1: a.x, y1: a.y, x2: b.x, y2: b.y };
}

// —— 读数规格 ——
// 返回结构化结果（i18n 键 + 参数），由 UI 层翻译——和 `modes.js` 的拒绝原因同一套做法。

/** 数值的小数位：吸附时给整数（读数要稳定），自由拖动时给足精度 */
function digitsFor(kind, snapped) {
  if (kind === 'rotate') return snapped ? 0 : 1;
  if (kind === 'scale') return snapped ? 2 : 3;
  // 尺寸：两位小数就够——读数不该比屏幕上能看出的差别还细
  if (kind === 'size') return snapped ? 1 : 2;
  // 比例（环切位置这种 0..1 的量）：显示成整数百分比，不要小数
  if (kind === 'ratio') return 0;
  return snapped ? 0 : 3;   // move
}

export function formatValue(kind, value, snapped) {
  const d = digitsFor(kind, snapped);
  let s = value.toFixed(d);
  // "-0" / "-0.00" 看着像 bug，统一成 0
  if (/^-0(\.0+)?$/.test(s)) s = s.slice(1);
  return s;
}

/**
 * 一次 HUD 更新的完整规格。
 *
 * 旋转的盘**不在这里算几何**了：盘画在场景里（旋转轴所在的那个平面），
 * 由 `scene/angle-dial.js` 按 `m.u`/`m.v`/`m.startAngle` 自己搭。
 * 这里只产出「读数规格」——操作名、轴向、数值、单位、是否吸附/输入中。
 *
 * @param {'move'|'rotate'|'scale'} kind
 * @param {object} p { value, mods, axis, typed }
 * @returns {{kind, axis, snapped, typing, value, valueText, unitKey, textKey, textArgs}}
 */
export function hudSpec(kind, p = {}) {
  const mods = p.mods || {};
  const axis = p.axis || null;
  // 模态中直接输入数字时（Blender 的 `R` `4` `5` `回车`），读数**原样显示输入的字符**：
  // 用户敲了 "4." 就应该看到 "4."，不能先替他格式化成 "4.0"（那会让人怀疑少敲了一位）。
  // 输入的值也不吸附——键盘输入本身就是精确值。
  const typed = p.typed == null ? null : String(p.typed);
  const raw = Number(p.value) || 0; // 缺失/非法值一律当 0，读数里绝不能出现 NaN
  let value, snapped;
  if (typed != null) {
    value = Number(typed);
    if (!Number.isFinite(value)) value = 0;
    snapped = false;
  } else if (kind === 'rotate') ({ value, snapped } = snapAngle(raw, mods));
  else if (kind === 'scale') ({ value, snapped } = snapScale(raw, mods));
  else ({ value, snapped } = snapDistance(raw, mods));   // move 与 size 共用距离吸附

  const valueText = typed != null ? typed : formatValue(kind, value, snapped);
  // 进场时的**引导句**：还没有数值可报（例如「选好图元、等第一次拖动」）时，
  // 显示一句「该做什么」而不是「尺寸 0.00」。用户看不到提示就会以为「点了就直接建好了」。
  if (p.hint) {
    return {
      kind,
      axis,
      snapped: false,
      typing: false,
      value,
      valueText: '',
      hintKey: p.hint,
      unitKey: null,
      textKey: p.hint,
      textArgs: [],
    };
  }
  // 算子（挤出/内插面/倒角/环切…）要报的是**自己的名字**，不是「移动/缩放」：
  // 所以允许调用方覆盖标签与单位（`textKey`/`textArgs`/`unitKey`），默认仍按 kind 推。
  const unitKey = p.unitKey !== undefined && p.unitKey !== null
    ? p.unitKey
    : (kind === 'rotate' ? 'hud.unitDeg'
      : kind === 'scale' ? 'hud.unitTimes'
        : kind === 'ratio' ? 'hud.unitPercent' : 'hud.unitWorld');
  const textKey = p.textKey || (kind === 'size' ? 'hud.size' : (axis ? 'hud.' + kind + 'Axis' : 'hud.' + kind));
  const textArgs = p.textArgs || (axis ? [axis, valueText] : [valueText]);
  return {
    kind,
    axis,
    snapped,
    typing: typed != null,
    value,
    valueText,
    unitKey,
    textKey,
    textArgs,
  };
}
