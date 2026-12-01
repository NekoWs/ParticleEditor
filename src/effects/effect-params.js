// 效果层的参数表（面板照它渲染）。数据规定：常用区 ≤12 个参数、常用∪高级=全部、
// 曲线只许挂在行为参数上（发射器/排布参数塞曲线会被悄悄编译成 0）。标签键 eff.param.<key> / eff.opt.<group>.<key>.<value>。

import { EMITTER_PARAMS, PLACEMENT_PARAMS, BEHAVIORS } from '../script/emitters.js';
import { LIGHT_FALLOFFS, activeLightFields } from '../script/particle-light.js';

// 形状数组与脚本 lightShape 使用同一顺序。点光只需要半径和衰减。
export function lightShapeParams(shape) {
  const fields = activeLightFields(shape).map((field, index) => ({
    ...field, index, type: 'number', numberOnly: true, labelKey: 'eff.light.' + field.key,
  }));
  fields.push({ key: 'falloff', index: 6, labelKey: 'eff.light.falloff', type: 'enum',
    options: LIGHT_FALLOFFS.map(value => ({ value, labelKey: 'eff.light.falloff.' + value })) });
  return fields;
}

// 常用区上限：模板/层面板的「常用」折叠区不能超过这个数
export const MAX_COMMON_PARAMS = 12;

// 哪些参数算「常用」——按「搭一个效果时真的会去调」来选，不是按字母序。
// 排布：形状相关的尺寸/数量；发射：数量/大小/寿命/速度/混合/颜色。
const COMMON_PLACEMENT = new Set(['count', 'cols', 'rows', 'length', 'radius', 'size', 'n', 'turns', 'spanX', 'spanZ', 'sizeX', 'sizeY', 'sizeZ']);
const COMMON_EMIT = new Set(['mode', 'count', 'scale', 'life', 'speed', 'glow', 'opacity']);

// 模型里额外登记、不在 emitters.js 参数表里的观感字段（见 effect-model.js 的 defaultEmit）。
// size/scale 是倍率，统一 -5..5（更大值在预览里无意义）；opacity 是层整体透明度（0..1，可挂关键帧轨道）。
const EXTRA_EMIT = {
  size: { def: 1, min: -5, max: 5, step: 0.01 },
  color: { def: '#ffffff', type: 'color' },
  opacity: { def: 1, min: 0, max: 1, step: 0.01 },
};

export const LABEL_PREFIX = 'eff.param.';
export const OPTION_LABEL_PREFIX = 'eff.opt.';

function defOf(key, def, group) {
  const out = {
    key,
    group,
    // 内联写 'eff.param.' + key（而不是用常量）：i18n 反查靠「引号前缀 + 加号」识别这类动态键，
    // 走常量会让这些标签被判成「没人引用」的残留文案。
    // def.label 是同键跨行为的例外（如 gravity.g=重力 与 spectrum.g=G 通道共用参数键 g）。
    labelKey: def.label || 'eff.param.' + key,
    def: def.def,
    min: def.min,
    max: def.max,
    step: def.step,
    int: def.int === true,
    type: def.type || 'number',
    // 对数滑块：数量这类跨数量级的参数（面板按三次方映射，低段细腻）
    log: def.log === true,
    // 曲线可用性：只有行为参数能为 true（数据规定见文件头）
    curve: group === 'behavior',
  };
  if (def.label) out.label = def.label;
  if (def.type === 'enum' || Array.isArray(def.options)) {
    out.type = 'enum';
    // 选项键带分组：同名枚举（如两种 mode）不带分组会撞键。
    out.options = (def.options || []).map(v => ({ value: v, labelKey: 'eff.opt.' + group + '.' + key + '.' + v }));
  }
  return out;
}

// 某排布的参数定义（mesh 排布的参数在 effect-model 里登记，这里照抄同一套键）
export function placementParams(type) {
  if (type === 'mesh') {
    return [
      defOf('meshId', { def: '', type: 'text' }, 'placement'),
      defOf('mode', { def: 'surface', type: 'enum', options: ['surface', 'edge', 'vertex'] }, 'placement'),
      defOf('count', { def: 256, min: 1, max: 50000, step: 1, int: true }, 'placement'),
    ];
  }
  const table = PLACEMENT_PARAMS[type] || {};
  return Object.entries(table).map(([k, d]) => defOf(k, d, 'placement'));
}

export function emitParams() {
  const base = Object.entries(EMITTER_PARAMS).map(([k, d]) => defOf(k, d, 'emit'));
  const extra = Object.entries(EXTRA_EMIT).map(([k, d]) => defOf(k, d, 'emit'));
  return [...base, ...extra];
}

export function behaviorParams(type) {
  const def = BEHAVIORS[type];
  if (!def) return [];
  return Object.entries(def.params).map(([k, d]) => defOf(k, d, 'behavior'));
}

// 一层 → { common, advanced }。common 只放「这个排布/层真正拥有的参数」，
// 而不是把全局常用表原样丢出来（否则 ring 上会出现 cols）。
export function layerParamGroups(layer) {
  const kind = layer && layer.kind === 'script' ? 'script' : 'emitter';
  if (kind === 'script') return { common: [], advanced: [] };
  const type = (layer.placement && layer.placement.type) || 'ring';
  const placement = placementParams(type);
  const emit = emitParams();
  const common = [];
  const advanced = [];
  // 同名参数只出现一次，排布优先：count 既在排布又在发射参数，不去重会出现两个「数量」滑块。
  const taken = new Set(placement.map(p => p.key));
  // 网格/格点数量由 cols×rows / n³ 决定，count 滑块无效不显示；数量动画走 emit.count 轨道。
  // mode 只留「一次铺满」一种，单选下拉无信息量，不显示。
  taken.add('mode');
  if (type === 'grid' || type === 'lattice' || type === 'pointset') taken.add('count');
  for (const p of placement) (COMMON_PLACEMENT.has(p.key) ? common : advanced).push(p);
  for (const p of emit) {
    if (taken.has(p.key)) continue;
    (COMMON_EMIT.has(p.key) ? common : advanced).push(p);
  }
  return { common, advanced };
}

// 面板自查：用到的标签键还没翻译的列表（接面板时断言为空）。
// scope: 'panel'（默认）= 面板渲染的；'all' = 连行为参数一起查。
export function missingLabels(langs, scope = 'panel') {
  const zh = (langs && langs.zh) || {};
  const en = (langs && langs.en) || {};
  const need = new Set();
  const add = p => {
    need.add(p.labelKey);
    for (const o of p.options || []) need.add(o.labelKey);
  };
  for (const type of Object.keys(PLACEMENT_PARAMS)) for (const p of placementParams(type)) add(p);
  for (const p of placementParams('mesh')) add(p);
  for (const p of emitParams()) add(p);
  if (scope === 'all') {
    for (const type of Object.keys(BEHAVIORS)) for (const p of behaviorParams(type)) add(p);
  }
  return [...need].filter(k => !(k in zh) || !(k in en)).sort();
}

// 层里所有参数的 key → 定义（面板按 key 找 min/max/step 用）
export function paramIndex(layer) {
  const { common, advanced } = layerParamGroups(layer);
  const out = {};
  for (const p of [...common, ...advanced]) out[p.key] = p;
  return out;
}
