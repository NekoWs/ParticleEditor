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

/**
 * 这个图元的第二相是「拉高」还是「精修尺寸」。
 *
 * box/cylinder/cone 有高度参数，第二相就是拉高；plane 与回转类（球/环体）没有高度，
 * 第二相只能二次精修尺寸（早先的注释是这么写的，但代码只是把 height 传进去——对球来说
 * 等于**什么都不做**，拖上去一点反应都没有）。
 */
export function growsByHeight(primitive) {
  return primitive === 'box' || primitive === 'cylinder' || primitive === 'cone';
}

/** 第二相的起始量：有高度的从 MIN_SIZE 起（**不是**一上来就有高度），无高度的从刚拖出来的尺寸起 */
export function secondPhaseStart(primitive, base) {
  if (growsByHeight(primitive)) return MIN_SIZE;
  if (primitiveShapeKind(primitive) === 'radial') return Math.max(MIN_SIZE, base.radius * 2);
  return Math.max(MIN_SIZE, base.width, base.depth);
}

/**
 * 交互式新建时的**线框预览**（世界坐标线段表：每 6 个数一段 `[ax,ay,az, bx,by,bz]`）。
 *
 * Blender 的 Add Cube 工具在拖动期间只画线：`phase='base'` 只画底面轮廓，
 * `phase='height'` 再加上顶面与四条竖棱（回转类是上下两个圆 + 四条竖母线）+ 一条中心竖线。
 * 纯函数（返回普通数组），所以「画了几段、每段在哪」可以裸测；three 那边只负责塞进几何。
 *
 * @param {{kind?:'box'|'radial', cx?:number, cz?:number, width?:number, depth?:number,
 *          radius?:number, height?:number, phase?:'base'|'height', segments?:number}} spec
 * @returns {number[]}
 */
export function previewSegments(spec) {
  const s = spec || {};   // 显式传 null 也要安全（面板/模态那边可能是「还没有尺寸」）
  const kind = s.kind === 'radial' ? 'radial' : 'box';
  const cx = Number(s.cx) || 0, cz = Number(s.cz) || 0;
  const width = Math.max(0, Number(s.width) || 0);
  const depth = Math.max(0, Number(s.depth) || 0);
  const radius = Math.max(0, Number(s.radius) || 0);
  const height = Math.max(0, Number(s.height) || 0);
  const phase = s.phase === 'height' ? 'height' : 'base';
  const n = Math.max(6, Math.min(96, Math.round(s.segments || 32)));
  const out = [];
  const push = (a, b) => out.push(a[0], a[1], a[2], b[0], b[1], b[2]);
  const loop = (pts) => { for (let i = 0; i < pts.length; i++) push(pts[i], pts[(i + 1) % pts.length]); };
  const ringPts = (r, y) => {
    const pts = [];
    for (let i = 0; i < n; i++) {
      const t = (i / n) * Math.PI * 2;
      pts.push([cx + Math.cos(t) * r, y, cz + Math.sin(t) * r]);
    }
    return pts;
  };
  const rectPts = (w, d, y) => [
    [cx - w / 2, y, cz - d / 2], [cx + w / 2, y, cz - d / 2],
    [cx + w / 2, y, cz + d / 2], [cx - w / 2, y, cz + d / 2],
  ];

  const bottom = kind === 'radial' ? (radius > 0 ? ringPts(radius, 0) : []) : (width > 0 || depth > 0 ? rectPts(width, depth, 0) : []);
  if (bottom.length >= 2) loop(bottom);
  if (phase === 'height' && height > 0 && bottom.length >= 2) {
    loop(kind === 'radial' ? ringPts(radius, height) : rectPts(width, depth, height));
    // 四条竖棱：盒取四个底角；回转类取 0°/90°/180°/270° 四个方位（线框立得住，又不多画线）
    const vs = kind === 'radial'
      ? [0, 1, 2, 3].map((i) => {
        const t = (i / 4) * Math.PI * 2;
        return [cx + Math.cos(t) * radius, 0, cz + Math.sin(t) * radius];
      })
      : bottom;
    for (const p of vs) push(p, [p[0], height, p[2]]);
    push([cx, 0, cz], [cx, height, cz]);   // 中心竖线：高度还很小的时候也看得出在往上拉
  }
  return out;
}
