// 内置效果模板：点一下插入成普通效果（normalizeEffect/validateProject 能收）。
// 约束：每模板参数 5–8 个、每个参数须落到编译支持的字段（发射器/排布参数不能挂曲线；
// 脚本层参数走暴露变量 vars，可进容器）；additive 已由播放端完整支持。

import { EMITTER_COUNT_MAX } from '../script/emitters.js';
import { t } from '../i18n/i18n.js';
import { DRAW_PRESETS } from './draw-presets.js';
import { mergeEffectTextures } from './effect-textures.js';
import { SPECTRAL_ORBIT_SOURCE } from './spectral-orbit.js';

const num = (v, d, min, max) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return d;
  return Math.min(max != null ? max : Infinity, Math.max(min != null ? min : -Infinity, n));
};

// 曲线：keys 从 from → to 匀速升（挂在**行为参数**上才有效）
const ramp = (from, to, ms) => ({ type: 'keys', keys: [[0, from], [Math.max(1, Math.round(ms)), to]] });

const spectralOrbitParams = [
  { key: 'radius', labelKey: 'tpl.p.radius', def: 4.4, min: 0.5, max: 24, step: 0.1 },
  { key: 'particleCount', labelKey: 'tpl.p.count', def: 1440, min: 120, max: 6000, step: 40, int: true },
  { key: 'hue', labelKey: 'tpl.p.hue', def: 0.63, min: 0, max: 1, step: 0.01 },
  { key: 'wave', labelKey: 'tpl.p.wave', def: 0.23, min: 0, max: 1, step: 0.01 },
  { key: 'spinSpeed', labelKey: 'tpl.p.spinSpeed', def: 45, min: -360, max: 360, step: 5 },
  { key: 'pointSize', labelKey: 'tpl.p.size', def: 0.41, min: 0.05, max: 2, step: 0.01 },
  { key: 'duration', labelKey: 'tpl.p.duration', def: 8000, min: 200, max: 60000, step: 100, int: true },
];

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
        emit: { mode: 'all', count: cnt, scale: size, color: p.color, glow: true, life, seed: 7 },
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
            emit: { mode: 'all', count, scale: size, color: p.color, glow: true, life: -1, seed: 11 },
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
  {
    id: 'converge-cast',
    nameKey: 'tpl.convergeCast',
    descKey: 'tpl.convergeCast.desc',
    params: [
      { key: 'duration', labelKey: 'tpl.p.duration', def: 5200, min: 800, max: 60000, step: 100, int: true },
      { key: 'count', labelKey: 'tpl.p.count', def: 900, min: 120, max: 12000, step: 60, int: true },
      { key: 'radius', labelKey: 'tpl.p.radius', def: 4, min: 0.5, max: 40, step: 0.1 },
      { key: 'gravity', labelKey: 'tpl.p.gravity', def: 26, min: 2, max: 300, step: 0.5 },
      { key: 'fireMs', labelKey: 'tpl.p.fireMs', def: 2860, min: 400, max: 60000, step: 50, int: true },
      { key: 'beamSpeed', labelKey: 'tpl.p.beamSpeed', def: 42, min: 4, max: 160, step: 0.5 },
      { key: 'beamLen', labelKey: 'tpl.p.beamLen', def: 22, min: 2, max: 96, step: 0.5 },
      { key: 'size', labelKey: 'tpl.p.size', def: 0.44, min: -5, max: 5, step: 0.01 },
    ],
    build(p) {
      const duration = Math.round(num(p.duration, 5200, 800, 60000));
      const count = Math.round(num(p.count, 900, 120, 12000));
      const radius = num(p.radius, 4, 0.5, 40);
      const gravity = num(p.gravity, 26, 2, 300);
      // 开火时刻夹在效果时长内（至少留 300ms 给光柱）
      const fireMs = Math.round(Math.min(duration - 300, Math.max(400, num(p.fireMs, 2860, 400, 60000))));
      const beamSpeed = num(p.beamSpeed, 42, 4, 160);
      const beamLen = num(p.beamLen, 22, 2, 96);
      const size = num(p.size, 0.44, -5, 5);
      return {
        id: 'fx1', name: '汇聚施法', start: 0, duration,
        // 阶段拆成三个图层：时间轴树里能分开看/关每阶段，变量各层各自注入
        layers: [
          {
            kind: 'script', name: '汇聚粒子', enabled: true, blend: 'additive',
            source: convergeGatherSource(),
            vars: [
              { name: 'mc', base: count },
              { name: 'rr', base: radius },
              { name: 'gv', base: gravity },
              { name: 'fms', base: fireMs },
              { name: 'sz', base: size },
            ],
          },
          {
            kind: 'script', name: '引力球', enabled: true, blend: 'additive',
            source: convergeBallSource(),
            vars: [
              { name: 'fms', base: fireMs },
              { name: 'sz', base: size },
            ],
          },
          {
            kind: 'script', name: '开火光柱', enabled: true, blend: 'additive',
            source: convergeFireSource(),
            vars: [
              { name: 'fms', base: fireMs },
              { name: 'bs', base: beamSpeed },
              { name: 'bl', base: beamLen },
              { name: 'sz', base: size },
            ],
          },
        ],
      };
    },
  },
  {
    id: 'spectral-orbit',
    nameKey: 'tpl.spectralOrbit',
    descKey: 'tpl.spectralOrbit.desc',
    params: spectralOrbitParams,
    build(p) {
      const values = spectralOrbitParams.map(({ key, def, min, max, int }) => {
        const value = num(p[key], def, min, max);
        return { name: key, base: int ? Math.round(value) : value };
      });
      const duration = values.find(({ name }) => name === 'duration').base;
      const name = t('tpl.spectralOrbit');
      return {
        id: 'fx1', name, start: 0, duration,
        layers: [{ kind: 'script', name, enabled: true, blend: 'additive', source: SPECTRAL_ORBIT_SOURCE,
          vars: values.filter(({ name }) => name !== 'duration') }],
      };
    },
  },
];

// 汇聚施法的脚本层源码：三个阶段拆成三个图层（时间轴树里每条效果下能看到 3 行层）——
// 汇聚层（登场 + 引力汇聚 + 拖尾）、引力球层（中心球 + 开火闪光）、开火层（光柱 + 反冲 + 冲击环）。
// 各层独立跑自己的粒子（this.particles 是层内的），阶段协作靠同一组变量（fms/bs/bl/sz）与 this.time。
// 汇聚层：亮紫粒子在球壳深处渐次登场（由小变大），切向初速配合软核引力落进绕核轨道；
// 拖尾 = 预铺槽位池按时间错位快照粒子位置（粒子数恒定，不运行时 spawn/kill）。
function convergeGatherSource() {
  return [
    '// 汇聚层：亮紫粒子渐生登场 → 引力汇聚成绕核轨道；拖尾 = 槽位池错位快照',
    'let __fxLastT = -50',
    'func setup() {',
    '  let i = 0',
    '  while (i < mc) {',
    '    let h1 = hash(0, i * 8 + 1)',
    '    let h2 = hash(0, i * 8 + 2)',
    '    let h3 = hash(0, i * 8 + 3)',
    '    let h4 = hash(0, i * 8 + 4)',
    '    let h5 = hash(0, i * 8 + 5)',
    '    let zz = h1 * 2 - 1',
    '    let rr2 = sqrt(max(0, 1 - zz * zz))',
    '    let aa = 6.2831853 * h2',
    '    let rad = rr * (0.55 + 0.45 * h3)',
    '    let dx = rr2 * cos(aa)',
    '    let dy = zz',
    '    let dz = rr2 * sin(aa)',
    '    let tl = sqrt(max(0.000001, dx * dx + dz * dz))',
    '    let tx = -dz / tl',
    '    let tz = dx / tl',
    '    if (tl < 0.25) {',
    '      tx = 1',
    '      tz = 0',
    '    }',
    '    let vc = sqrt(max(0.001, gv / rad))',
    '    let vk = 0.5 + 0.55 * h4',
    '    let vr2 = 0.32 * h5',
    '    let p = this.spawn({',
    '      pos: [dx * rad, dy * rad, dz * rad],',
    '      color: [0.38 + 0.18 * h5, 0.12 + 0.09 * h4, 1, 0],',
    '      velocity: [tx * vc * vk - dx * vc * vr2, (h5 - 0.5) * vc * 0.5, tz * vc * vk - dz * vc * vr2],',
    '      scale: 0,',
    '      glow: true,',
    '      life: -1',
    '    })',
    '    p.kind = 0',
    '    p.sd = i * 1100 / max(1, mc)',
    '    p.px = dx * rad',
    '    p.py = dy * rad',
    '    p.pz = dz * rad',
    '    p.vx = tx * vc * vk - dx * vc * vr2',
    '    p.vy = (h5 - 0.5) * vc * 0.5',
    '    p.vz = tz * vc * vk - dz * vc * vr2',
    '    i = i + 1',
    '  }',
    '  i = 0',
    '  while (i < mc * 8) {',
    '    let p = this.spawn({',
    '      pos: [0, 0, 0],',
    '      color: [0.35, 0.16, 1, 0],',
    '      scale: 0,',
    '      glow: true,',
    '      life: -1',
    '    })',
    '    p.kind = 1',
    '    p.tk = mod(i, mc)',
    '    p.so = hash(0, i * 8 + 7) * 70',
    '    p.cur = -1',
    '    p.t0 = -9999',
    '    p.px = 0',
    '    p.py = 0',
    '    p.pz = 0',
    '    p.vx = 0',
    '    p.vy = 0',
    '    p.vz = 0',
    '    i = i + 1',
    '  }',
    '}',
    'func process() {',
    '  let dt = this.time - __fxLastT',
    '  if (__fxLastT < 0) {',
    '    dt = 50',
    '  }',
    '  __fxLastT = this.time',
    '  if (dt > 100) {',
    '    dt = 100',
    '  }',
    '  let t0 = this.time',
    '  let gulp = 1 + 1.15 * smoothstep(fms - 480, fms, t0)',
    '  let absorb = smoothstep(fms, fms + 240, t0)',
    '  for (const p of this.particles) {',
    '    if (p.kind == 0) {',
    '      let m_vis = 0',
    '      if (t0 >= p.sd) {',
    '        m_vis = smoothstep(p.sd, p.sd + 700, t0)',
    '      }',
    '      let m_dx = 0 - p.px',
    '      let m_dy = 0 - p.py',
    '      let m_dz = 0 - p.pz',
    '      let m_r2 = m_dx * m_dx + m_dy * m_dy + m_dz * m_dz',
    '      let m_r = sqrt(max(0.000001, m_r2))',
    '      let m_a = min(55, gv * gulp / (m_r2 + 1.6))',
    '      let m_f = m_a * dt / 1000',
    '      let m_dk = max(0, 1 - 0.18 * dt / 1000)',
    '      let m_nvx = (p.vx + m_dx / m_r * m_f) * m_dk',
    '      let m_nvy = (p.vy + m_dy / m_r * m_f) * m_dk',
    '      let m_nvz = (p.vz + m_dz / m_r * m_f) * m_dk',
    '      p.vx = m_nvx',
    '      p.vy = m_nvy',
    '      p.vz = m_nvz',
    '      p.px = p.px + m_nvx * dt / 1000',
    '      p.py = p.py + m_nvy * dt / 1000',
    '      p.pz = p.pz + m_nvz * dt / 1000',
    '      p.pos = [p.px, p.py, p.pz]',
    '      p.scale = sz * 1.25 * m_vis * m_vis * m_vis * (1 - 0.5 * smoothstep(fms - 400, fms - 40, t0)) * (1 - 0.82 * absorb)',
    '      p.color = [p.color.r, p.color.g, p.color.b, 0.55 * m_vis * (1 - 0.45 * smoothstep(fms - 400, fms - 40, t0)) * (1 - absorb)]',
    '    } else {',
    '      let m2 = this.particles[p.tk]',
    '      let t_s = mod(floor((t0 + p.so) / 70), 8)',
    '      if (t_s != p.cur) {',
    '        p.cur = t_s',
    '        p.t0 = t0',
    '        p.px = m2.px',
    '        p.py = m2.py',
    '        p.pz = m2.pz',
    '        p.vx = m2.vx',
    '        p.vy = m2.vy',
    '        p.vz = m2.vz',
    '      }',
    '      let t_age = t0 - p.t0',
    '      let t_fade = max(0, 1 - t_age / 550)',
    '      let t_mv = 0',
    '      if (m2.scale > 0.001) {',
    '        t_mv = 1',
    '      }',
    '      if (t_fade <= 0.001 || t_mv == 0) {',
    '        p.scale = 0',
    '        p.color = [p.color.r, p.color.g, p.color.b, 0]',
    '      } else {',
    '        let t_dk = max(0, 1 - 0.15 * dt / 1000)',
    '        p.vx = p.vx * t_dk',
    '        p.vy = p.vy * t_dk',
    '        p.vz = p.vz * t_dk',
    '        p.px = p.px + p.vx * dt / 1000',
    '        p.py = p.py + p.vy * dt / 1000',
    '        p.pz = p.pz + p.vz * dt / 1000',
    '        p.pos = [p.px, p.py, p.pz]',
    '        p.scale = sz * 1.4 * t_fade * (1 - absorb)',
    '        p.color = [p.color.r, p.color.g, p.color.b, 0.4 * t_fade * (1 - absorb)]',
    '      }',
    '    }',
    '  }',
    '}',
  ].join('\n');
}

// 引力球层：小壳 + 热核，绕 y 缓慢自转、呼吸；开火瞬间半径膨胀 + 内核过曝脉冲，尾声缓慢淡出。
function convergeBallSource() {
  return [
    '// 引力球层：中心球自转 + 呼吸；开火瞬间闪光膨胀（fms/sz 由模板注入）',
    'let __fxLastT = -50',
    'func setup() {',
    '  let i = 0',
    '  while (i < 280) {',
    '    let h1 = hash(0, i * 8 + 1)',
    '    let h2 = hash(0, i * 8 + 2)',
    '    let inner = 0',
    '    if (i >= 210) {',
    '      inner = 1',
    '    }',
    '    let p = this.spawn({',
    '      pos: [0, 0, 0],',
    '      color: inner == 1 ? [0.9, 0.86, 1, 0] : [0.6, 0.44, 1, 0],',
    '      scale: 0,',
    '      glow: true,',
    '      life: -1',
    '    })',
    '    p.kind = 0',
    '    p.oi = inner',
    '    p.oa = h1 * 6.2831853',
    '    p.oy = h2 * 2 - 1',
    '    i = i + 1',
    '  }',
    '}',
    'func process() {',
    '  let dt = this.time - __fxLastT',
    '  if (__fxLastT < 0) {',
    '    dt = 50',
    '  }',
    '  __fxLastT = this.time',
    '  if (dt > 100) {',
    '    dt = 100',
    '  }',
    '  let t0 = this.time',
    '  let wv = t0 - fms',
    '  let flash = 1',
    '  if (wv > 0) {',
    '    flash = 1 + 4.2 * exp(-wv / 80)',
    '  }',
    '  for (const p of this.particles) {',
    '    let o_gr = smoothstep(0, 900, t0)',
    '    let o_pu = 1 + 0.22 * sin(t0 / 160 + p.oa)',
    '    p.oa = p.oa + 1.7 * dt / 1000',
    '    let o_r = 0.6 * (0.7 + 0.3 * flash)',
    '    if (p.oi == 1) {',
    '      o_r = 0.32 * (0.7 + 0.3 * flash)',
    '    }',
    '    p.pos = [cos(p.oa) * o_r, p.oy * o_r, sin(p.oa) * o_r]',
    '    let o_s = o_gr * o_pu * min(1.4, flash) * 1.25',
    '    if (p.oi == 1) {',
    '      o_s = o_s * 1.15',
    '      if (wv > 0) {',
    '        o_s = o_s * (1 + 1.5 * exp(-wv / 120))',
    '      }',
    '    }',
    '    p.scale = sz * o_s',
    '    let o_a = 0.8 * o_gr * min(2, flash)',
    '    if (p.oi == 1) {',
    '      o_a = 0.9 * o_gr * min(1.8, flash)',
    '    }',
    '    p.color = [p.color.r, p.color.g, p.color.b, o_a * (1 - 0.6 * smoothstep(this.duration - 900, this.duration, t0))]',
    '  }',
    '}',
  ].join('\n');
}

// 开火层：光柱「槽位驻留」——每粒子固定一段槽位（hz∈[0.35, bl]），全局推进头沿 +Z 扫过即点亮、
// 满长后驻留到尾声整体淡出；反冲火花锥沿 -Z；横纵两圈冲击波从核心外起爆。
function convergeFireSource() {
  return [
    '// 开火层：光柱槽位驻留沿 +Z 射出；反冲火花锥沿 -Z；横纵冲击环（fms/bs/bl/sz 由模板注入）',
    'let __fxLastT = -50',
    'func setup() {',
    '  let i = 0',
    '  // 光柱：前 1500 是核心亮柱，后 1500 是边缘雾柱；各占一段槽位，推进头扫过即点亮',
    '  while (i < 3000) {',
    '    let h1 = hash(0, i * 8 + 1)',
    '    let h2 = hash(0, i * 8 + 2)',
    '    let h3 = hash(0, i * 8 + 3)',
    '    let h4 = hash(0, i * 8 + 4)',
    '    let h5 = hash(0, i * 8 + 5)',
    '    let core = 0',
    '    if (i < 1500) {',
    '      core = 1',
    '    }',
    '    let p = this.spawn({',
    '      pos: [0, 0, 0],',
    '      color: core == 1 ? [0.84 + 0.12 * h1, 0.68 + 0.22 * h2, 1, 0] : [0.45 + 0.15 * h1, 0.16 + 0.12 * h2, 0.99, 0],',
    '      scale: 0,',
    '      glow: true,',
    '      life: -1',
    '    })',
    '    p.kind = 0',
    '    p.hz = 0.35 + (bl - 0.35) * h5',
    '    p.jx = h2 * 2 - 1',
    '    p.jy = h3 * 2 - 1',
    '    p.ph = 6.2831853 * h4',
    '    p.core = core',
    '    p.sw = 0.75 + 0.5 * h5',
    '    i = i + 1',
    '  }',
    '  // 反冲火花：开火瞬间向后喷（后坐力感）',
    '  i = 0',
    '  while (i < 1000) {',
    '    let h1 = hash(0, i * 8 + 1)',
    '    let h2 = hash(0, i * 8 + 2)',
    '    let h3 = hash(0, i * 8 + 3)',
    '    let h4 = hash(0, i * 8 + 4)',
    '    let p = this.spawn({',
    '      pos: [0, 0, 0],',
    '      color: [0.6 + 0.2 * h1, 0.4 + 0.2 * h2, 1, 0],',
    '      scale: 0,',
    '      glow: true,',
    '      life: -1',
    '    })',
    '    p.kind = 1',
    '    p.d0 = fms + h1 * 25',
    '    p.fd = 0',
    '    p.sp = 60 + 40 * h2',
    '    p.jx = h3 * 2 - 1',
    '    p.jy = h4 * 2 - 1',
    '    p.jz = 0.65 + 0.35 * h1',
    '    p.px = 0',
    '    p.py = 0',
    '    p.pz = 0',
    '    p.vx = 0',
    '    p.vy = 0',
    '    p.vz = 0',
    '    i = i + 1',
    '  }',
    '  // 冲击环：开火时横圈 + 纵圈各一圈扩散',
    '  i = 0',
    '  while (i < 320) {',
    '    let h1 = hash(0, i * 8 + 1)',
    '    let p = this.spawn({',
    '      pos: [0, 0, 0],',
    '      color: [0.85, 0.8, 1, 0],',
    '      scale: 0,',
    '      glow: true,',
    '      life: -1',
    '    })',
    '    p.kind = 2',
    '    if (i < 160) {',
    '      p.pl = 0',
    '    } else {',
    '      p.pl = 1',
    '    }',
    '    p.oa = mod(i, 160) * 6.2831853 / 160',
    '    p.jy = h1 * 2 - 1',
    '    i = i + 1',
    '  }',
    '}',
    'func process() {',
    '  let dt = this.time - __fxLastT',
    '  if (__fxLastT < 0) {',
    '    dt = 50',
    '  }',
    '  __fxLastT = this.time',
    '  if (dt > 100) {',
    '    dt = 100',
    '  }',
    '  let t0 = this.time',
    '  for (const p of this.particles) {',
    '    if (p.kind == 0) {',
    '      let b_head = 0.35 + bs * (t0 - fms) / 1000',
    '      if (b_head < p.hz) {',
    '        p.scale = 0',
    '        p.color = [p.color.r, p.color.g, p.color.b, 0]',
    '      } else {',
    '        let b_ramp = smoothstep(p.hz - 0.25, p.hz, b_head)',
    '        let b_end = 1 - smoothstep(this.duration - 700, this.duration - 150, t0)',
    '        let b_z = p.hz',
    '        let b_wid = 1.15 + b_z / bl * 0.35',
    '        let b_off = 0.1',
    '        if (p.core != 1) {',
    '          b_off = 0.75',
    '        }',
    '        let b_wav = sin(b_z * 1.1 + p.ph + t0 * 0.004) * 0.08 * b_wid',
    '        p.pos = [p.jx * b_off * b_wid + b_wav, p.jy * b_off * b_wid + b_wav * 0.6, b_z]',
    '        let b_sw = p.sw',
    '        let b_al = 0.85',
    '        if (p.core == 1) {',
    '          b_sw = p.sw * (1.5 + b_z / bl * 0.4)',
    '        } else {',
    '          b_sw = p.sw * (1.7 + b_z / bl * 0.5)',
    '          b_al = 0.55',
    '        }',
    '        p.scale = sz * b_sw * b_ramp * b_end',
    '        p.color = [p.color.r, p.color.g, p.color.b, b_al * b_ramp * b_end]',
    '      }',
    '    } else if (p.kind == 1) {',
    '      if (p.fd == 0) {',
    '        if (t0 >= p.d0) {',
    '          p.fd = 1',
    '          p.vx = p.jx * p.sp * 0.35',
    '          p.vy = p.jy * p.sp * 0.35',
    '          p.vz = -p.sp * p.jz * 0.95',
    '        } else {',
    '          p.scale = 0',
    '          p.color = [p.color.r, p.color.g, p.color.b, 0]',
    '        }',
    '      } else {',
    '        let r_age = t0 - p.d0',
    '        if (r_age > 380) {',
    '          p.scale = 0',
    '          p.color = [p.color.r, p.color.g, p.color.b, 0]',
    '        } else {',
    '          let r_dk = max(0, 1 - 1.7 * dt / 1000)',
    '          p.vx = p.vx * r_dk',
    '          p.vy = p.vy * r_dk',
    '          p.vz = p.vz * r_dk',
    '          p.px = p.px + p.vx * dt / 1000',
    '          p.py = p.py + p.vy * dt / 1000',
    '          p.pz = p.pz + p.vz * dt / 1000',
    '          p.pos = [p.px, p.py, p.pz]',
    '          let r_fade = 1 - smoothstep(0, 380, r_age)',
    '          p.scale = sz * 1.5 * r_fade',
    '          p.color = [p.color.r, p.color.g, p.color.b, 0.95 * r_fade]',
    '        }',
    '      }',
    '    } else {',
    '      let s_age = t0 - fms',
    '      if (s_age < 0 || s_age > 520) {',
    '        p.scale = 0',
    '        p.color = [p.color.r, p.color.g, p.color.b, 0]',
    '      } else {',
    '        let s_rad = 3.6 + s_age * 44 / 1000',
    '        if (p.pl == 0) {',
    '          p.pos = [cos(p.oa) * s_rad, p.jy * 0.8 * s_rad, sin(p.oa) * s_rad]',
    '        } else {',
    '          p.pos = [cos(p.oa) * s_rad, sin(p.oa) * s_rad, p.jy * 0.8 * s_rad]',
    '        }',
    '        let s_fade = 1 - smoothstep(0, 520, s_age)',
    '        p.scale = sz * (1.3 + s_rad * 0.3) * s_fade',
    '        p.color = [p.color.r, p.color.g, p.color.b, 1 * s_fade]',
    '      }',
    '    }',
    '  }',
    '}',
  ].join('\n');
}


// 旧「函数对象」预设形状：合并进效果模板（单脚本层）。nameKey 复用 fx.preset.* 文案键；
// build 产出旧 build() 的 { source, vars }，vars 直接映射成脚本层变量 {name, base}。
const SHAPE_PRESETS = {
  ...DRAW_PRESETS,
sin: {
    label: 'SIN 函数',
    params: [
      { key: 'amp', def: 2 },
      { key: 'freq', def: 2 },
      { key: 'wid', def: 8 },
    ],
    build: p => ({
      vars: { amp: { base: Number(p.amp), kf: [] }, freq: { base: Number(p.freq), kf: [] }, wid: { base: Number(p.wid), kf: [] } },
      source: `func setup() {
  for (let i = 0; i < 200; i++) {
    let p = this.spawn()
    p.f = p.index / 200 - 0.5
  }
}
func process() {
  for (const p of this.particles) {
    p.pos = [p.f * wid, amp * sin(freq * PI * p.f), 0]
  }
}`,
    }),
  },
  sphere: {
    label: '球体',
    params: [
      { key: 'rad', def: 3 },
    ],
    build: p => ({
      vars: { rad: { base: Number(p.rad), kf: [] } },
      source: `func setup() {
  for (let i = 0; i < 200; i++) {
    let p = this.spawn()
    p.th = acos(1 - 2 * (p.index + 0.5) / 200)
    p.ph = p.index * PI * (3 - sqrt(5))
  }
}
func process() {
  for (const p of this.particles) {
    p.pos = [rad * sin(p.th) * cos(p.ph), rad * cos(p.th), rad * sin(p.th) * sin(p.ph)]
  }
}`,
    }),
  },
  cube: {
    label: '立方体',
    params: [
      { key: 'edge', def: 4 },
    ],
    build: p => ({
      vars: { edge: { base: Number(p.edge), kf: [] }, sx: { base: 8, kf: [] }, sy: { base: 8, kf: [] }, sz: { base: 8, kf: [] } },
      source: `func setup() {
  for (let i = 0; i < sx * sy * sz; i++) {
    let p = this.spawn()
  }
}
func process() {
  for (const p of this.particles) {
    p.pos = [(floor(p.index / (sy * sz)) / (sx - 1) - 0.5) * edge, (floor((p.index % (sy * sz)) / sz) / (sy - 1) - 0.5) * edge, ((p.index % sz) / (sz - 1) - 0.5) * edge]
  }
}`,
    }),
  },
  torus: {
    label: '甜甜圈',
    params: [
      { key: 'major', def: 3 },
      { key: 'minor', def: 1 },
      { key: 'm', def: 45 },
      { key: 'k', def: 16 },
    ],
    build: p => ({
      vars: { major: { base: Number(p.major), kf: [] }, minor: { base: Number(p.minor), kf: [] }, m: { base: Number(p.m), kf: [] }, k: { base: Number(p.k), kf: [] } },
      source: `func setup() {
  for (let i = 0; i < m * k; i++) {
    let p = this.spawn()
  }
}
func process() {
  for (const p of this.particles) {
    let th = (p.index % k) / k * 2 * PI
    let ph = floor(p.index / k) / m * 2 * PI
    p.pos = [(major + minor * cos(th)) * cos(ph), minor * sin(th), (major + minor * cos(th)) * sin(ph)]
  }
}`,
    }),
  },
  cylinder: {
    label: '圆柱',
    params: [
      { key: 'rad', def: 2 },
      { key: 'h', def: 4 },
      { key: 'm', def: 45 },
      { key: 'k', def: 12 },
      { key: 'cr', def: 8 },
    ],
    build: p => ({
      vars: { rad: { base: Number(p.rad), kf: [] }, h: { base: Number(p.h), kf: [] }, m: { base: Number(p.m), kf: [] }, k: { base: Number(p.k), kf: [] }, cr: { base: Number(p.cr), kf: [] } },
      source: `func setup() {
  for (let i = 0; i < m * (k + 2 * cr); i++) {
    let p = this.spawn()
  }
}
func process() {
  for (const p of this.particles) {
    let ly = floor(p.index / m)
    let aa = (p.index % m) / m * 2 * PI
    let rf = clamp(min(ly / (cr - 1), (k + 2 * cr - 1 - ly) / (cr - 1)), 0, 1)
    let yf = (clamp(ly, cr, cr + k - 1) - cr) / (k - 1)
    p.pos = [rad * rf * cos(aa), yf * h - h / 2, rad * rf * sin(aa)]
  }
}`,
    }),
  },
  cone: {
    label: '圆锥',
    params: [
      { key: 'rad', def: 2 },
      { key: 'h', def: 4 },
    ],
    build: p => ({
      vars: { rad: { base: Number(p.rad), kf: [] }, h: { base: Number(p.h), kf: [] }, m: { base: 32, kf: [] }, k: { base: 16, kf: [] } },
      source: `func setup() {
  for (let i = 0; i < m * k; i++) {
    let p = this.spawn()
  }
}
func process() {
  for (const p of this.particles) {
    let aa = (p.index % m) / m * 2 * PI
    let yy = floor(p.index / m) / (k - 1)
    p.pos = [rad * (1 - yy) * cos(aa), (yy - 0.5) * h, rad * (1 - yy) * sin(aa)]
  }
}`,
    }),
  },
  helix: {
    label: '螺旋线',
    params: [
      { key: 'rad', def: 2 },
      { key: 'h', def: 6 },
    ],
    build: p => ({
      vars: { rad: { base: Number(p.rad), kf: [] }, h: { base: Number(p.h), kf: [] }, turns: { base: 3, kf: [] }, ppr: { base: 40, kf: [] } },
      source: `func setup() {
  for (let i = 0; i < turns * ppr; i++) {
    let p = this.spawn()
  }
}
func process() {
  for (const p of this.particles) {
    let aa = p.index / ppr * 2 * PI
    let yf = p.index / (turns * ppr) - 0.5
    p.pos = [rad * cos(aa), yf * h, rad * sin(aa)]
  }
}`,
    }),
  },
  plane: {
    label: '平面网格',
    params: [
      { key: 'w', def: 8 },
      { key: 'd', def: 8 },
    ],
    build: p => ({
      vars: { w: { base: Number(p.w), kf: [] }, d: { base: Number(p.d), kf: [] }, cols: { base: 16, kf: [] }, rows: { base: 16, kf: [] } },
      source: `func setup() {
  for (let i = 0; i < cols * rows; i++) {
    let p = this.spawn()
  }
}
func process() {
  for (const p of this.particles) {
    p.pos = [((p.index % cols) / (cols - 1) - 0.5) * w, 0, (floor(p.index / cols) / (rows - 1) - 0.5) * d]
  }
}`,
    }),
  },
  circle: {
    label: '圆周',
    params: [
      { key: 'rad', def: 4 }
    ],
    build: p => ({
      vars: { rad: { base: Number(p.rad), kf: [] } },
      source: `func setup() {
  for (let i = 0; i < 200; i++) {
    let p = this.spawn()
    p.ang = p.index / 200 * 2 * PI
  }
}
func process() {
  for (const p of this.particles) {
    p.pos = [rad * cos(p.ang), 0, rad * sin(p.ang)]
  }
}`,
    }),
  },
  disc: {
    label: '圆盘',
    params: [
      { key: 'diskR', def: 4 },
    ],
    build: p => ({
      vars: { diskR: { base: Number(p.diskR), kf: [] } },
      source: `func setup() {
  for (let i = 0; i < 400; i++) {
    let p = this.spawn()
    p.rf = sqrt(p.index / 400)
    p.th = p.index * PI * (3 - sqrt(5))
  }
}
func process() {
  for (const p of this.particles) {
    p.pos = [diskR * p.rf * cos(p.th), 0, diskR * p.rf * sin(p.th)]
  }
}`,
    }),
  },
  star: {
    label: '星形',
    params: [
      { key: 'rad', def: 5 },
    ],
    build: p => ({
      vars: { rad: { base: Number(p.rad), kf: [] } },
      source: `func setup() {
  let m = floor(pow(2000, 0.5))
  for (let i = 0; i < 2000; i++) {
    let p = this.spawn()
    p.a = floor(p.index / m) * 2 * PI / m
    p.b = (p.index % m) * PI / m - PI / 2
  }
}
func process() {
  for (const p of this.particles) {
    p.pos.x = rad * pow(cos(p.a) * cos(p.b), 3)
    p.pos.y = rad * pow(sin(p.a) * cos(p.b), 3)
    p.pos.z = rad * pow(sin(p.b), 3)
  }
}`,
    })
  },
  rising_smoke: {
    label: '循环上升烟雾',
    params: [
      { key: 'rad', def: 50 },
      { key: 'spd', def: 0.01 },
    ],
    build: p => ({
      vars: { rad: { base: Number(p.rad), kf: [] }, spd: { base: Number(p.spd), kf: [] } },
      source: `func setup() {
  for (let i = 0; i < 2000; i++) {
    let p = this.spawn()
    p.rx = rand(i * 2)
    p.rz = rand(i * 4)
    p.ry = rand(i * 6)
  }
}
func process() {
  for (const p of this.particles) {
    p.pos.x = (p.rx * 2 - 1) * rad
    p.pos.z = (p.rz * 2 - 1) * rad
    let y = (p.ry * 2 - 1) * rad
    p.pos.y = -rad + (y + rad + this.time * spd) % (2 * rad)
  }
}`,
    })
  },
};

for (const [id, spec] of Object.entries(SHAPE_PRESETS)) {
  EFFECT_TEMPLATES.push({
    id,
    nameKey: 'fx.preset.' + id,
    params: (spec.params || []).map((p) => ({ key: p.key, labelKey: 'fx.preset.' + id + '.p.' + p.key, def: p.def })),
    build(params, textures) {
      const q = {};
      for (const p of spec.params) q[p.key] = params[p.key] != null ? params[p.key] : p.def;
      const b = spec.build(q);
      const effect = {
        id: 'fx1', name: spec.label, start: 0, duration: 5000,
        layers: [{
          kind: 'script', name: spec.label, enabled: true, blend: 'normal',
          source: b.source,
          vars: Object.entries(b.vars || {}).map(([k, v]) => ({ name: k, base: v.base })),
        }],
      };
      if (spec.texture) {
        effect.layers[0].uv = { texture: spec.texture, mode: 'static' };
        if (textures) mergeEffectTextures(effect, textures, spec.textures());
      }
      return effect;
    },
  });
}
export function findTemplate(id) {
  return EFFECT_TEMPLATES.find(t => t.id === id) || null;
}

// 模板参数的缺省值（面板首次渲染用）
export function templateDefaults(tpl) {
  const out = {};
  for (const p of tpl.params) out[p.key] = p.def;
  return out;
}

// 按模板造效果。需要保存、渲染贴图或导出时传入工程贴图表，生成的资源会放入表内。
export function buildFromTemplate(id, params = {}, textures) {
  const tpl = findTemplate(id);
  if (!tpl) return null;
  return tpl.build({ ...templateDefaults(tpl), ...params }, textures);
}
