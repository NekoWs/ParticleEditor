// 内置效果模板：点一下插入成普通效果（normalizeEffect/validateProject 能收）。
// 约束：每模板参数 5–8 个、每个参数须落到编译支持的字段（发射器/排布参数不能挂曲线；
// 脚本层参数走暴露变量 vars，可进容器）；additive 已由播放端完整支持。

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
        layers: [{
          kind: 'script', name: '引力汇聚', enabled: true, blend: 'additive',
          source: convergeCastSource(),
          vars: [
            { name: 'mc', expose: true, base: count },
            { name: 'rr', expose: true, base: radius },
            { name: 'gv', expose: true, base: gravity },
            { name: 'fms', expose: true, base: fireMs },
            { name: 'bs', expose: true, base: beamSpeed },
            { name: 'bl', expose: true, base: beamLen },
            { name: 'sz', expose: true, base: size },
          ],
        }],
      };
    },
  },
];

// 汇聚施法的脚本层源码。单层把五个阶段织在一起（变量 mc/rr/gv/fms/bs/bl/sz 由模板注入）：
// 1) 汇聚粒子在球壳深处渐次登场、由小变大，切向初速（打折的圆轨道速度）配合软核引力
//    gv/(r²+ε²)（限幅防爆）落进绕核轨道——「真实引力」的离散积分版本；
// 2) 拖尾 = 预铺槽位池按时间错位快照粒子位置（粒子数恒定，不运行时 spawn/kill）；
//    位置/速度在热路径存自定义数值字段 px/py/pz/vx/vy/vz——读 p.position/p.velocity 每次
//    都是 vec3 拷贝，万级粒子每帧读 6 个分量会把预览拖垮；每帧只写一次 p.position 给渲染；
// 3) 引力球在中心渐长、自转 + 呼吸，开火瞬间闪光；
// 4) 光柱沿 +Z：预铺粒子按序号错位出场、以速度绝对推进，到位后驻留满长，接近尾声整体淡出；
//    核心亮柱 + 边缘雾柱，宽度随距离微张；
// 5) 力量感配件：开火前 480ms 引力吞吸、开火后反冲火花向后喷、横纵两圈冲击波。
// 全部粒子在 setup 一次铺满，显隐/大小/透明度按时间门控——编辑器与播放端跑同一份程序。
function convergeCastSource() {
  return [
    '// 汇聚施法：亮紫粒子渐生 → 引力汇聚成绕核轨道（拖尾）→ 蓄满沿 +Z 射出光柱',
    '// 粒子全在 setup 预铺、process 按时间门控显隐，粒子数恒定（编辑器与播放端同一份程序）。',
    'let __fxLastT = -50',
    'func setup() {',
    '  let i = 0',
    '  // 汇聚粒子：球壳深度内随机，带切向初速（圆轨道速度打折 → 落进椭圆轨道）',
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
    '      position: [dx * rad, dy * rad, dz * rad],',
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
    '  // 拖尾槽位池：每粒子错位换槽快照，寿命窗口内留一串衰减残影',
    '  i = 0',
    '  while (i < mc * 8) {',
    '    let p = this.spawn({',
    '      position: [0, 0, 0],',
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
    '  // 光柱：前 1500 是核心亮柱，后 1500 是边缘雾柱；各占一段槽位，推进头扫过即点亮',
    '  i = 0',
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
    '      position: [0, 0, 0],',
    '      color: core == 1 ? [0.84 + 0.12 * h1, 0.68 + 0.22 * h2, 1, 0] : [0.45 + 0.15 * h1, 0.16 + 0.12 * h2, 0.99, 0],',
    '      scale: 0,',
    '      glow: true,',
    '      life: -1',
    '    })',
    '    p.kind = 2',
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
    '      position: [0, 0, 0],',
    '      color: [0.6 + 0.2 * h1, 0.4 + 0.2 * h2, 1, 0],',
    '      scale: 0,',
    '      glow: true,',
    '      life: -1',
    '    })',
    '    p.kind = 3',
    '    p.d0 = fms + h1 * 25',
    '    p.fd = 0',
    '    p.sp = 60 + 40 * h2',
    '    p.jx = h3 * 2 - 1',
    '    p.jy = h4 * 2 - 1',
    '    p.jz = 0.7 + 0.3 * h1',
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
    '      position: [0, 0, 0],',
    '      color: [0.85, 0.8, 1, 0],',
    '      scale: 0,',
    '      glow: true,',
    '      life: -1',
    '    })',
    '    p.kind = 4',
    '    if (i < 160) {',
    '      p.pl = 0',
    '    } else {',
    '      p.pl = 1',
    '    }',
    '    p.oa = mod(i, 160) * 6.2831853 / 160',
    '    p.jy = h1 * 2 - 1',
    '    i = i + 1',
    '  }',
    '  // 引力球：小壳 + 热核，绕 y 缓慢自转、呼吸',
    '  i = 0',
    '  while (i < 280) {',
    '    let h1 = hash(0, i * 8 + 1)',
    '    let h2 = hash(0, i * 8 + 2)',
    '    let inner = 0',
    '    if (i >= 210) {',
    '      inner = 1',
    '    }',
    '    let p = this.spawn({',
    '      position: [0, 0, 0],',
    '      color: inner == 1 ? [0.9, 0.86, 1, 0] : [0.6, 0.44, 1, 0],',
    '      scale: 0,',
    '      glow: true,',
    '      life: -1',
    '    })',
    '    p.kind = 5',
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
    '  let gulp = 1 + 1.15 * smoothstep(fms - 480, fms, t0)',
    '  let absorb = smoothstep(fms, fms + 240, t0)',
    '  let wv = t0 - fms',
    '  let flash = 1',
    '  if (wv > 0) {',
    '    flash = 1 + 4.2 * exp(-wv / 80)',
    '  }',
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
    '      p.position = [p.px, p.py, p.pz]',
    '      p.scale = sz * 1.25 * m_vis * m_vis * m_vis * (1 - 0.5 * smoothstep(fms - 400, fms - 40, t0)) * (1 - 0.82 * absorb)',
    '      p.color = [p.color.r, p.color.g, p.color.b, 0.55 * m_vis * (1 - 0.45 * smoothstep(fms - 400, fms - 40, t0)) * (1 - absorb)]',
    '    } else if (p.kind == 1) {',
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
    '        p.position = [p.px, p.py, p.pz]',
    '        p.scale = sz * 1.4 * t_fade * (1 - absorb)',
    '        p.color = [p.color.r, p.color.g, p.color.b, 0.4 * t_fade * (1 - absorb)]',
    '      }',
    '    } else if (p.kind == 2) {',
    '      // 推进头沿 +Z 扫过槽位：扫到即点亮，满长后驻留到尾声（bs 控推进速度、bl 控满长）',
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
    '        p.position = [p.jx * b_off * b_wid + b_wav, p.jy * b_off * b_wid + b_wav * 0.6, b_z]',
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
    '    } else if (p.kind == 3) {',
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
    '          p.position = [p.px, p.py, p.pz]',
    '          let r_fade = 1 - smoothstep(0, 380, r_age)',
    '          p.scale = sz * 1.5 * r_fade',
    '          p.color = [p.color.r, p.color.g, p.color.b, 0.95 * r_fade]',
    '        }',
    '      }',
    '    } else if (p.kind == 4) {',
    '      let s_age = t0 - fms',
    '      if (s_age < 0 || s_age > 520) {',
    '        p.scale = 0',
    '        p.color = [p.color.r, p.color.g, p.color.b, 0]',
    '      } else {',
    '        let s_rad = 3.6 + s_age * 44 / 1000',
    '        if (p.pl == 0) {',
    '          p.position = [cos(p.oa) * s_rad, p.jy * 0.8 * s_rad, sin(p.oa) * s_rad]',
    '        } else {',
    '          p.position = [cos(p.oa) * s_rad, sin(p.oa) * s_rad, p.jy * 0.8 * s_rad]',
    '        }',
    '        let s_fade = 1 - smoothstep(0, 520, s_age)',
    '        p.scale = sz * (1.3 + s_rad * 0.3) * s_fade',
    '        p.color = [p.color.r, p.color.g, p.color.b, 1 * s_fade]',
    '      }',
    '    } else {',
    '      let o_gr = smoothstep(0, 900, t0)',
    '      let o_pu = 1 + 0.22 * sin(t0 / 160 + p.oa)',
    '      p.oa = p.oa + 1.7 * dt / 1000',
    '      let o_r = 0.6 * (0.7 + 0.3 * flash)',
    '      if (p.oi == 1) {',
    '        o_r = 0.32 * (0.7 + 0.3 * flash)',
    '      }',
    '      p.position = [cos(p.oa) * o_r, p.oy * o_r, sin(p.oa) * o_r]',
    '      let o_s = o_gr * o_pu * min(1.4, flash) * 1.25',
    '      if (p.oi == 1) {',
    '        o_s = o_s * 1.15',
    '        // 开火瞬间的内核过曝脉冲（120ms 内衰减）',
    '        if (wv > 0) {',
    '          o_s = o_s * (1 + 1.5 * exp(-wv / 120))',
    '        }',
    '      }',
    '      p.scale = sz * o_s',
    '      let o_a = 0.8 * o_gr * min(2, flash)',
    '      if (p.oi == 1) {',
    '        o_a = 0.9 * o_gr * min(1.8, flash)',
    '      }',
    '      // 尾声缓慢淡出，留一点余韵',
    '      p.color = [p.color.r, p.color.g, p.color.b, o_a * (1 - 0.6 * smoothstep(this.duration - 900, this.duration, t0))]',
    '    }',
    '  }',
    '}',
  ].join('\n');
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

// 按模板造一个效果；未知 id 返回 null（调用方好判断），参数缺失一律走缺省。
export function buildFromTemplate(id, params = {}) {
  const tpl = findTemplate(id);
  if (!tpl) return null;
  return tpl.build({ ...templateDefaults(tpl), ...params });
}
