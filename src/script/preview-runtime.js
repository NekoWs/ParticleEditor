// 一次性预览运行时：跑一段生成程序、把 spawn 的粒子收下来，不碰 state、不碰 DOM（Node 下可裸测）。
// 与 generators.js 的 validateFunctionScript 共用 applySpawnConfig，两边 spawn 的含义不漂。

import {
  parseProgram, createObjectState, runSetup, runTick, runProcessFrame, runTopLevel, parseLightShape, parseLightIntensity,
} from './script-lang.js';
import { varKfValue } from './easing.js';
import { EMITTER_COUNT_MAX } from './emitters.js';

// this.spawn(config) 的可选配置字段与校验。config 是脚本层对象值 { t:'obj', fields }。
const SPAWN_CONFIG_FIELDS = new Set(['pos', 'color', 'velocity', 'scale', 'glow', 'light', 'life', 'uv', 'lightShape', 'lightIntensity']);

function cfgNum(v, field) {
  if (typeof v !== 'number') throw new Error(`spawn config '${field}' requires a num`);
  return v;
}
function cfgVec(v, field, len) {
  if (v && (v.t === 'vec2' || v.t === 'vec3' || v.t === 'vec4')) {
    const c = v.t === 'vec2' ? [v.x, v.y] : v.t === 'vec3' ? [v.x, v.y, v.z] : [v.x, v.y, v.z, v.w];
    if (c.length !== len) throw new Error(`spawn config '${field}' requires a vec${len}`);
    return c;
  }
  if (Array.isArray(v)) {
    if (v.length !== len) throw new Error(`spawn config '${field}' requires an array of ${len} numbers`);
    return v.map((x, i) => {
      if (typeof x !== 'number') throw new Error(`spawn config '${field}[${i}]' requires a num`);
      return x;
    });
  }
  throw new Error(`spawn config '${field}' requires a vec${len} or array of ${len} numbers`);
}
// scale：标量（均匀）原样返回，vec2/vec3（或 2~3 个数数组）返回三分量数组（vec2 的 z 记 1）。
function cfgScale(v) {
  if (typeof v === 'number') return v;
  if (v && v.t === 'vec2') return [v.x, v.y, 1];
  if (v && v.t === 'vec3') return [v.x, v.y, v.z];
  if (Array.isArray(v) && (v.length === 2 || v.length === 3)) {
    return v.map((x, i) => {
      if (typeof x !== 'number') throw new Error(`spawn config 'scale[${i}]' requires a num`);
      return x;
    }).concat(v.length === 2 ? [1] : []);
  }
  throw new Error("spawn config 'scale' requires a num, vec2, vec3 or array of 2-3 numbers");
}
function cfgColor(v) {
  if (v && v.t === 'color') return [v.r, v.g, v.b, v.a];
  if (v && v.t === 'vec4') return [v.x, v.y, v.z, v.w];
  if (v && v.t === 'vec3') return [v.x, v.y, v.z];
  if (Array.isArray(v) && (v.length === 3 || v.length === 4)) {
    return v.map((x, i) => {
      if (typeof x !== 'number') throw new Error(`spawn config 'color[${i}]' requires a num`);
      return x;
    });
  }
  throw new Error("spawn config 'color' requires a color, vec3, vec4 or [r,g,b(,a)]");
}

/**
 * 把脚本层 spawn 配置写进运行时粒子记录（字段名与脚本侧别名的对应统一在这里定下来）。
 * @param {object} w 运行时粒子记录
 * @param {object} config 脚本层对象值 `{t:'obj', fields}`
 * @param {{allowCustom?:boolean}} [opts] `allowCustom` 时未知字段写进 `w.cf`；
 *   手写脚本那条路不开它（拼错字段要报错），生成的发射器程序带自定义字段必须放行。
 */
export function applySpawnConfig(w, config, opts = {}) {
  if (config == null || config.t !== 'obj') {
    throw new Error('this.spawn(config) requires an object');
  }
  for (const [key, v] of config.fields) {
    if (!SPAWN_CONFIG_FIELDS.has(key)) {
      if (opts.allowCustom) {
        if (!w.cf) w.cf = Object.create(null);
        w.cf[key] = v;
        continue;
      }
      throw new Error(`unknown spawn config field '${key}'`);
    }
    switch (key) {
      case 'pos': {
        const c = cfgVec(v, 'pos', 3);
        w.pos[0] = c[0]; w.pos[1] = c[1]; w.pos[2] = c[2];
        break;
      }
      case 'velocity': {
        const c = cfgVec(v, 'velocity', 3);
        w.vel[0] = c[0]; w.vel[1] = c[1]; w.vel[2] = c[2];
        break;
      }
      case 'color': {
        const c = cfgColor(v);
        w.color[0] = c[0]; w.color[1] = c[1]; w.color[2] = c[2];
        w.color[3] = c.length > 3 ? c[3] : 1;
        break;
      }
      case 'scale': w.scale = cfgScale(v); break;
      // 与 particleSetField（逐字段赋值）是同一套含义（script-lang-spec.md §3）：
      // glow >0.5 为真、light 取整钳 0..15、life 取整且负值统一记成 -1（无限）。
      case 'glow': w.glow = v > 0.5; break;
      case 'light': w.light = Math.max(0, Math.min(15, Math.round(cfgNum(v, 'light')))); break;
      case 'lightShape': w.lightShape = parseLightShape(v); break;
      case 'lightIntensity': w.lightIntensity = parseLightIntensity(v); break;
      case 'life': {
        const lv = Math.round(cfgNum(v, 'life'));
        w.life = Number.isFinite(lv) ? (lv < 0 ? -1 : lv) : -1;
        break;
      }
      case 'uv': {
        const c = cfgVec(v, 'uv', 2);
        if (!w.cf) w.cf = Object.create(null);
        w.cf.uv = c;
        break;
      }
      default: break;
    }
  }
  return w;
}

/** 运行时粒子记录的初始形状（generators 与预览共用，避免两边字段名不一致） */
/** @param {number} index @param {(particle: object) => void} [remove] */
export function newPreviewParticle(index, remove) {
  return {
    pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0],
    scale: 1, glow: false, light: 0, life: -1,
    rotation: [0, 0, 0], billboard: true, spinSpace: 'local',
    index, cf: Object.create(null), alive: true,
    kill() {
      if (!this.alive) return;
      this.alive = false;
      remove?.(this);
    },
  };
}

/**
 * 跑一段生成程序并把 spawn 的粒子收下来（不碰 state）。
 * timeMs 是对象本地时间。按播放端时钟顺序跑 tick 和 process，在目标时刻补一帧 process。
 * @param {string} source 生成程序源码
 * @param {{seed?:number, timeMs?:number, maxParticles?:number, stepMs?:number, vars?:Object, duration?:number, st?:number, onPrint?:(line:string)=>void}} [opts]
 * @returns {{particles:Array, truncated:boolean}}
 */
export function runProgramPreview(source, opts = {}) {
  const src = String(source || '').trim();
  if (!src) return { particles: [], truncated: false };
  const runner = createPreviewRunner(src, opts);
  if (!runner) return { particles: [], truncated: false };
  const target = Math.max(0, opts.timeMs == null ? 0 : Number(opts.timeMs) || 0);
  const out = runner.advanceTo(target);
  return { particles: out.particles, truncated: out.truncated };
}

/**
 * 常驻预览运行时：同一份程序跨帧增量推进，不每帧从 0 重跑（成本随播放头位置线性增长，照播放端的 tick/process 推进方式）。
 * 时刻倒退时重建（重跑 setup 再推进到目标时刻）；使用方按「结构指纹」缓存，结构变了重建。
 */
export function createPreviewRunner(source, opts = {}) {
  const src = String(source || '').trim();
  if (!src) return null;
  const program = parseProgram(src);
  const cap = Math.max(1, opts.maxParticles == null ? EMITTER_COUNT_MAX : opts.maxParticles | 0);
  const stepMs = Math.max(1, opts.stepMs == null ? 50 : opts.stepMs | 0);
  const particles = [];
  const start = Number.isFinite(opts.st) ? Math.max(0, Math.trunc(opts.st)) : 0;
  let serial = 0;
  let truncated = false;
  let objState = null;
  // 外部变量按「求值后的数值」注入：数值直接返回；{base,kf} 每次读取按当前 env.t 插值
  // （与播放端容器的 varsAt 同一规则——变量关键帧在预览里必须实时生效）。
  const rawVars = opts.vars && typeof opts.vars === 'object' ? opts.vars : {};
  const vars = {};
  for (const [name, spec] of Object.entries(rawVars)) {
    const isTracked = spec && typeof spec === 'object' && Array.isArray(spec.kf) && spec.kf.length > 0;
    Object.defineProperty(vars, name, {
      enumerable: true,
      get: () => isTracked ? varKfValue(spec.kf, env.t) : ((spec && typeof spec === 'object') ? Number(spec.base) || 0 : Number(spec) || 0),
    });
  }
  // this.duration：效果层传效果块时长；缺省 0（单发射器预览/一次性求值不给也无妨）。
  const duration = Number.isFinite(Number(opts.duration)) ? Number(opts.duration) : 0;
  const spawn = (config) => {
    const w = newPreviewParticle(serial++, (particle) => {
      const at = particles.indexOf(particle);
      if (at >= 0) particles.splice(at, 1);
    });
    // 生成的发射器程序带自定义字段（dx/dy/dz/ix），预览这条路要放行
    if (config != null) applySpawnConfig(w, config, { allowCustom: true });
    // 超上限丢粒子并记截断（不给预览把内存吃光）
    if (particles.length >= cap) { truncated = true; return w; }
    particles.push(w);
    return w;
  };
  const env = {
    t: start, st: start, dt: 0, delta: 0, duration, maxMs: 0, vars,
    particles, spawn, get: () => null,
    // print(...) 的落点：使用方（效果面板控制台）接 opts.onPrint；没人接就丢掉，
    // 别 fallback 到 console.log——播放期每帧都会打，浏览器控制台会被冲爆。
    print: (line) => { if (typeof opts.onPrint === 'function') opts.onPrint(String(line == null ? '' : line)); },
    // 函数对象级视图变换（脚本 this.viewScale/this.viewOffset 的落点）：使用方自己套到位置与尺寸上。
    view: { scale: 1, offset: [0, 0, 0] },
  };
  let nextTick;
  let nextProcess;
  let lastProcess;
  let lastPhase;
  let now;
  const moveTo = (time) => {
    const elapsed = time - now;
    if (elapsed > 0) {
      for (let i = particles.length - 1; i >= 0; i--) {
        const w = particles[i];
        if (w.life < 0) continue;
        if (w.life <= elapsed) {
          w.alive = false;
          particles.splice(i, 1);
        } else {
          w.life -= elapsed;
        }
      }
    }
    now = env.t = time;
    objState.morph?.apply(time, particles);
    env.delta = Math.min(100, time - lastPhase);
  };
  const tick = (time) => {
    moveTo(time);
    runTick(program, objState, env);
    lastPhase = time;
  };
  const process = (time) => {
    moveTo(time);
    if (program.process) {
      runProcessFrame(program, objState, env);
      lastPhase = time;
    }
    lastProcess = time;
  };
  const reset = () => {
    particles.length = 0;
    serial = 0;
    truncated = false;
    objState = createObjectState(opts.seed | 0);
    now = env.t = lastPhase = start;
    env.delta = 0;
    env.view.scale = 1;
    env.view.offset.fill(0);
    runTopLevel(program, objState, env);
    runSetup(program, objState, env);
    nextTick = program.tick ? Math.ceil(start / 50) * 50 : Infinity;
    if (nextTick === start) {
      tick(start);
      nextTick += 50;
    }
    process(start);
    nextProcess = program.process ? start + stepMs : Infinity;
  };
  reset();
  // 只有 setup，且没有寿命倒计时、形变或后续回调，整段可见期的粒子才完全不变。
  const isStatic = !program.tick && !program.process && !objState.morph && particles.every(p => p.life < 0);
  return {
    isStatic,
    /** 按局部时间推进，倒退时使用同一初始状态重算。 */
    advanceTo(timeMs) {
      const local = Number(timeMs);
      const target = start + (Number.isFinite(local) ? Math.max(0, local) : 0);
      if (isStatic) return { particles, truncated, view: env.view };
      if (target < now) reset();
      while (Math.min(nextTick, nextProcess) <= target) {
        if (nextTick <= nextProcess) {
          tick(nextTick);
          nextTick += 50;
        } else {
          process(nextProcess);
          nextProcess += stepMs;
        }
      }
      if (lastProcess !== target) process(target);
      return { particles, truncated, view: env.view };
    },
  };
}
