// 一次性预览运行时：跑一段生成程序、把 spawn 出来的粒子收下来，**不碰 state、不碰 DOM**。
//
// 从 `generators.js` 里抽出来，是为了让「发射器预览」能用它而**不把 UI 依赖
// 拖进纯数据层**：预览那条链承诺「不含渲染、不含 DOM，可在 Node 下裸测」，
// 一旦它 import 了 `generators.js`（后者静态引入 `ui/ui.js`、`ui/panels.js`），
// 那份承诺就作废了——实测就是几个纯逻辑测试套件整片挂掉（`document.createElementNS is not a function`）。
//
// 与 `generators.js` 的 `validateFunctionScript()` 是同一套形状（一次性运行时 + 本地数组接 spawn），
// 共用这里的 `applySpawnConfig`，所以两边的 spawn 语义不会漂。

import {
  parseProgram, createObjectState, runSetup, runTick, runProcessFrame, runTopLevel,
} from './script-lang.js';

// this.spawn(config) 的可选配置字段与校验。config 是脚本层对象值 { t:'obj', fields }。
const SPAWN_CONFIG_FIELDS = new Set(['position', 'color', 'velocity', 'scale', 'glow', 'light', 'life', 'uv']);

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
 * 把一个脚本层 spawn 配置写进运行时粒子记录（字段名与脚本侧的别名在这里收口）。
 *
 * @param {object} w 运行时粒子记录
 * @param {object} config 脚本层对象值 `{t:'obj', fields}`
 * @param {{allowCustom?:boolean}} [opts] `allowCustom` 时未知字段写进 `w.cf`（自定义字段）。
 *   手写脚本那条路（`generators.js`）**不开**它——「拼错的配置字段」是用户最需要的一句报错；
 *   而生成的发射器程序本来就带自定义字段（`dx/dy/dz/ix`，见 emit-compile），必须放行。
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
      case 'position': {
        const c = cfgVec(v, 'position', 3);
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
      case 'scale': w.scale = cfgNum(v, 'scale'); break;
      // 与 particleSetField（逐字段赋值）同一套语义，见 script-lang-spec.md §3：
      // glow >0.5 为真、light 取整钳 0..15、life 取整且负值归一为 -1（无限）。
      // 两边不一致时，this.spawn({...}) 与逐字段赋值会给出不同粒子。
      case 'glow': w.glow = v > 0.5; break;
      case 'light': w.light = Math.max(0, Math.min(15, Math.round(cfgNum(v, 'light')))); break;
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
export function newPreviewParticle(index) {
  return {
    pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0],
    scale: 1, glow: false, light: 0, life: -1,
    rotation: [0, 0, 0], billboard: true, spinSpace: 'local',
    index, cf: Object.create(null), alive: true, _spawnMs: 0,
    kill() { this.alive = false; },
  };
}

/**
 * 跑一段生成程序并把它铺出来的粒子收下来（**不碰 state**）。
 *
 * 时间推进：`timeMs` 之前按 `stepMs` 一步跑 `tick` + `process`（两者都要喂 `delta`），
 * 最后在精确的 `timeMs` 处再跑一帧 `process`（剩余步长）——这样关键帧/曲线在任意
 * 非整 50ms 的时刻也取得到值，而不是只落在量化桶下界。
 * 不推进的话 `bursts`/`spawn` 的席位还「睡在批心」，预览会看到一团挤在中心的点。
 *
 * @param {string} source 生成程序源码
 * @param {{seed?:number, timeMs?:number, maxParticles?:number, stepMs?:number}} [opts]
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
 * 常驻预览运行时：同一份程序跨帧**增量推进**，而不是每帧从 0 重跑一遍。
 *
 * 为什么：从 0 重跑的成本随播放头位置线性增长（时刻 T 要跑 T/50 帧），播放时每帧
 * 都重跑会拖到连 20 帧都稳不住；播放端本来就是「每渲染帧跑一次 process、每 50ms 跑
 * 一次 tick」，这里镜像同一套推进模型，每帧只算增量，预览才能满帧跑。
 * 时刻倒退（往回拖播放头/scrub）时重建：重跑 setup 再推进到目标时刻。
 *
 * 使用方（effect-preview）把 runner 存在「结构指纹」槽位里，结构变了重建、
 * 时刻前进才推进，同一时刻直接复用上一帧结果。
 */
export function createPreviewRunner(source, opts = {}) {
  const src = String(source || '').trim();
  if (!src) return null;
  const program = parseProgram(src);
  const cap = Math.max(1, opts.maxParticles == null ? 20000 : opts.maxParticles | 0);
  const stepMs = Math.max(1, opts.stepMs == null ? 50 : opts.stepMs | 0);
  const particles = [];
  let truncated = false;
  let objState = null;
  const spawn = (config) => {
    const w = newPreviewParticle(particles.length);
    // 生成的发射器程序带自定义字段（dx/dy/dz/ix），预览这条路要放行
    if (config != null) applySpawnConfig(w, config, { allowCustom: true });
    w._spawnMs = env.t;   // 寿命从 spawn 时刻起算（规范 §3：setup 里的粒子即 0 时刻）
    // 超上限就丢掉（并记下被截断）：预览是给人看的，不值得为它把内存吃光
    if (particles.length >= cap) { truncated = true; return w; }
    particles.push(w);
    return w;
  };
  const env = {
    t: 0, st: 0, dt: 0, delta: 0, duration: 0, maxMs: 0, vars: {},
    particles, spawn, get: () => null, print: () => {},
  };
  let lastTick = 0;
  let lastProcessT = -1;
  let lastT = 0;
  // 寿命到期移除（规范 §3）：life >= 0 的粒子在「spawn 时刻 + life」处消失。
  // 编辑器预览以前从不处理寿命——「寿命」参数只在游戏里生效，预览里粒子永远不死。
  const pruneExpired = (T) => {
    for (let i = particles.length - 1; i >= 0; i--) {
      const w = particles[i];
      if (w.life >= 0 && T - (w._spawnMs || 0) >= w.life) particles.splice(i, 1);
    }
  };
  const reset = () => {
    particles.length = 0;
    truncated = false;
    // 顶层可变全局（__fxLastT/__rotPrevX…）会被推进改掉，重建必须换新对象级状态，
    // runTopLevel 对已存在的全局名会报 duplicate global。
    objState = createObjectState(opts.seed | 0);
    runTopLevel(program, objState, env);
    runSetup(program, objState, env);
    // 播放端每个渲染帧都跑一次 process、t=0 就有一帧：镜像过来（delta 记 0，与播放端
    // 首帧一致；编译出来的发射器程序自己按 __fxLastT 的初值把首帧 dt 记成 50ms）。
    env.t = 0; env.delta = 0;
    if (program.process) runProcessFrame(program, objState, env);
    lastTick = 0; lastProcessT = 0; lastT = 0;
  };
  reset();
  return {
    /** 推进到 timeMs；≥ 上次时刻增量推进，倒退则重建。返回 { particles, truncated }。 */
    advanceTo(timeMs) {
      const T = Math.max(0, Number(timeMs) || 0);
      if (T < lastT) reset();
      // tick 走 20Hz 网格（与播放端一致）
      while (lastTick + stepMs <= T) {
        lastTick += stepMs;
        env.t = lastTick; env.delta = stepMs;
        if (program.tick) runTick(program, objState, env);
      }
      // process 在**精确时刻**补一帧（剩余步长），关键帧插值不落在 50ms 桶下界
      if (T !== lastProcessT) {
        env.t = T; env.delta = T - lastProcessT;
        if (program.process) runProcessFrame(program, objState, env);
        lastProcessT = T;
      }
      pruneExpired(T);
      lastT = T;
      return { particles, truncated };
    },
  };
}
