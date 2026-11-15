/* script-lang 便捷语法测试：lambda / 对象 / when / 管道 / 颜色 / apply / spawn(config) 等 */
import { describe, it, expect } from 'vitest';
import {
  parseProgram,
  createObjectState,
  runSetup,
  runProcessFrame,
  evalExpression,
  evalExpressionValue,
} from '../../src/script/script-lang.js';

// 照 generators.js 的 spawn(config) 行为写的最小宿主实现：应用已知字段，拒绝未知字段。
const SPAWN_FIELDS = new Set(['position', 'color', 'velocity', 'scale', 'glow', 'light', 'life', 'uv', 'lightShape', 'lightIntensity']);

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
    return v;
  }
  throw new Error(`spawn config '${field}' requires a vec${len} or array`);
}
function cfgColor(v) {
  if (v && v.t === 'color') return [v.r, v.g, v.b, v.a];
  if (v && v.t === 'vec4') return [v.x, v.y, v.z, v.w];
  if (v && v.t === 'vec3') return [v.x, v.y, v.z];
  if (Array.isArray(v) && (v.length === 3 || v.length === 4)) return v;
  throw new Error("spawn config 'color' requires a color, vec3, vec4 or array");
}

function makeRuntime() {
  const particles = [];
  let serial = 0;
  const spawn = (config) => {
    const w = {
      pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0],
      scale: 1, glow: false, light: 0, life: -1, index: serial++,
      cf: Object.create(null), alive: true,
      kill() { this.alive = false; const i = particles.indexOf(this); if (i >= 0) particles.splice(i, 1); },
    };
    if (config != null) {
      if (config.t !== 'obj') throw new Error('this.spawn(config) requires an object');
      for (const [k, v] of config.fields) {
        if (!SPAWN_FIELDS.has(k)) throw new Error(`unknown spawn config field '${k}'`);
        if (k === 'position') { const c = cfgVec(v, 'position', 3); w.pos[0] = c[0]; w.pos[1] = c[1]; w.pos[2] = c[2]; }
        else if (k === 'velocity') { const c = cfgVec(v, 'velocity', 3); w.vel[0] = c[0]; w.vel[1] = c[1]; w.vel[2] = c[2]; }
        else if (k === 'color') {
          const c = cfgColor(v);
          const clamp01 = (x) => Math.max(0, Math.min(1, x));
          w.color[0] = clamp01(c[0]); w.color[1] = clamp01(c[1]); w.color[2] = clamp01(c[2]);
          w.color[3] = c.length === 4 ? clamp01(c[3]) : 1;
        } else if (k === 'scale') w.scale = cfgNum(v, 'scale');
        else if (k === 'glow') w.glow = (typeof v === 'boolean') ? v : cfgNum(v, 'glow') > 0.5;
        else if (k === 'light') w.light = Math.max(0, Math.min(15, Math.round(cfgNum(v, 'light'))));
        else if (k === 'life') { const n = Math.round(cfgNum(v, 'life')); w.life = Number.isFinite(n) ? (n < 0 ? -1 : n) : -1; }
        else if (k === 'uv') { const c = cfgVec(v, 'uv', 2); w.cf.uv = c; }
      }
    }
    particles.push(w);
    return w;
  };
  return { particles, spawn };
}

function evalSetup(src, vars = {}) {
  const program = parseProgram('func setup() {\n' + src + '\n}');
  const obj = createObjectState(0);
  const rt = makeRuntime();
  runSetup(program, obj, { t: 0, duration: 100, vars, particles: rt.particles, spawn: rt.spawn });
  return { particles: rt.particles, obj };
}

// 完整源码（可含自定义函数）。
function runFull(src) {
  const program = parseProgram(src);
  const obj = createObjectState(0);
  const rt = makeRuntime();
  runSetup(program, obj, { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn });
  return { particles: rt.particles, obj };
}

function evalProcess(src) {
  const program = parseProgram('func process() {\n' + src + '\n}');
  const obj = createObjectState(0);
  const rt = makeRuntime();
  runProcessFrame(program, obj, { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 });
  return { particles: rt.particles, obj };
}

describe('lambda', () => {
  it('it 隐式参数按实参绑定', () => {
    expect(evalExpression('( { it * 2 } )(21)', { vars: {} })).toBe(42);
  });

  it('显式参数列表', () => {
    expect(evalExpression('( { a, b -> a + b } )(2, 3)', { vars: {} })).toBe(5);
  });

  it('闭包捕获外层 let 并按引用读取后续修改', () => {
    const { particles } = runFull(`
func f() {
  let x = 10
  let g = { x + 1 }
  x = 100
  return g()
}
func setup() {
  let _p = this.spawn()
  _p.scale = f()
}
`);
    expect(particles[0].scale).toBe(101);
  });

  it('尾随 lambda 追加为最后一个实参', () => {
    const { particles } = runFull(`
func apply2(a, fn) { return fn(a) + fn(a) }
func setup() {
  let _p = this.spawn()
  _p.scale = apply2(5) { it * 2 }
}
`);
    expect(particles[0].scale).toBe(20);
  });

  it('return 立即返回，块值为最后一条表达式的值', () => {
    expect(evalExpression('( { 1\n 2\n return 99\n 3 } )()', { vars: {} })).toBe(99);
    expect(evalExpression('( { 1\n 2\n 3 } )()', { vars: {} })).toBe(3);
  });

  it('无参 lambda 以 0 实参调用时访问 it 抛错', () => {
    expect(() => evalExpression('( { it } )()', { vars: {} })).toThrow(/no-argument lambda/);
  });

  it('无参 lambda 以 ≥2 实参调用抛错', () => {
    expect(() => evalExpression('( { it } )(1, 2)', { vars: {} })).toThrow(/at most 1 argument/);
  });
});

describe('对象字面量', () => {
  it('读写与嵌套', () => {
    const { particles } = evalSetup(`
let _o = { a: 1, b: { c: 2 } }
_o.a = 3
_o["x"] = 5
let _p = this.spawn()
_p.scale = _o.a + _o.b.c + _o.x
`);
    expect(particles[0].scale).toBe(10);
  });

  it('缺失键读取 undefined', () => {
    const { particles } = evalSetup(`
let _o = { a: 1 }
let _p = this.spawn()
_p.scale = _o.nope == undefined ? 7 : 0
`);
    expect(particles[0].scale).toBe(7);
  });

  it('对象解构（含缺失键与 const）', () => {
    const { particles } = evalSetup(`
let _o = { a: 1, b: 2, c: 3 }
let { a, b, z } = _o
const { c } = _o
let _p = this.spawn()
_p.scale = a + b + c + (z == undefined ? 10 : 0)
`);
    expect(particles[0].scale).toBe(16);
  });
});

describe('when', () => {
  it('表达式形式按 == 匹配（数值容差）', () => {
    expect(evalExpression('when(2) { 1 -> 10; 2 -> 20; else -> 30 }', { vars: {} })).toBe(20);
    expect(evalExpression('when(0.1 + 0.2) { 0.3 -> 7; else -> 0 }', { vars: {} })).toBe(7);
  });

  it('表达式形式必须 else', () => {
    expect(() => parseProgram('func f() { let x = when(1) { 1 -> 2 } }')).toThrow(/requires an else/);
  });

  it('语句形式：匹配执行，无匹配且无 else 跳过', () => {
    const { particles } = evalSetup(`
let _p = this.spawn()
_p.hit = 0
when(5) { 5 -> _p.hit = 1; 9 -> _p.hit = 2 }
_p.scale = _p.hit
`);
    expect(particles[0].scale).toBe(1);
    expect(particles[0].cf.hit).toBe(1);

    const rt2 = evalSetup(`
let _p = this.spawn()
_p.hit = 0
when(7) { 5 -> _p.hit = 1 }
_p.scale = _p.hit
`);
    expect(rt2.particles[0].cf.hit).toBe(0);
    expect(rt2.particles[0].scale).toBe(0);
  });
});

describe('vec3 方法链变换', () => {
  it('rotateX/rotateY/rotateZ 方法', () => {
    expect(evalExpressionValue('vec(0,1,0).rotateX(PI/2)', { vars: {} }).z).toBeCloseTo(1, 9);
    expect(evalExpressionValue('vec(1,0,0).rotateY(PI/2)', { vars: {} }).z).toBeCloseTo(-1, 9);
    expect(evalExpressionValue('vec(1,0,0).rotateZ(PI/2)', { vars: {} }).y).toBeCloseTo(1, 9);
  });

  it('translate / scale 方法（任意维）', () => {
    expect(evalExpressionValue('vec(1,0,0).translate(1, 2, 3)', { vars: {} }).y).toBe(2);
    expect(evalExpressionValue('vec(1,2,3).scale(2)', { vars: {} }).x).toBe(2);
    expect(evalExpressionValue('vec(1,2,3).scale(vec(2,3,4))', { vars: {} }).z).toBe(12);
    expect(evalExpressionValue('vec2(1,2).translate(3,4)', { vars: {} }).y).toBe(6);
  });

  it('方法链可多行', () => {
    const w = evalExpressionValue('vec(1,0,0).rotateZ(PI/2)\n  .rotateX(PI/2)', { vars: {} });
    expect(w.y).toBeCloseTo(0, 9);
    expect(w.z).toBeCloseTo(1, 9);
  });
});

describe('vec 实例方法', () => {
  it('len / len2 / dot / cross / normalize / dist', () => {
    expect(evalExpression('vec(3,4,0).len()', { vars: {} })).toBe(5);
    expect(evalExpression('vec(3,4,0).len2()', { vars: {} })).toBe(25);
    expect(evalExpression('vec(1,0,0).dot(vec(0,1,0))', { vars: {} })).toBe(0);
    const c = evalExpressionValue('vec(1,0,0).cross(vec(0,1,0))', { vars: {} });
    expect(c.z).toBe(1);
    expect(evalExpression('vec(3,4,0).normalize().len()', { vars: {} })).toBeCloseTo(1, 9);
    expect(evalExpression('vec(0,0,0).dist(vec(3,4,0))', { vars: {} })).toBe(5);
  });

  it('angleTo / project / reflect / lerp', () => {
    expect(evalExpression('vec(1,0,0).angleTo(vec(0,1,0))', { vars: {} })).toBeCloseTo(Math.PI / 2, 9);
    const p = evalExpressionValue('vec(1,2,3).project(vec(1,0,0))', { vars: {} });
    expect(p.x).toBe(1);
    expect(p.y).toBe(0);
    const r = evalExpressionValue('vec(1,1,0).reflect(vec(1,0,0))', { vars: {} });
    expect(r.x).toBeCloseTo(-1, 9);
    expect(r.y).toBeCloseTo(1, 9);
    const l = evalExpressionValue('vec(0,0,0).lerp(vec(2,4,6), 0.5)', { vars: {} });
    expect(l.y).toBe(2);
  });

  it('cross 仅 vec3', () => {
    expect(() => evalExpression('vec2(1,0).cross(vec2(0,1))', { vars: {} })).toThrow(/vec3/);
  });
});

describe('新内建', () => {
  it('hash：同样的输入给同样的结果', () => {
    expect(evalExpression('hash(0, 0)', { vars: {} })).toBe(0.1467951601371169);
    expect(evalExpression('hash(1, 2)', { vars: {} })).toBe(0.8555258302949369);
    expect(evalExpression('hash(12345, 67890)', { vars: {} })).toBe(0.7039536042138934);
  });

  it('phases 逐键 smoothstep', () => {
    const o = evalExpressionValue('phases(0.5, { a: [0, 1], b: [10, 20] })', { vars: {} });
    expect(o.t).toBe('obj');
    expect(o.fields.get('a')).toBeCloseTo(0.5, 9);
    expect(o.fields.get('b')).toBe(0);
  });

  it('repeat 按下标调用 lambda，count 截断', () => {
    const { particles } = evalSetup(`
let _p = this.spawn()
let _s = 0
repeat(4.7) { _s = _s + it + 1 }
_p.scale = _s
`);
    expect(particles[0].scale).toBe(10); // 1+2+3+4
  });

  it('repeat count ≤ 0 不执行', () => {
    const { particles } = evalSetup(`
let _p = this.spawn()
let _s = 0
repeat(0) { _s = _s + 1 }
_p.scale = _s
`);
    expect(particles[0].scale).toBe(0);
  });

  it('norm(a, b) = a / max(b-1, 1)', () => {
    expect(evalExpression('norm(5, 10)', { vars: {} })).toBeCloseTo(5 / 9, 12);
    expect(evalExpression('norm(0, 3)', { vars: {} })).toBe(0);
  });
});

describe('this.spawn(config)', () => {
  it('应用 position/color/scale，无参保持兼容', () => {
    const { particles } = evalSetup(`
let _a = this.spawn({ position: vec(1,2,3), color: color(0.2,0.4,0.6,0.8), scale: 2 })
let _b = this.spawn()
`);
    expect(particles[0].pos).toEqual([1, 2, 3]);
    expect(particles[0].color[0]).toBeCloseTo(0.2);
    expect(particles[0].color[3]).toBeCloseTo(0.8);
    expect(particles[0].scale).toBe(2);
    expect(particles[1].pos).toEqual([0, 0, 0]);
  });

  it('未知字段抛错', () => {
    expect(() => evalSetup('let _p = this.spawn({ nope: 1 })')).toThrow(/unknown spawn config field 'nope'/);
  });

  it('uv 写入自定义字段', () => {
    const { particles } = evalSetup('let _p = this.spawn({ uv: [2, 3] })');
    expect(particles[0].cf.uv).toEqual([2, 3]);
  });
});

describe('color 方法与 HSV', () => {
  it('color 构造与分量方法（无参=读，带参=写）', () => {
    const c = evalExpressionValue('color(1, 0.5, 0, 1)', { vars: {} });
    expect(c.t).toBe('color');
    expect(c.g).toBe(0.5);
    expect(evalExpressionValue('color(1,0,0,1).red(0.25)', { vars: {} }).r).toBe(0.25);
    expect(evalExpressionValue('color(1,0,0,1).red()', { vars: {} })).toBe(1);
    expect(evalExpressionValue('color(1,0,0,1).alpha(0.5)', { vars: {} }).a).toBe(0.5);
    expect(evalExpressionValue('color(1,0,0,0.3).alpha()', { vars: {} })).toBe(0.3);
  });

  it('toHSV / toRGB 返回对象', () => {
    const hsv = evalExpressionValue('color(1,0,0,1).toHSV()', { vars: {} });
    expect(hsv.t).toBe('obj');
    expect(hsv.fields.get('s')).toBe(1);
    expect(hsv.fields.get('v')).toBe(1);
    const rgb = evalExpressionValue('color(1,0,0,0.5).toRGB()', { vars: {} });
    expect(rgb.fields.get('r')).toBe(1);
    expect(rgb.fields.get('a')).toBe(0.5);
  });

  it('hue / saturation / value / shift_hue 方法', () => {
    const g = evalExpressionValue('color(1,0,0,1).hue(0.3333333333333333)', { vars: {} });
    expect(g.g).toBeCloseTo(1, 9);
    const gray = evalExpressionValue('color(0.5,0.5,0.5,1).saturation(0)', { vars: {} });
    expect(gray.r).toBeCloseTo(0.5, 9);
    const bright = evalExpressionValue('color(0.5,0,0,1).value(1)', { vars: {} });
    expect(bright.r).toBeCloseTo(1, 9);
    const shifted = evalExpressionValue('color(1,0,0,1).shift_hue(0.3333333333333333)', { vars: {} });
    expect(shifted.g).toBeCloseTo(1, 9);
    expect(evalExpressionValue('color(1,0,0,1).hue()', { vars: {} })).toBeCloseTo(0, 9);
  });
});

describe('particle.color 与 apply', () => {
  it('p.color 读取返回 color，写入接受 color 与 vec4', () => {
    const { particles } = evalSetup(`
let _p = this.spawn()
_p.color = color(0.2, 0.4, 0.6, 0.8)
let _s = _p.color.r + _p.color.g + _p.color.b + _p.color.a
_p.scale = _s
`);
    expect(particles[0].color[0]).toBeCloseTo(0.2);
    expect(particles[0].scale).toBeCloseTo(2, 9);

    const rt2 = evalSetup('let _p = this.spawn(); _p.color = vec(0.5, 0.5, 0.5)');
    expect(rt2.particles[0].color).toEqual([0.5, 0.5, 0.5, 1]);
  });

  it('p.color.a 分量写入仍写 alpha', () => {
    const { particles } = evalSetup('let _p = this.spawn(); _p.color.a = 0.25');
    expect(particles[0].color[3]).toBeCloseTo(0.25);
  });

  it('apply 接收者作用域：裸名优先解析为粒子字段，找不到再查外层', () => {
    const { particles } = evalSetup(`
let _p = this.spawn()
let _k = 7
_p.apply {
  position = [1, 2, 3]
  scale = _k + 1
}
let _q = this.spawn()
_q.scale = _p.scale
`);
    expect(particles[0].pos).toEqual([1, 2, 3]);
    expect(particles[0].scale).toBe(8);
    expect(particles[1].scale).toBe(8);
  });

  it('apply 内 this 指向接收者，返回该粒子', () => {
    const { particles } = evalSetup(`
let _p = this.spawn()
let _r = _p.apply { this.position = [4, 5, 6] }
_r.scale = 3
`);
    expect(particles[0].pos).toEqual([4, 5, 6]);
    expect(particles[0].scale).toBe(3);
  });
});

describe('process 新节点走字节码 VM', () => {
  function evalProcessVm(src) {
    const program = parseProgram('func process() {\n' + src + '\n}');
    const obj = createObjectState(0);
    const rt = makeRuntime();
    runProcessFrame(program, obj, { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 });
    return { particles: rt.particles, obj, program };
  }

  it('含 when/对象字面量的 process 不再改用 AST 解释', () => {
    const { particles, program } = evalProcessVm(`
let _p = this.spawn()
let _o = { a: 3 }
_p.scale = when(_o.a) { 3 -> _o.a * 2; else -> 0 }
`);
    expect(program._vmUnsupported).toBeUndefined();
    expect(particles[0].scale).toBe(6);
  });

  it('lambda/pipe/destructure/whenstmt 均走 VM', () => {
    const { particles, program } = evalProcessVm(`
let _p = this.spawn()
let _f = { a, b -> a + b }
let _o = { a: 7, b: 8 }
let { a, b } = _o
let _v = vec3(1, 0, 0).rotateX(0)
let _s = _f(a, b) + _v.x
when(_s) { 16 -> _p.scale = 1; else -> _p.scale = 2 }
`);
    expect(program._vmUnsupported).toBeUndefined();
    expect(particles[0].scale).toBe(1);
  });

  it('apply 内 this 绑定接收者且捕获局部变量', () => {
    const { particles, program } = evalProcessVm(`
let _c = 2
let _p = this.spawn()
let _r = _p.apply { this.position = [1, 2, 3]; this.scale = _c * 2 }
_r.life = 5
`);
    expect(program._vmUnsupported).toBeUndefined();
    expect(particles[0].pos).toEqual([1, 2, 3]);
    expect(particles[0].scale).toBe(4);
    expect(particles[0].life).toBe(5);
  });

  it('repeat 尾随 lambda 在 VM 中按 it 累加', () => {
    const { particles, program } = evalProcessVm(`
let _p = this.spawn()
let _s = 0
repeat(4) { _s = _s + it }
_p.scale = _s
`);
    expect(program._vmUnsupported).toBeUndefined();
    expect(particles[0].scale).toBe(6);
  });
});