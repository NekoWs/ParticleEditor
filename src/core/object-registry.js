// 物体类型注册表（旧物体线）：物体类型的唯一真源。
//
// 取代旧模型里散布在十几个文件的「id 前缀白名单」（g: / f: / c: / t:）。
// 合法性校验、轨道分量表、序列化字段、图节点类型、生成程序编译分支、i18n 键
// 全部从本表推导，新增一种物体只改这里 + 它自己的模块。
//
// 物体模型已从界面摘除，`registerObjectType` 在 src 内已无调用者（注册表运行时恒为空）；
// 保留原地待效果线收口时一并清理。

// 物体类型的能力声明。字段含义见 registerObjectType 的注释。
export const OBJECT_TYPES = new Map();

// 轨道 ids 前缀。物体一律 o:；摄像机沿用 c:（它不是物体，是视角定义）。
export const OBJ_ID_PREFIX = 'o:';
export const CAM_ID_PREFIX = 'c:';

const REQUIRED = ['id', 'label', 'outputs', 'defaultParams'];

// 物体类型 id 只允许小写字母与下划线：它会进文件、进 i18n 键、进编译分支。
const ID_RE = /^[a-z][a-z0-9_]*$/;

// 允许的输出类别。采样与图节点按这个过滤，拼错的输出会在注册时就报错。
export const KNOWN_OUTPUTS = new Set([
  'points',    // 点云（最终喂给发射/行为的都是它）
  'geometry',  // 面片几何（需经采样才成为点云）
  'asset',     // 无几何产物（文字/音频这类被引用的资产）
  'script',    // 脚本驱动的点云（函数对象的迁移目标）
]);

/**
 * 注册一种物体类型。重复 id 直接抛错（宁可启动就炸，也不要静默覆盖）。
 * @param {object} desc
 * @param {string} desc.id            稳定标识，写进文件
 * @param {string} desc.label         显示名（i18n 键，约定 obj.type.<id>）
 * @param {string} desc.outputs       见 KNOWN_OUTPUTS
 * @param {boolean} [desc.transform]  是否参与变换与轨道（默认 true）
 * @param {boolean} [desc.creatable]  是否出现在「添加」菜单（默认 true）
 * @param {boolean} [desc.needsMesh]  是否依赖网格资产
 * @param {string[]} [desc.samplers]  允许的采样方法（空 = 不采样）
 * @param {function} desc.defaultParams  () => 参数对象
 * @param {function} [desc.validate]     (params) => 错误信息数组（空数组 = 通过）
 * @param {function} [desc.buildMesh]    (params) => { positions, indices } 几何源
 * @param {function} [desc.buildPoints]  (params, ctx) => 点云（几何源以外的源）
 * @param {function} [desc.compile]      (obj, prog) => 生成程序片段
 */
export function registerObjectType(desc) {
  if (!desc || typeof desc !== 'object') throw new TypeError('registerObjectType 需要一个描述对象');
  for (const k of REQUIRED) {
    if (desc[k] == null) throw new Error(`物体类型缺少必填字段 ${k}`);
  }
  if (!ID_RE.test(desc.id)) throw new Error(`物体类型 id 不合法: ${desc.id}`);
  if (OBJECT_TYPES.has(desc.id)) throw new Error(`物体类型重复注册: ${desc.id}`);
  if (!KNOWN_OUTPUTS.has(desc.outputs)) throw new Error(`物体类型 ${desc.id} 的 outputs 未知: ${desc.outputs}`);
  if (typeof desc.defaultParams !== 'function') throw new Error(`物体类型 ${desc.id} 的 defaultParams 必须是函数`);
  if (desc.samplers) {
    for (const s of desc.samplers) {
      if (typeof s !== 'string') throw new Error(`物体类型 ${desc.id} 的 samplers 必须是字符串数组`);
    }
  }
  OBJECT_TYPES.set(desc.id, {
    transform: true,
    creatable: true,
    needsMesh: false,
    samplers: [],
    ...desc,
  });
  return OBJECT_TYPES.get(desc.id);
}

export function getObjectType(id) {
  return OBJECT_TYPES.get(id) || null;
}

// 未注册的类型不能建物体：调用方要先确认（UI 用它决定菜单项）。
export function hasObjectType(id) {
  return OBJECT_TYPES.has(id);
}

export function listObjectTypes() {
  return [...OBJECT_TYPES.values()];
}

// 「添加」菜单用的列表：按注册顺序，只列允许用户主动新建的。
export function creatableObjectTypes() {
  return listObjectTypes().filter(d => d.creatable);
}

/**
 * 该类型**接受**的参数键集合（用于拒绝拼错的键）。
 *
 * 为什么需要它：有的类型参数是**按取值变化**的——mesh 用 box 时有 width/height/depth，
 * 用 uvSphere 时有 radius/segU/segV。只靠 defaultParams() 的固定键集，球体的 radius
 * 会被判成「未知参数」。所以类型可以声明 paramKeys(params) 给出动态键集。
 *
 * 注意它只回答「能不能传」，不回答「必须传」——要求哪些键由 defaultParams() 决定
 * （否则球体会被要求提供 box 的 segX）。
 */
export function acceptedParamKeys(typeId, params) {
  const desc = getObjectType(typeId);
  if (!desc) throw new Error(`未知物体类型: ${typeId}`);
  if (typeof desc.paramKeys === 'function') {
    return new Set(desc.paramKeys(params || {}) || []);
  }
  return new Set(Object.keys(desc.defaultParams()));
}

// 参数按类型定义补默认值，并保留「当前取值下合法的」传入键。
// 用途：文件解析与面板回填——旧文件缺字段、多字段都不能带进模型。
export function normalizeParams(typeId, raw) {
  const desc = getObjectType(typeId);
  if (!desc) throw new Error(`未知物体类型: ${typeId}`);
  const out = { ...desc.defaultParams() };
  const accepted = acceptedParamKeys(typeId, raw);
  for (const k of accepted) {
    if (raw && Object.prototype.hasOwnProperty.call(raw, k) && raw[k] !== undefined) out[k] = raw[k];
  }
  return out;
}

/**
 * 参数校验：只拒绝**未知的键**，缺的键交给 normalizeParams 补默认值。
 * 返回归一化后的参数与错误列表，`errors` 为空时 `params` 一定是完整的。
 */
export function validateParams(typeId, params) {
  const desc = getObjectType(typeId);
  if (!desc) return [`未知物体类型: ${typeId}`];
  const errs = [];
  const accepted = acceptedParamKeys(typeId, params);
  for (const k of Object.keys(params || {})) {
    if (!accepted.has(k)) errs.push(`未知参数: ${k}`);
  }
  if (desc.validate) {
    const own = desc.validate(params || {}) || [];
    for (const e of own) errs.push(e);
  }
  return errs;
}

// 物体 id 前缀（轨道 ids 用）。物体一律 o:，摄像机 c:。
export function trackPrefixFor(kind) {
  return kind === 'camera' ? CAM_ID_PREFIX : OBJ_ID_PREFIX;
}

// 该类型的轨道是否支持某属性：transform=false 的物体只有它自己声明的属性。
// 现在只区分变换类与非变换类，属性白名单等接入图求值器时再细化。
export function trackableProps(typeId) {
  const desc = getObjectType(typeId);
  if (!desc) return [];
  return desc.transform ? ['pos', 'rot', 'spin', 'scl'] : [];
}

// 仅测试用：清空注册表。
export function _resetObjectTypes() {
  OBJECT_TYPES.clear();
}
