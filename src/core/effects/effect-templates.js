// 内置效果模板（共识 4：模板**代码内置**，点一下插入成一个普通效果，不引入新格式）。
//
// 设计出处：docs/effect-authoring-redesign.md §5.2（阶段 2 竖切）。
// 硬性约束（都写在测试里）：
// 1. 每个模板的参数 **5–8 个**——模板是「一键得到好看的东西」，不是第二个参数面板。
// 2. 每个参数都必须真的落到编译链支持的字段上（行为参数可以挂曲线，发射器/排布参数不行；
//    排布在 setup() 里只算一次，所以「半径随时间变大」原理上不成立，展开只能靠行为 spray）。
// 3. build() 产出的就是普通效果（`normalizeEffect` 能收、`validateProject` 没有 error），
//    插入之后用户改任何参数都和手搭的效果一样。
//
// 注意：模板里的 blend 用 'additive'（魔法阵的高亮靠它），而 additive 需要播放端新增管线
// （§5.3 第 2 条）。在播放端就位前，导出骨架会对 additive **显式报错**——这是有意的，
// 不是 bug：宁可导不出去并说清楚，也不要导出一个「看起来有光、实际没有」的效果。

const num = (v, d, min, max) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return d;
  return Math.min(max != null ? max : Infinity, Math.max(min != null ? min : -Infinity, n));
};

// 曲线：keys 从 from → to 匀速升（挂在**行为参数**上才有效）
const ramp = (from, to, ms) => ({ type: 'keys', keys: [[0, from], [Math.max(1, Math.round(ms)), to]] });

export const EFFECT_TEMPLATES = [
  {
    id: 'magic-circle',
    nameKey: 'tpl.magicCircle',
    descKey: 'tpl.magicCircle.desc',
    params: [
      { key: 'radius', labelKey: 'tpl.p.radius', def: 2, min: 0.2, max: 24, step: 0.1 },
      { key: 'count', labelKey: 'tpl.p.count', def: 96, min: 8, max: 2048, step: 8, int: true },
      { key: 'spinSpeed', labelKey: 'tpl.p.spinSpeed', def: 45, min: -720, max: 720, step: 5 },
      { key: 'expand', labelKey: 'tpl.p.expand', def: 2.5, min: 0, max: 64, step: 0.1 },
      { key: 'size', labelKey: 'tpl.p.size', def: 0.35, min: 0.02, max: 4, step: 0.01 },
      { key: 'life', labelKey: 'tpl.p.life', def: 3000, min: 100, max: 60000, step: 100, int: true },
      { key: 'color', labelKey: 'tpl.p.color', def: '#8fd0ff', type: 'color' },
      { key: 'duration', labelKey: 'tpl.p.duration', def: 4000, min: 200, max: 60000, step: 100, int: true },
    ],
    build(p) {
      const radius = num(p.radius, 2, 0.2, 24);
      const count = Math.round(num(p.count, 96, 8, 2048));
      const spin = num(p.spinSpeed, 45, -720, 720);
      const expand = num(p.expand, 2.5, 0, 64);
      const size = num(p.size, 0.35, 0.02, 4);
      const life = Math.round(num(p.life, 3000, 100, 60000));
      const duration = Math.round(num(p.duration, 4000, 200, 60000));
      // 观感（用户实测反馈「只是一个逐渐消失的环」）：改成双层反向自转 + 呼吸脉动，
      // 淡出留 floor 不再归零；展开用高阻尼小半径，粒子贴圈走而不是四散冲淡。
      const outer = Math.max(8, Math.round(count * 2 / 3));
      const inner = count - outer;
      const ringLayer = (name, cnt, r, y, spd, pulseAmp, pulseSpd, floor) => ({
        kind: 'emitter', name, enabled: true, blend: 'additive',
        placement: { type: 'ring', params: { count: cnt, radius: r, y } },
        emit: { mode: 'all', count: cnt, scale: size, glow: true, life, seed: 7 },
        uv: { texture: '', mode: 'static', cols: 1, rows: 1, fps: 12 },
        behaviors: [
          { type: 'spin', on: true, params: { axis: 'y', speed: spd } },
          // 呼吸脉动：整圈一起变大变小（行为 pulse 作用于 scale）
          { type: 'pulse', on: true, params: { amt: pulseAmp, speed: pulseSpd } },
          // 原子化组合（行为列表式）：spray 给径向初速 → drag 衰减 → clampR 封顶在近目标半径，
          // 粒子贴圈扩散而不是飞走（用户实测「魔法阵不够好看」的观感修正）。
          { type: 'spray', on: true, params: { speed: ramp(expand * 0.06, expand * 0.7, duration), spread: 0.12 } },
          { type: 'drag', on: true, params: { factor: 0.96 } },
          { type: 'clampR', on: true, params: { maxR: Math.max(3, r * 1.8) } },
          // 收尾淡出：留 floor，不归零
          { type: 'fade', on: true, params: { period: duration, floor } },
        ],
        curves: [],
      });
      return {
        id: 'fx1', name: '魔法阵', start: 0, duration,
        layers: [
          ringLayer('外环', outer, radius, 0, spin, 0.25, 1.2, 0.2),
          ringLayer('内环', inner, radius * 0.62, 0.12, -spin * 1.4, 0.35, 1.7, 0.3),
        ],
      };
    },
  },
  {
    id: 'shield',
    nameKey: 'tpl.shield',
    descKey: 'tpl.shield.desc',
    params: [
      { key: 'radius', labelKey: 'tpl.p.radius', def: 2.4, min: 0.2, max: 24, step: 0.1 },
      { key: 'count', labelKey: 'tpl.p.count', def: 640, min: 16, max: 4096, step: 16, int: true },
      { key: 'pulseAmp', labelKey: 'tpl.p.pulseAmp', def: 0.12, min: 0, max: 2, step: 0.01 },
      { key: 'pulseSpeed', labelKey: 'tpl.p.pulseSpeed', def: 1.6, min: 0, max: 16, step: 0.1 },
      { key: 'size', labelKey: 'tpl.p.size', def: 0.22, min: 0.02, max: 4, step: 0.01 },
      { key: 'color', labelKey: 'tpl.p.color', def: '#7fe3c8', type: 'color' },
      { key: 'duration', labelKey: 'tpl.p.duration', def: 3000, min: 200, max: 60000, step: 100, int: true },
    ],
    build(p) {
      const radius = num(p.radius, 2.4, 0.2, 24);
      const count = Math.round(num(p.count, 640, 16, 4096));
      const amp = num(p.pulseAmp, 0.12, 0, 2);
      const pulseSpeed = num(p.pulseSpeed, 1.6, 0, 16);
      const size = num(p.size, 0.22, 0.02, 4);
      const duration = Math.round(num(p.duration, 3000, 200, 60000));
      return {
        id: 'fx1', name: '护盾', start: 0, duration,
        layers: [
          {
            kind: 'emitter', name: '球壳', enabled: true, blend: 'additive',
            placement: { type: 'sphere', params: { count, radius, place: 'hash', turns: 8 } },
            emit: { mode: 'all', count, scale: size, glow: true, life: -1, seed: 11 },
            uv: { texture: '', mode: 'static', cols: 1, rows: 1, fps: 12 },
            behaviors: [
              // 呼吸：pulse 的 amt 挂曲线会变成「渐强」，这里要的是周期起伏 → 用 sine 曲线
              { type: 'pulse', on: true, params: { amt: { type: 'sine', base: amp, amp, periodMs: Math.max(200, Math.round(3000 / Math.max(0.2, pulseSpeed))), phase: 0 }, speed: pulseSpeed } },
              { type: 'spin', on: true, params: { axis: 'y', speed: 12 } },
            ],
            curves: [],
          },
        ],
      };
    },
  },
];

export function findTemplate(id) {
  return EFFECT_TEMPLATES.find(t => t.id === id) || null;
}

// 模板参数的缺省值（面板首次渲染用）
export function templateDefaults(tpl) {
  const out = {};
  for (const p of tpl.params) out[p.key] = p.def;
  return out;
}

// 按模板造一个效果；未知 id 返回 null（调用方好判断），参数缺失一律走缺省。
export function buildFromTemplate(id, params = {}) {
  const tpl = findTemplate(id);
  if (!tpl) return null;
  return tpl.build({ ...templateDefaults(tpl), ...params });
}
