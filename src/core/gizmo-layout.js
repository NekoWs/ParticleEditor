// 变换控制器（gizmo）的**几何尺寸表**：所有控制器的长度/半径/位置只在这里写一遍。
//
// ## 为什么单独一个文件
//
// 这些数字有两个消费者，而且必须一致：
//   - `scene/scene.js` 按它**建几何体**（柱身多长、锥头在哪、方块多大）；
//   - `interaction/interaction.js` 按它做**命中判定**（沿轴多少长度算点中了箭头）。
// 以前两处各抄一份（`shaftLen = 0.9` 与命中用的 `1.06`），改一处忘另一处就会出现
// 「看到的箭头和点得到的区域错位」——而且不会报错，只会手感变差。抽到这里之后，
// 它同时变成**可在 Node 下单测的纯数据**（本文件不 import three、不碰 DOM）。
//
// 单位是 gizmo 的局部单位：`gizmoGroup` 每帧按「视线深度 × GIZMO_SCREEN_SCALE」缩放，
// 所以这些值等价于「屏幕上的固定比例」，与场景尺度无关。
//
// 排序约定：下面的常量按依赖顺序排列（先长度、再由长度派生的位置、最后命中判定），
// 因为 `const` 有 TDZ，组合常量不能引用后面才声明的常量。

/** 屏幕恒定大小系数：世界缩放 = 视线深度 × 系数 */
export const GIZMO_SCREEN_SCALE = 0.14;

// —— 移动控制器：柱身 + 锥头 ——
export const ARROW_SHAFT_LEN = 0.9;
export const ARROW_SHAFT_R = 0.008;
export const ARROW_HEAD_H = 0.16;
export const ARROW_HEAD_R = 0.05;
// 锥头中心位置：移动工具下直接接在柱身末端（0.9 + 0.16/2）；
// **变换工具下退到 1.22**，柱身只画到缩放手柄（0.9）为止、中间留一段空档，
// 于是同一根轴上「近处是缩放方块、远处是悬空的移动箭头」一眼能分开。
export const ARROW_HEAD_AT_MOVE = ARROW_SHAFT_LEN + ARROW_HEAD_H / 2;
export const ARROW_HEAD_AT_TRANSFORM = 1.22;
/** 某个工具下锥头中心的位置（不显示锥头的工具也返回一个值，调用方不需要判空） */
export function arrowHeadAt(tool) {
  return tool === 'transform' ? ARROW_HEAD_AT_TRANSFORM : ARROW_HEAD_AT_MOVE;
}

// —— 缩放控制器：轴端小方块 + 面手柄 ——
// Blender 的缩放 gizmo 与移动 gizmo 的区别只有两处：轴上是**小方块**而不是箭头，
// 轴之间多一组**面手柄**（拖动时同时缩放面内的两个轴）。
export const SCALE_CUBE_SIZE = 0.11;
export const SCALE_CUBE_AT = ARROW_SHAFT_LEN;   // 轴手柄就在柱身末端
export const SCALE_PLANE_SIZE = 0.1;
export const SCALE_PLANE_AT = 0.28;

// —— 面手柄 ——
// 移动的面移动器与缩放的面手柄位置刻意错开：变换工具下同时显示时不会看着像同一个
// 东西叠了两遍，而且射线求交按距离排序时，靠内的缩放手柄会先被命中（正是想要的优先级）。
export const FACE_SIZE = 0.15;
export const FACE_AT = 0.38;

// —— 命中判定（屏幕像素）——
// 线段命中长度必须覆盖该工具下**画出来的箭头/连线**，否则会出现点得到看不见的东西、
// 或看得见却点不到。缩放工具的方块另有精确的射线求交（`hitGizmoScaleAxis`），
// 这里的值只是线段兜底：它到方块外沿为止，与「中心 → 方块」那根连线一致。
export const ARROW_HIT_LEN = {
  move: ARROW_HEAD_AT_MOVE + ARROW_HEAD_H / 2,   // 锥头外沿 1.06
  rotate: ARROW_HEAD_AT_MOVE + ARROW_HEAD_H / 2, // 旋转工具不画箭头，取同值仅作兜底
  scale: SCALE_CUBE_AT + SCALE_CUBE_SIZE / 2,    // 连着线一起到方块外沿
  transform: ARROW_HEAD_AT_TRANSFORM + ARROW_HEAD_H / 2, // 悬空锥头的远端 1.30
};
/** 轴命中宽度（屏幕像素） */
export const AXIS_HIT_PX = 10;
/** 环/白圈的命中容差（屏幕像素） */
export const RING_HIT_PX = 15;

// —— 旋转控制器：三轴环 + 视图环（白圈）——
export const RING_RADIUS = 0.5;
export const RING_TUBE = 0.006;
export const VIEW_RING_RADIUS = 0.62;
export const VIEW_RING_TUBE = 0.008;

/** 面手柄 → 它同时缩放的那两个轴（与 Blender 的缩放面手柄一致） */
export const SCALE_PLANE_AXES = { XY: ['X', 'Y'], XZ: ['X', 'Z'], YZ: ['Y', 'Z'] };
