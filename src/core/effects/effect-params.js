// 效果层的参数模式（阶段 2 的面板照着它渲染，不自己拼键名）。
//
// 为什么单独一层：面板是「易用性」最容易被搞坏的地方——参数一多就变成工业软件。
// 所以这里把三条硬约束写成数据 + 断言（见 test/effect-params.test.js）：
// 1. **常用区同屏不超过 12 个参数**（`MAX_COMMON_PARAMS`）：超了就是没瘦身，回去砍。
// 2. **常用 ∪ 高级 = 全部参数**：不许有参数被悄悄藏起来（藏起来 = 用户以为调不了）。
// 3. **曲线只允许落在行为参数上**：编译链唯一认曲线的入口是行为参数（emit-compile 的 num()），
//    发射器/排布参数走 F()，塞曲线会被静默编译成 0 —— 所以 `curve` 标记必须与事实一致。
//
// 标签键命名：`eff.param.<key>`（枚举选项 `eff.opt.<key>.<value>`）。
// 这是**新线自己的命名空间**：旧的 `fx.param.*` / `obj.param.*` 属于函数对象预置与物体模型。
// 翻译在接面板时补（`missingLabels()` 用来自查，别让面板显示成裸键名）。

import { EMITTER_PARAMS, PLACEMENT_PARAMS, BEHAVIORS } from '../script/emitters.js';

// 常用区上限：模板/层面板的「常用」折叠区不能超过这个数
export const MAX_COMMON_PARAMS = 12;

// 哪些参数算「常用」——按「搭一个效果时真的会去调」来选，不是按字母序。
// 排布：形状相关的尺寸/数量；发射：数量/大小/寿命/速度/混合/颜色。
const COMMON_PLACEMENT = new Set(['count', 'cols', 'rows', 'length', 'radius', 'size', 'n', 'turns', 'spanX', 'spanZ', 'sizeX', 'sizeY', 'sizeZ']);
const COMMON_EMIT = new Set(['mode', 'count', 'scale', 'life', 'speed', 'glow', 'opacity']);

// 模型里额外登记、不在 emitters.js 参数表里的观感字段（见 effect-model.js 的 defaultEmit）
// size/scale 是倍率，统一 -5..5（用户实测：过大的值在预览里没有意义）；
// opacity 是层的整体透明度（0..1，可挂关键帧轨道）。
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
    // 内联写 'eff.param.' + key（而不是用常量）：i18n 反向校验靠「引号前缀 + 加号」识别动态键族，
    // 走常量会让这些标签被判成「没人引用」的残留文案。
    // def.label 是**同键跨行为**的例外（如 gravity.g=重力 与 spectrum.g=G 通道共用参数键 g）。
    labelKey: def.label || 'eff.param.' + key,
    def: def.def,
    min: def.min,
    max: def.max,
    step: def.step,
    int: def.int === true,
    type: def.type || 'number',
    // 对数滑块：数量这类跨数量级的参数（面板按三次方映射，低段细腻）
    log: def.log === true,
    // 曲线可用性：只有行为参数能为 true（见文件头第 3 条）
    curve: group === 'behavior',
  };
  if (def.label) out.label = def.label;
  if (def.type === 'enum' || Array.isArray(def.options)) {
    out.type = 'enum';
    // 选项键带**分组**：发射方式的 mode（all/bursts/spawn）与 mesh 排布的 mode（surface/edge/vertex）
    // 同名，不带分组就会撞键（撞了之后两边显示同一段文案，还查不出来）。
    out.options = (def.options || []).map(v => ({ value: v, labelKey: 'eff.opt.' + group + '.' + key + '.' + v }));
  }
  return out;
}

// 某排布的参数定义（第 10 种 mesh 排布的参数在 effect-model 里登记，这里照抄同一套键）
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
  // size 不在 EMITTER_PARAMS 里，但要排在前面的常用区内部顺序上没差别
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
  // 同名参数只出现一次：排布优先。`count` 既在排布（ring/disc 的点数）又在发射参数（缺省数量）里，
  // 不去重的话面板会并排出现两个「数量」滑块（测试抓到的真实问题）。
  const taken = new Set(placement.map(p => p.key));
  // 网格/格点的数量由 cols×rows / n³ 决定，发射参数的 count 滑块**没有效果**——
  // 没用的滑块不许显示（用户实测反馈「只会给用户带来困扰」）。数量动画走 emit.count 轨道。
  // mode 只留「一次铺满」一种（用户实测后删除分批爆发/持续补粒），单选下拉没有任何信息量 → 不显示。
  taken.add('mode');
  if (type === 'grid' || type === 'lattice') taken.add('count');
  for (const p of placement) (COMMON_PLACEMENT.has(p.key) ? common : advanced).push(p);
  for (const p of emit) {
    if (taken.has(p.key)) continue;
    (COMMON_EMIT.has(p.key) ? common : advanced).push(p);
  }
  return { common, advanced };
}

// 面板自查：schema 里用到的标签键有哪些还没翻译（接面板时断言为空）。
// scope：
//   'panel'（默认）= 面板真正渲染的那些（排布 + 发射 + 观感）；
//   'all' = 连行为参数一起查（行为面板在阶段 3 做，现在还没渲染它们的标签）。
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
