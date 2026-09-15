// 内置物体类型登记。
//
// 每种类型在这里注册一次，之后「添加」菜单、参数面板、结构树、时间轴、序列化与
// 生成程序编译都从注册表取信息（不再各自维护前缀白名单）。
//
// 输出类别见 object-registry.js：
//   mesh   → 面片几何（经采样变成点云）
//   points → 直接就是点云（绘制工具、图片导入的产物）
//   script → 脚本驱动的点云（原函数对象）
//   text   → 文字资产（光栅化后采样）
//   camera → 视角定义，不是物体（transform: false，不进「添加」菜单的手动列表）

import { registerObjectType, getObjectType, listObjectTypes } from './object-registry.js';
import { PRIMITIVES, PRIMITIVE_PARAMS, defaultParamsFor, coerceParams } from './geometry-primitives.js';
import { defaultEmitter, EMITTER_PARAMS, PLACEMENT_PARAMS } from './emitters.js';

// 采样方法的中文/英文名走 i18n（obj.sample.<method>），这里只列合法值。
// `edge`：沿网格的棱布点（导入模型做棱线特效用，§4.4）。
export const MESH_SAMPLERS = ['surface', 'edge', 'voxel', 'vertex'];

let registered = false;

export function registerBuiltinTypes() {
  if (registered) return;
  registered = true;

  registerObjectType({
    id: 'mesh',
    label: 'obj.type.mesh',
    outputs: 'geometry',
    samplers: MESH_SAMPLERS,
    // defaultParams 接收当前参数：据此决定这次该要求哪些键（图元不同，键集不同）
    defaultParams: (cur) => {
      const prim = PRIMITIVES.includes(cur && cur.primitive) ? cur.primitive : 'box';
      return { primitive: prim, ...defaultParamsFor(prim) };
    },
    // mesh 的合法参数键随图元变化（box 有 width/height/depth，球有 radius/segU/segV）。
    // 键集 = primitive + 全部图元参数的并集；具体用哪些由图元的 PRIMITIVE_PARAMS 决定。
    paramKeys: () => ['primitive', ...allPrimitiveParamKeys()],
    // 图元名必须是已知图元；参数交给 coerceParams 钳制（不在这里报错，
    // 因为面板改尺寸时会出现中间态）。
    // 只拒绝「写了但写错」的图元。缺失不算错误：`defaultParams` 会把缺省图元补成 box，
    // 校验却因此报「未知图元: undefined」的话，`createObject('mesh')` 这种最自然的调用就用不了。
    validate: (p) => (p.primitive == null || PRIMITIVES.includes(p.primitive) ? [] : [`未知图元: ${p.primitive}`]),
    // 图元参数变化时给出规整后的几何参数（供采样与预览用）
    geometryParams: (p) => coerceParams(p.primitive, p),
  });

  registerObjectType({
    id: 'points',
    label: 'obj.type.points',
    outputs: 'points',
    // 点云物体自己就带着点，不需要采样
    samplers: [],
    // params.ids = 它管着哪些粒子（绘制工具/图片导入的直接产物）。
    // 这是 v18 迁移期的过渡形态：粒子目前仍是一等对象，物体负责把一批粒子聚成一个可命名、
    // 可变换、可导出的单位；等编辑器侧求值器接管后再改成「物体产出点」。
    defaultParams: () => ({ ids: [] }),
  });

  registerObjectType({
    id: 'script',
    label: 'obj.type.script',
    outputs: 'script',
    // 脚本物体自己 spawn 粒子，不经过采样
    samplers: [],
    defaultParams: () => ({ source: '' }),
  });

  registerObjectType({
    id: 'text',
    label: 'obj.type.text',
    outputs: 'asset',
    samplers: ['vertex'],
    defaultParams: () => ({ textStr: '', font: 'default', fontSize: 16 }),
  });

  registerObjectType({
    id: 'camera',
    label: 'obj.type.camera',
    outputs: 'asset',
    transform: true,
    creatable: true,
    samplers: [],
    defaultParams: () => ({ fov: 70, roll: 0 }),
  });
}

// 图元里的参数键与类型级参数键合并后，面板要用的全部键。
// 面板自己知道分组（图元参数归「形状」段），这里只提供查询。
export function meshParamKeys(primitive) {
  return Object.keys(PRIMITIVE_PARAMS[primitive] || {});
}

// 全部图元参数的键并集（mesh 类型的动态 paramKeys 用）
export function allPrimitiveParamKeys() {
  const set = new Set();
  for (const defs of Object.values(PRIMITIVE_PARAMS)) {
    for (const k of Object.keys(defs)) set.add(k);
  }
  if (PRIMITIVES.includes('curve')) set.add('points');
  return [...set];
}

export function isBuiltinType(id) {
  return ['mesh', 'points', 'script', 'text', 'camera'].includes(id);
}

export function builtinTypeIds() {
  return listObjectTypes().map(d => d.id).filter(isBuiltinType);
}

// 类型 id → i18n 键（供 check-i18n-keys 测试枚举）
export function typeLabelKey(id) {
  const desc = getObjectType(id);
  return desc ? desc.label : null;
}

// —— i18n 键清单 ——
// 面板文案是表驱动的：UI 用 t('obj.param.' + key) 这样拼出来，字面量扫不到。
// 这里把整族键名按字面量列一遍，让 test/check-i18n-unused.test.js 能发现它们，
// 顺便当成「面板会有哪些词条」的清单。加参数/图元/采样方式时同步加一行。
export const OBJECT_I18N_KEYS = [
  // 采样方式
  'obj.sample.surface', 'obj.sample.edge', 'obj.sample.voxel', 'obj.sample.vertex',
  // 面板分段
  'obj.sec.shape', 'obj.sec.sampling', 'obj.sec.transform', 'obj.sec.look',
  // 类型级参数
  'obj.param.primitive', 'obj.param.method', 'obj.param.density', 'obj.param.seed',
  'obj.param.jitter', 'obj.param.shellOnly', 'obj.param.meshAsset',
  // 外观（物体级）
  'obj.param.color', 'obj.param.scale', 'obj.param.light', 'obj.param.glow', 'obj.param.life',
  // 图元参数
  'obj.param.width', 'obj.param.height', 'obj.param.depth',
  'obj.param.radius', 'obj.param.tube',
  'obj.param.segU', 'obj.param.segV', 'obj.param.segX', 'obj.param.segY', 'obj.param.segZ',
  'obj.param.subdiv', 'obj.param.caps', 'obj.param.closed',
  // 图元名
  'obj.primitive.box', 'obj.primitive.plane', 'obj.primitive.uvSphere', 'obj.primitive.icoSphere',
  'obj.primitive.cylinder', 'obj.primitive.cone', 'obj.primitive.torus', 'obj.primitive.curve',
  // 计数与提示
  'obj.count', 'obj.countTruncated', 'obj.voxelApprox', 'obj.genError', 'obj.genErrorShort',
  'obj.budgetTitle', 'obj.budgetMsg',
  // 发射器与行为（Phase 1）
  'obj.sec.emitter', 'obj.sec.behaviors', 'obj.param.useEmitter', 'obj.param.placement',
  'obj.place.grid', 'obj.place.line', 'obj.place.ring', 'obj.place.disc',
  'obj.place.sphere', 'obj.place.cube', 'obj.place.volume', 'obj.place.point',
  'obj.param.cols', 'obj.param.rows', 'obj.param.spanX', 'obj.param.spanZ',
  'obj.param.count', 'obj.param.length', 'obj.param.size', 'obj.param.y',
  'obj.param.scale', 'obj.param.glow', 'obj.param.light', 'obj.param.life',
  'obj.param.axis', 'obj.param.amp', 'obj.param.freq', 'obj.param.speed', 'obj.param.amt',
  'obj.param.x', 'obj.param.z', 'obj.param.r', 'obj.param.g', 'obj.param.b',
  'obj.bhvAdd', 'obj.bhvUp', 'obj.bhvDown', 'obj.bhvRemove',
  'bhv.wave', 'bhv.spin', 'bhv.drift', 'bhv.pulse', 'bhv.spectrum',
  'obj.scriptChars',
  // 结构树里的物体行
  'objectTree.root.objects', 'objectTree.setParent', 'objectTree.parentNone',
  'objectTree.deleteWithChildrenTitle', 'objectTree.deleteWithChildrenMsg',
];
