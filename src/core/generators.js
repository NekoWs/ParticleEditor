// 函数对象 spawn 运行时（fx.source 单一源码）：脚本编译缓存、运行时粒子列表（spawn/kill/寿命递减）、
// 帧调度（补跑 tick → 跑一次 process）、预设应用与函数对象增删改。

import { t } from './i18n.js';
import { FUNCTION_PRESETS, state, nextFunctionId, setDirty } from './constants.js';
import { varKfValue } from './easing.js';
import { modalAlert } from '../ui/ui.js';
import { pushUndo } from '../state/undo.js';
import { rebuildPoints, maxMs } from './animation.js';
import { refreshFunctionPanel } from '../ui/panels.js';
import { parseProgram, createObjectState, runSetup, runTick, runProcessFrame, runTopLevel, textValue, audioValue } from './script-lang.js';
import { localizeScriptError } from './script-error-i18n.js';
import { audioWindowAt } from './audio-assets.js';

// this.get(资产名)：解析文字对象与音频资产，返回只读句柄。t = 取值基准（动画全局毫秒）；
// playing = 当前是否在推进（编辑器播放/scrub 且播放头在音频区间内）。句柄按 ctx 临时构造，不缓存。
function assetGet(name, t, enginePlaying) {
  const tx = (state.texts || []).find(x => x.name === name);
  if (tx) return textValue(tx);
  const au = (state.audios || []).find(x => x.name === name);
  if (au) return audioValue(au, t, !!enginePlaying && audioWindowAt(au, t));
  throw new Error(`unknown asset '${name}'`);
}

// 把各代码段组装成完整源码（拼图关闭时写回 fx.source 使用）。
export function buildScriptSource(setup, process, tick, funcs, globals) {
  const parts = [];
  const st = (setup || '').trim();
  const tk = (tick || '').trim();
  const pr = (process || '').trim();
  const fn = (funcs || '').trim();
  const gl = (globals || '').trim();
  // 函数体整体缩进一层，与拼图生成的 func 语句保持一致。
  const indentBody = (text) => text ? text.split('\n').map(l => '  ' + l).join('\n') : '';
  if (gl) parts.push(gl);
  if (fn) parts.push(fn);
  if (st) parts.push('func setup() {\n' + indentBody(st) + '\n}');
  if (tk) parts.push('func tick() {\n' + indentBody(tk) + '\n}');
  if (pr) parts.push('func process() {\n' + indentBody(pr) + '\n}');
  return parts.join('\n');
}

// —— 脚本编译缓存 ——

export function getProgram(fx) {
  const src = (fx.source || '').trim();
  if (fx._program === undefined || fx._programSrc !== src) {
    fx._program = parseProgram(src);
    fx._programSrc = src;
  }
  return fx._program;
}

// —— 变量（fx.vars，时间轴动画变量，只读注入）——

export function varValueAt(v, t) {
  const kf = v && v.kf ? v.kf : [];
  return (kf.length > 0) ? varKfValue(kf, t || 0) : (v && Number.isFinite(v.base) ? v.base : 0);
}

function varsAt(fx, t) {
  const env = {};
  for (const name in (fx.vars || {})) env[name] = varValueAt(fx.vars[name], t || 0);
  return env;
}

// 旧 API 兼容：构造变量环境（仅测试/外部调用使用）。
export function buildEnv(vars, ctx) {
  const env = { i: ctx.i, n: ctx.n, t: ctx.t || 0 };
  for (const name in (vars || {})) env[name] = varValueAt(vars[name], ctx.t);
  return env;
}

// —— 终端输出 ——

// 动态值（如 this.time）每帧都会产生新行，播放期必须封顶，避免 DOM 与内存无限增长。
const MAX_TERMINAL_LINES = 200;

// 单个函数对象运行时可持有的粒子数上限：阻止恶意脚本逐帧无限 spawn 造成内存/渲染 DoS。
const MAX_FX_PARTICLES = 100000;

export function fxTerminalClear(fx) {
  if (fx) {
    fx._terminal = [];
    fx._terminalRev = (fx._terminalRev || 0) + 1;
  }
}

// 终端输出：每条为一行 { kind:'info'|'error', text, count }。
// 连续相同的行在写入时即合并（count 递增），渲染端据此显示 `[info] xxx (x2)` 形式的折叠行。
// 每次写入推进 _terminalRev，供渲染端判断是否需要重建终端 DOM。
export function fxTerminalPush(fx, line, kind) {
  if (!fx) return;
  if (!Array.isArray(fx._terminal)) fx._terminal = [];
  const k = kind === 'error' ? 'error' : 'info';
  const text = String(line == null ? '' : line);
  for (const part of text.split('\n')) {
    const last = fx._terminal[fx._terminal.length - 1];
    if (last && last.kind === k && last.text === part) {
      last.count = (last.count || 1) + 1;
    } else {
      fx._terminal.push({ kind: k, text: part, count: 1 });
    }
  }
  if (fx._terminal.length > MAX_TERMINAL_LINES) {
    fx._terminal.splice(0, fx._terminal.length - MAX_TERMINAL_LINES);
  }
  fx._terminalRev = (fx._terminalRev || 0) + 1;
}

// —— 粒子存储与运行时 ——

function markFxError(fx, e) {
  if (fx) {
    const msg = (e && e.message) ? e.message : String(e);
    fx._error = msg;
    // 同一错误只上报一次：rebuild 与后续帧调度可能对同一损坏状态重复求值，
    // 避免终端把同一个 setup/process 错误合并成误导性的 (xN)。
    if (fx._lastError !== msg) {
      fx._lastError = msg;
      fxTerminalPush(fx, localizeScriptError(msg), 'error');
    }
  }
}

function newParticleWrapper(fx, runtime) {
  const serial = runtime.spawnSerial++;
  return {
    pos: [0, 0, 0],
    color: [1, 1, 1, 1],
    vel: [0, 0, 0],
    scale: 1,
    glow: false,
    light: 0,
    life: -1,
    rotation: [0, 0, 0],   // 自转（度）；billboard=true 时忽略
    billboard: true,       // 广告牌模式（脚本逐粒子可改）
    spinSpace: 'local',    // 'local' | 'world'
    index: serial,
    cf: Object.create(null),
    alive: true,
    _spawnMs: runtime.curMs,
    _p: null,
    kill() { killParticle(fx, runtime, this); },
  };
}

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

function applySpawnConfig(w, config) {
  if (config == null || config.t !== 'obj') {
    throw new Error('this.spawn(config) requires an object');
  }
  for (const [key, v] of config.fields) {
    if (!SPAWN_CONFIG_FIELDS.has(key)) throw new Error(`unknown spawn config field '${key}'`);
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
        const clamp01 = (x) => Math.max(0, Math.min(1, x));
        w.color[0] = clamp01(c[0]);
        w.color[1] = clamp01(c[1]);
        w.color[2] = clamp01(c[2]);
        w.color[3] = c.length === 4 ? clamp01(c[3]) : 1;
        break;
      }
      case 'scale': w.scale = cfgNum(v, 'scale'); break;
      case 'glow': w.glow = (typeof v === 'boolean') ? v : cfgNum(v, 'glow') > 0.5; break;
      case 'light': w.light = Math.max(0, Math.min(15, Math.round(cfgNum(v, 'light')))); break;
      case 'life': {
        const n = Math.round(cfgNum(v, 'life'));
        w.life = Number.isFinite(n) ? (n < 0 ? -1 : n) : -1;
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
}

function syncParticleState(p) {
  const w = p._w;
  if (!w) return;
  const s = Number.isFinite(w.scale) ? w.scale : 1;
  p.scale[0] = s; p.scale[1] = s; p.scale[2] = 1;
  p.glow = !!w.glow;
  p.lightLevel = Math.max(0, Math.min(15, Math.round(w.light)));
  p.life = Number.isFinite(w.life) ? w.life : -1;
  p.billboard = !!w.billboard;
  p.spinSpace = w.spinSpace === 'world' ? 'world' : 'local';
  if (!Array.isArray(w.rotation)) w.rotation = [0, 0, 0];
  p.rotation = w.rotation;
}

function attachParticle(fx, w) {
  const p = {
    id: fx.id + ':p' + w.index,
    fx: fx.id,
    pos: w.pos,
    color: w.color,
    vel: w.vel,
    scale: [1, 1, 1],
    glow: false,
    lightLevel: 0,
    life: -1,
    rotation: w.rotation || [0, 0, 0],
    billboard: true,
    spinSpace: 'local',
    _fxIdx: w.index,
    _w: w,
  };
  w._p = p;
  state.particles.push(p);
  syncParticleState(p);
  return p;
}

function spawnFor(fx, runtime, config) {
  if (runtime.particles.length >= MAX_FX_PARTICLES) {
    throw new Error(`function object particle limit (${MAX_FX_PARTICLES}) exceeded`);
  }
  const w = newParticleWrapper(fx, runtime);
  if (config != null) applySpawnConfig(w, config);
  runtime.particles.push(w);
  attachParticle(fx, w);
  return w;
}

function removeStateParticle(p) {
  const si = state.particles.indexOf(p);
  if (si >= 0) state.particles.splice(si, 1);
  state.tracks = state.tracks.filter(tr => !tr.ids.includes(p.id));
  state.selected.delete(p.id);
}

function killParticle(fx, runtime, w) {
  if (!w.alive) return;
  w.alive = false;
  const li = runtime.particles.indexOf(w);
  if (li >= 0) runtime.particles.splice(li, 1);
  if (w._p) removeStateParticle(w._p);
}

function dropAllParticles(fx) {
  for (const p of [...state.particles]) {
    if (p.fx === fx.id) removeStateParticle(p);
  }
  if (fx._runtime) {
    fx._runtime.particles.length = 0;
    fx._runtime.spawnSerial = 0;
  }
}

// 按真实经过毫秒递减剩余寿命；到期（或 life 已为 0）立即移除。
// entry = max(spawnMs, fx.st)：setup 中 spawn 的粒子从 st 开始倒计时。
function decrementLifeMs(fx, runtime, fromMs, toMs) {
  const st = fx.st || 0;
  if (!(toMs > fromMs)) return;
  for (let i = runtime.particles.length - 1; i >= 0; i--) {
    const w = runtime.particles[i];
    const entry = Math.max(w._spawnMs, st);
    if (w.life >= 0 && toMs > entry) {
      const elapsed = toMs - Math.max(entry, fromMs);
      if (elapsed > 0) {
        if (w.life <= elapsed) {
          killParticle(fx, runtime, w);
        } else {
          w.life -= elapsed;
        }
      }
    }
  }
}

function ensureRuntime(fx) {
  if (fx._runtime) return fx._runtime;
  const program = getProgram(fx);
  const objState = createObjectState(fx.seed | 0);
  const st = fx.st || 0;
  const runtime = {
    particles: [],
    spawnSerial: 0,
    // 上一次已处理到的 50ms tick 边界（下一个边界 = cursorMs + 50）
    cursorMs: Math.ceil(st / 50) * 50 - 50,
    curMs: st,
    // 上一次跑过 tick/process 的时刻（`this.delta` 的分母）；null = 还没跑过，delta 记 0
    lastPhaseMs: null,
    objState,
    program,
  };
  fx._runtime = runtime;
  const spawn = (config) => spawnFor(fx, runtime, config);
  const setupEnv = {
    t: st,
    st,
    duration: fx.duration || 0,
    maxMs: maxMs(),
    vars: varsAt(fx, st),
    particles: runtime.particles,
    spawn,
    get: (name) => assetGet(name, st, false),
    print: line => fxTerminalPush(fx, line, 'info'),
  };
  runTopLevel(program, objState, setupEnv);
  runSetup(program, objState, setupEnv);
  for (const w of runtime.particles) {
    if (w._p) syncParticleState(w._p);
  }
  return runtime;
}

function makeCtx(fx, runtime, T) {
  // `this.delta`：距**上一次真正跑过 process/tick** 的毫秒数，按内容封顶。
  // 生成的物理（重力、阻尼、位移积分）全靠它；早期版本没给这个字段，
  // 于是生成程序里的 `this.delta` 直接抛 "this.delta is not available here"。
  // 封顶是为了让卡顿/跳帧不会把粒子一口气甩飞（与真实 dt 的常见做法一致）。
  const dt = runtime.lastPhaseMs == null ? 0 : Math.max(0, Math.min(MAX_PHASE_DELTA_MS, T - runtime.lastPhaseMs));
  return {
    t: T,
    st: fx.st || 0,
    duration: fx.duration || 0,
    maxMs: maxMs(),
    delta: dt,
    vars: varsAt(fx, T),
    particles: runtime.particles,
    spawn: (config) => spawnFor(fx, runtime, config),
    get: (name) => assetGet(name, T, state.playing || state.scrubbing),
    fastMath: !!fx.fastMath,
    print: line => fxTerminalPush(fx, line, 'info'),
  };
}

// 单个帧步长上限：100ms。超过按 100ms 算（20fps 以下就当成卡顿，不做大幅积分）。
const MAX_PHASE_DELTA_MS = 100;

// —— 帧调度：把函数对象推进到时间 T（毫秒） ——
// T < st：只保证 setup 已执行（初始粒子存在，渲染层按 st 隐藏）。
// 超过 duration：不再跑 tick/process（粒子保留，渲染层隐藏）。
// 正常：先按经过毫秒连续递减寿命，再补跑 (cursorMs, T] 内每个 50ms 边界的 tick()，最后跑一次 process()。
// 向后 seek：重建运行时（清空粒子、重跑 setup、重置游标）。

export function evaluateFxFrame(fx, T) {
  const st = fx.st || 0;
  const dur = fx.duration || 0;
  if (T < st) {
    try { ensureRuntime(fx); } catch (e) { markFxError(fx, e); }
    return;
  }
  if (dur > 0 && T >= st + dur) {
    try { ensureRuntime(fx); } catch (e) { markFxError(fx, e); }
    return;
  }

  let runtime;
  try {
    runtime = ensureRuntime(fx);
  } catch (e) {
    markFxError(fx, e);
    return;
  }

  // 向后 seek：确定性重算。
  if (T < runtime.curMs) {
    dropAllParticles(fx);
    fx._runtime = null;
    try {
      runtime = ensureRuntime(fx);
    } catch (e) {
      markFxError(fx, e);
      return;
    }
  }

  // 连续寿命递减 + 50ms 边界 tick()（先递减后 tick，与旧每 tick 顺序一致）。
  let b = runtime.cursorMs + 50;
  while (b <= T) {
    decrementLifeMs(fx, runtime, runtime.curMs, b);
    runtime.curMs = b;
    runtime.cursorMs = b;
    if (runtime.program.tick) {
      try {
        runTick(runtime.program, runtime.objState, makeCtx(fx, runtime, b));
        runtime.lastPhaseMs = b;
      } catch (e) {
        markFxError(fx, e);
        break;
      }
    }
    b += 50;
  }

  decrementLifeMs(fx, runtime, runtime.curMs, T);
  runtime.curMs = T;
  if (runtime.program.process) {
    try {
      runProcessFrame(runtime.program, runtime.objState, makeCtx(fx, runtime, T));
      runtime.lastPhaseMs = T;
    } catch (e) {
      markFxError(fx, e);
    }
  }
  for (const w of runtime.particles) {
    if (w._p) syncParticleState(w._p);
  }
}

// —— 函数对象重建 ——

export function rebuildFunctionObject(fx) {
  fx._program = undefined;
  fx._programSrc = undefined;
  fx._error = null;
  fx._lastError = null;
  fxTerminalClear(fx);
  dropAllParticles(fx);
  fx._runtime = null;
  try {
    ensureRuntime(fx);
  } catch (e) {
    markFxError(fx, e);
    dropAllParticles(fx);
    fx._runtime = null;
  }
  rebuildPoints();
  setDirty(true);
}

/* 校验源码但不改动任何粒子/轨道状态；成功返回 null，失败返回 Error。 */
export function validateFunctionScript(fx, sourceOverride) {
  const src = (sourceOverride != null ? sourceOverride : (fx.source || '')).trim();
  const program = parseProgram(src);
  const objState = createObjectState(fx.seed | 0);
  const st = fx.st || 0;
  const particles = [];
  let serial = 0;
  const spawn = (config) => {
    if (particles.length >= MAX_FX_PARTICLES) {
      throw new Error(`function object particle limit (${MAX_FX_PARTICLES}) exceeded`);
    }
    const w = {
      pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0],
      scale: 1, glow: false, light: 0, life: -1,
      rotation: [0, 0, 0], billboard: true, spinSpace: 'local',
      index: serial++, cf: Object.create(null), alive: true, _spawnMs: st,
      kill() { this.alive = false; },
    };
    if (config != null) applySpawnConfig(w, config);
    particles.push(w);
    return w;
  };
  const env = { t: st, st, duration: fx.duration || 0, maxMs: maxMs(), vars: varsAt(fx, st), particles, spawn, get: (name) => assetGet(name, st, false), print: () => {} };
  runTopLevel(program, objState, env);
  runSetup(program, objState, env);
  if (program.tick) runTick(program, objState, env);
  if (program.process) runProcessFrame(program, objState, env);
  return null;
}

// —— 预设 ——

export function applyPresetBuild(fx) {
  const preset = FUNCTION_PRESETS[fx.preset];
  if (!preset) return;
  const built = preset.build(fx.params || {});
  fx.vars = { ...built.vars };
  fx.source = built.source || '';
}

export function applyPreset(fx, presetId) {
  const preset = FUNCTION_PRESETS[presetId];
  if (!preset) return;
  fx.preset = presetId;
  fx.params = {};
  for (const p of preset.params) fx.params[p.key] = p.def;
  applyPresetBuild(fx);
}

export function createFunctionObject(presetId) {
  pushUndo();
  const fx = {
    id: nextFunctionId(), name: presetId ? t('fx.preset.' + presetId) : t('fx.defaultName'),
    center: [0, 0, 0],
    source: '',
    seed: 0,
    vars: {},
    duration: 5000,
    preset: null,
    params: null,
    fastMath: false,
    frameSync: false,
    spinSpace: 'local',
    rotSpace: 'local',
  };
  state.functions.push(fx);
  if (presetId) applyPreset(fx, presetId);
  state.selectedFunction = fx.id;
  state.selected = new Set();
  state.selectedGroup = null;
  state.selectedCamera = null; // 新建函数对象即选中它，取消摄像机选中
  try {
    rebuildFunctionObject(fx);
  } catch (e) {
    void modalAlert(t('fx.exprError'), e.message);
  }
  refreshFunctionPanel();
  import('../ui/preset-panel.js').then((m) => { if (m.refreshPresetPanel) m.refreshPresetPanel(); }).catch(() => {});
  return fx;
}

export function deleteFunctionObject(fxId) {
  pushUndo();
  const fx = state.functions.find(f => f.id === fxId);
  if (fx) dropAllParticles(fx);
  state.functions = state.functions.filter(f => f.id !== fxId);
  state.tracks = state.tracks.filter(tr => !tr.ids.includes('f:' + fxId)); // 移除整体变换轨道
  if (state.selectedFunction === fxId) state.selectedFunction = null;
  state.expandedParticles.delete('f:' + fxId);
  rebuildPoints();
  refreshFunctionPanel();
  import('../ui/preset-panel.js').then((m) => { if (m.refreshPresetPanel) m.refreshPresetPanel(); }).catch(() => {});
}