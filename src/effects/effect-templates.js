// 内置效果模板：点一下插入成普通效果（normalizeEffect/validateProject 能收）。
// 约束：每模板参数 5–8 个、每个参数须落到编译支持的字段（发射器/排布参数不能挂曲线）；additive 已由播放端完整支持。

import { EMITTER_COUNT_MAX } from '../script/emitters.js';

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
      { key: 'count', labelKey: 'tpl.p.count', def: 96, min: 8, max: EMITTER_COUNT_MAX, step: 8, int: true },
      { key: 'spinSpeed', labelKey: 'tpl.p.spinSpeed', def: 45, min: -720, max: 720, step: 5 },
      { key: 'expand', labelKey: 'tpl.p.expand', def: 2.5, min: 0, max: 64, step: 0.1 },
      { key: 'size', labelKey: 'tpl.p.size', def: 0.35, min: -5, max: 5, step: 0.01 },
      { key: 'life', labelKey: 'tpl.p.life', def: 3, min: 0.1, max: 60, step: 0.001 },
      { key: 'color', labelKey: 'tpl.p.color', def: '#8fd0ff', type: 'color' },
      { key: 'duration', labelKey: 'tpl.p.duration', def: 4000, min: 200, max: 60000, step: 100, int: true },
    ],
    build(p) {
      const radius = num(p.radius, 2, 0.2, 24);
      const count = Math.round(num(p.count, 96, 8, EMITTER_COUNT_MAX));
      const spin = num(p.spinSpeed, 45, -720, 720);
      const expand = num(p.expand, 2.5, 0, 64);
      const size = num(p.size, 0.35, -5, 5);
      const life = Math.round(num(p.life, 3, 0.1, 60) * 1000);
      const duration = Math.round(num(p.duration, 4000, 200, 60000));
      // 双层反向自转 + 高阻尼小半径展开：粒子贴圈扩散而非四散冲淡
      const outer = Math.max(8, Math.round(count * 2 / 3));
      const inner = count - outer;
      const ringLayer = (name, cnt, r, y, spd) => ({
        kind: 'emitter', name, enabled: true, blend: 'additive',
        placement: { type: 'ring', params: { count: cnt, radius: r, y } },
        emit: { mode: 'all', count: cnt, scale: size, glow: true, life, seed: 7 },
        uv: { texture: '', mode: 'static', cols: 1, rows: 1, fps: 12 },
        behaviors: [
          { type: 'spin', on: true, params: { axis: 'y', speed: spd } },
          // 展开：径向初速（曲线渐强）+ 高阻尼（0.96）贴圈扩散而不是飞走
          { type: 'spray', on: true, params: { speed: ramp(expand * 0.06, expand * 0.7, duration), spread: 0.12 } },
          { type: 'drag', on: true, params: { factor: 0.96 } },
        ],
        curves: [],
      });
      return {
        id: 'fx1', name: '魔法阵', start: 0, duration,
        layers: [
          ringLayer('外环', outer, radius, 0, spin),
          ringLayer('内环', inner, radius * 0.62, 0.12, -spin * 1.4),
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
      { key: 'count', labelKey: 'tpl.p.count', def: 640, min: 16, max: EMITTER_COUNT_MAX, step: 16, int: true },
      { key: 'pulseAmp', labelKey: 'tpl.p.pulseAmp', def: 0.12, min: 0, max: 2, step: 0.01 },
      { key: 'pulseSpeed', labelKey: 'tpl.p.pulseSpeed', def: 1.6, min: 0, max: 16, step: 0.1 },
      { key: 'size', labelKey: 'tpl.p.size', def: 0.22, min: -5, max: 5, step: 0.01 },
      { key: 'color', labelKey: 'tpl.p.color', def: '#7fe3c8', type: 'color' },
      { key: 'duration', labelKey: 'tpl.p.duration', def: 3000, min: 200, max: 60000, step: 100, int: true },
    ],
    build(p) {
      const radius = num(p.radius, 2.4, 0.2, 24);
      const count = Math.round(num(p.count, 640, 16, EMITTER_COUNT_MAX));
      const amp = num(p.pulseAmp, 0.12, 0, 2);
      const pulseSpeed = num(p.pulseSpeed, 1.6, 0, 16);
      const size = num(p.size, 0.22, -5, 5);
      const duration = Math.round(num(p.duration, 3000, 200, 60000));
      // 呼吸 = emit.scale 关键帧轨道做周期起伏（pulse 行为已删）
      const loopKf = [];
      const period = Math.max(200, Math.round(3000 / Math.max(0.2, pulseSpeed)));
      for (let i = 0; i <= 8; i++) {
        const t = Math.round(period * i / 8);
        loopKf.push([t, Math.round((size * (1 + amp * Math.sin(i / 8 * 6.2831853))) * 1000) / 1000]);
      }
      return {
        id: 'fx1', name: '护盾', start: 0, duration,
        layers: [
          {
            kind: 'emitter', name: '球壳', enabled: true, blend: 'additive',
            placement: { type: 'sphere', params: { count, radius, place: 'hash', turns: 8 } },
            emit: { mode: 'all', count, scale: size, glow: true, life: -1, seed: 11 },
            uv: { texture: '', mode: 'static', cols: 1, rows: 1, fps: 12 },
            behaviors: [
              { type: 'spin', on: true, params: { axis: 'y', speed: 12 } },
            ],
            curves: [],
            tracks: { 'emit.scale': { kf: loopKf } },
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
