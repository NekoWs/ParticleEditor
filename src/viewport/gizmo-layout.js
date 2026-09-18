// 变换控制器几何尺寸表（唯一来源）：scene.js 按此建几何体，interaction.js 按此做点选判断，改一处忘另一处会出现「看到的箭头和点得到的区域错位」且不报错。
// 单位是 gizmo 局部单位：gizmoGroup 每帧按「视线深度 × GIZMO_SCREEN_SCALE」缩放，即屏幕上固定比例；常量按依赖顺序排列（const 有 TDZ，不能引用后面的常量）。

/** 屏幕恒定大小系数：世界缩放 = 视线深度 × 系数 */
export const GIZMO_SCREEN_SCALE = 0.14;

export const ARROW_SHAFT_LEN = 0.9;
export const ARROW_SHAFT_R = 0.008;
export const ARROW_HEAD_H = 0.16;
export const ARROW_HEAD_R = 0.05;
// 锥头中心：移动工具下接柱身末端（0.9+0.16/2）；变换工具下退到 1.22（柱身只画到缩放手柄 0.9、中间留空档），
// 同一根轴上「近处缩放方块、远处悬空移动箭头」一眼分开。
export const ARROW_HEAD_AT_MOVE = ARROW_SHAFT_LEN + ARROW_HEAD_H / 2;
export const ARROW_HEAD_AT_TRANSFORM = 1.22;
/** 某个工具下锥头中心的位置（不显示锥头的工具也返回一个值，调用方不用检查） */
export function arrowHeadAt(tool) {
  return tool === 'transform' ? ARROW_HEAD_AT_TRANSFORM : ARROW_HEAD_AT_MOVE;
}

// 与移动 gizmo 的区别：轴上是小方块而非箭头，轴间多一组面手柄（拖动时同时缩放面内两个轴）。
export const SCALE_CUBE_SIZE = 0.11;
export const SCALE_CUBE_AT = ARROW_SHAFT_LEN;
export const SCALE_PLANE_SIZE = 0.1;
export const SCALE_PLANE_AT = 0.28;

// 面移动器与缩放面手柄位置刻意错开：变换工具下同显时不像叠了两遍；射线求交按距离排序，靠内的缩放手柄先点中（正是想要的优先级）。
export const FACE_SIZE = 0.15;
export const FACE_AT = 0.38;

// 线段的点击范围须覆盖该工具下画出来的箭头/连线（否则看得见点不到、或点到看不见的）；
// 缩放工具的方块另有精确射线求交（hitGizmoScaleAxis），这里的值只是线段保底（到方块外沿为止）。
export const ARROW_HIT_LEN = {
  move: ARROW_HEAD_AT_MOVE + ARROW_HEAD_H / 2,   // 锥头外沿 1.06
  rotate: ARROW_HEAD_AT_MOVE + ARROW_HEAD_H / 2, // 旋转工具不画箭头，取同值仅作保底
  scale: SCALE_CUBE_AT + SCALE_CUBE_SIZE / 2,    // 连着线一起到方块外沿
  transform: ARROW_HEAD_AT_TRANSFORM + ARROW_HEAD_H / 2, // 悬空锥头的远端 1.30
};
/** 轴的点击容差（屏幕像素） */
export const AXIS_HIT_PX = 10;
/** 环/白圈的点击容差（屏幕像素） */
export const RING_HIT_PX = 15;

export const RING_RADIUS = 0.5;
export const RING_TUBE = 0.006;
export const VIEW_RING_RADIUS = 0.62;
export const VIEW_RING_TUBE = 0.008;

/** 面手柄 → 它同时缩放的那两个轴（与 Blender 的缩放面手柄一致） */
export const SCALE_PLANE_AXES = { XY: ['X', 'Y'], XZ: ['X', 'Z'], YZ: ['Y', 'Z'] };
