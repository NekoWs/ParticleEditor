// 交互式新建图元（Blender 的「Shift+A → 拖动定底面 → 拉高 → 确认」）。
// 设计依据 docs/editor-v18-design.md §7.3。
//
// ## 为什么值得做
//
// 「新建一个立方体」在 Blender 里不是「插入一个 2m 的方块然后去属性面板改成你要的尺寸」，
// 而是**直接拖出你要的尺寸**：按下定一个角、拖出底面矩形、松手、上下移动定高度、再点一下确认。
// 一次性把「多大、在哪」都定完了，不用来回切两处。本模块只负责**算参数**（纯函数），
// 指针事件与命令写入在 `interaction.js`，绘制在既有的物体预览管线上。
//
// ## 两种图元语义
//
// - **盒状类（box/plane）**：拖出的是底面矩形 → `width/depth`，拉高给 `height`。
// - **回转类（uvSphere/icoSphere/cylinder/cone/torus）**：拖出的是**半径**（取底面矩形对角线的一半），
//   拉高给 `height`（球类没有高度，第二阶段改为二次精修半径）。
//
// 底面平面取 **y = 0 的地面**（本编辑器 Y-up，地面就是 XZ 平面），而不是「正对相机的视图平面」：
// 「底面」这个词本身就要求它落在地面上，否则拖出来的地板会斜着立在空中。

/** 底面由两个地面点决定：中心 + 宽/深（都取绝对值，往哪个方向拖都一样） */
export function baseFromGroundPoints(p0, p1) {
  const x0 = Number(p0 && p0[0]) || 0, z0 = Number(p0 && p0[2]) || 0;
  const x1 = Number(p1 && p1[0]) || 0, z1 = Number(p1 && p1[2]) || 0;
  return {
    cx: (x0 + x1) / 2,
    cz: (z0 + z1) / 2,
    width: Math.abs(x1 - x0),
    depth: Math.abs(z1 - z0),
    // 回转类用对角线的一半当半径：拖出一个方形时，半径正好等于外接圆
    radius: Math.hypot(x1 - x0, z1 - z0) / 2,
  };
}

/** 该图元是「盒状」还是「回转」——决定第一阶段拖出来的是什么 */
export function primitiveShapeKind(primitive) {
  if (primitive === 'box' || primitive === 'plane') return 'box';
  if (primitive === 'curve') return 'none';   // 曲线没有底面/高度语义，不参与交互式新建
  return 'radial';
}

/**
 * 把「拖出来的底面 + 拉出的高度」翻译成该图元的参数字段。
 *
 * 只写**几何尺寸**这几个键，其余（segX/segU/caps…）保持调用方给的默认值——
 * 交互式新建不该顺手改掉用户之后要调的分段数。
 *
 * @param {string} primitive
 * @param {{width:number, depth:number, radius:number, cx:number, cz:number}} base
 * @param {number} height
 * @returns {{params:object, pos:number[]}}
 */
export function primitiveFromDrag(primitive, base, height) {
  const kind = primitiveShapeKind(primitive);
  // 曲线没有底面/高度语义：返回空参数，调用方据此不开交互式新建
  if (kind === 'none') return { params: {}, pos: [base.cx, 0, base.cz] };
  const h = Math.max(MIN_SIZE, Number(height) || MIN_SIZE);
  const params = {};
  if (kind === 'box') {
    params.width = Math.max(MIN_SIZE, base.width);
    // 盒子第三维叫 depth；平面只有两个方向，它的参数表里第二个方向叫 height
    if (primitive === 'box') {
      params.height = h;
      params.depth = Math.max(MIN_SIZE, base.depth);
    } else {
      params.height = Math.max(MIN_SIZE, base.depth);
    }
  } else {
    params.radius = Math.max(MIN_SIZE, base.radius);
    if (primitive === 'cylinder' || primitive === 'cone') params.height = h;
  }
  // 位置：盒状放在底面中心、**底面贴地**（y = 高度/2）；回转类同理用各自的高度
  const half = (primitive === 'box' || primitive === 'cylinder' || primitive === 'cone') ? h / 2 : 0;
  return { params, pos: [base.cx, half, base.cz] };
}

export const MIN_SIZE = 0.05;

/** 拖出来的尺寸太小就按默认尺寸（避免拖出一根看不见的针） */
export function tidyBase(base, fallback = 1) {
  return {
    ...base,
    width: base.width >= MIN_SIZE ? base.width : fallback,
    depth: base.depth >= MIN_SIZE ? base.depth : fallback,
    radius: base.radius >= MIN_SIZE ? base.radius : fallback / 2,
  };
}
