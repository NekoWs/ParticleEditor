/* script-lang v12 spawn 模型测试 */
import { describe, it, expect } from 'vitest';
import {
  parseProgram,
  createObjectState,
  runSetup,
  runTick,
  runProcessFrame,
  runTopLevel,
  evalExpression,
  evalExpressionValue,
  vmUnsupported,
} from '../../src/script/script-lang.js';

function makeRuntime() {
  const particles = [];
  let serial = 0;
  const spawn = () => {
    const w = {
      pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0],
      scale: 1, glow: false, light: 0, life: -1, index: serial++,
      rotation: [0, 0, 0], billboard: true, spinSpace: 'local',
      cf: Object.create(null), alive: true,
      kill() { this.alive = false; const i = particles.indexOf(this); if (i >= 0) particles.splice(i, 1); },
    };
    particles.push(w);
    return w;
  };
  return { particles, spawn };
}

function evalProcess(src, ctxOver = {}) {
  const program = parseProgram('func process() {\n' + src + '\n}');
  const obj = createObjectState(0);
  const rt = makeRuntime();
  const ctx = { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0, view: { scale: 1, offset: [0, 0, 0] }, ...ctxOver };
  runProcessFrame(program, obj, ctx);
  return { particles: rt.particles, obj, ctx };
}

function evalSetup(src, vars = {}) {
  const program = parseProgram('func setup() {\n' + src + '\n}');
  const obj = createObjectState(0);
  const rt = makeRuntime();
  const env = { t: 0, duration: 100, vars, particles: rt.particles, spawn: rt.spawn, view: { scale: 1, offset: [0, 0, 0] } };
  runSetup(program, obj, env);
  return { particles: rt.particles, obj, ctx: env };
}

describe('parser（v12 func 顶层）', () => {
  it('解析 setup/tick/process 与自定义函数', () => {
    const p = parseProgram('func setup() {}\nfunc tick() {}\nfunc process() {}\nfunc f(a, b) {}');
    expect(p.setup.name).toBe('setup');
    expect(p.tick.name).toBe('tick');
    expect(p.process.params).toEqual([]);
    expect(p.functions.has('f')).toBe(true);
  });

  it('process 不接受参数', () => {
    expect(() => parseProgram('func process(a) {}')).toThrow(/must not take parameters/);
    expect(() => parseProgram('func process(a, b) {}')).toThrow(/must not take parameters/);
  });

  it('自定义函数不能使用 setup/tick/process 保留名', () => {
    expect(() => parseProgram('func setup() {} func setup() {}')).toThrow(/duplicate lifecycle/);
  });

  it('解析 for-of', () => {
    const p = parseProgram('func process() { for (const q of this.particles) { q.life = 1; } }');
    expect(p.process.body.body[0].type).toBe('forof');
  });

  it('解析连续声明 let a = 1, b = 2, c = 3', () => {
    const p = parseProgram('let a = 1, b = 2, c = 3\nfunc process() {}');
    const d = p.globals[0];
    expect(d.type).toBe('declare');
    expect(d.kind).toBe('let');
    expect(d.decls.map(x => x.name)).toEqual(['a', 'b', 'c']);
    expect(d.decls.map(x => x.init.value)).toEqual([1, 2, 3]);
  });

  it('const 连续声明每个都必须带初始值', () => {
    expect(() => parseProgram('const a = 1, b\nfunc process() {}')).toThrow(/const/);
  });
});

describe('分号可选与换行断句（Kotlin 严格式）', () => {
  it('换行分隔多条语句', () => {
    const p = parseProgram('func process() {\na = 1\nb = 2\n}');
    expect(p.process.body.body.map(s => s.type)).toEqual(['assign', 'assign']);
  });

  it('分号允许同行多语句，} 可结束最后一条语句', () => {
    const p = parseProgram('func process() { a = 1; b = 2 }');
    expect(p.process.body.body.map(s => s.type)).toEqual(['assign', 'assign']);
  });

  it('行尾运算符续行，行首运算符不续行', () => {
    const p = parseProgram('func process() {\na = 1 +\n2\n}');
    expect(p.process.body.body).toHaveLength(1);
    expect(p.process.body.body[0].type).toBe('assign');
    expect(() => parseProgram('func process() {\na = 1\n-2\n}')).toThrow(/expression statement must be a function call/);
  });

  it('行首 . 续接上一行（方法链可多行）', () => {
    const p = parseProgram('func process() {\nfoo()\n.bar()\n}');
    expect(p.process.body.body).toHaveLength(1);
    expect(p.process.body.body[0].type).toBe('expr');
    expect(p.process.body.body[0].expr.type).toBe('method');
    expect(p.process.body.body[0].expr.method).toBe('bar');
  });

  it('return 后换行视为无返回值', () => {
    const p = parseProgram('func f() {\nreturn\nx = 1\n}');
    const st = p.functions.get('f').body.body;
    expect(st[0].type).toBe('return');
    expect(st[0].expr).toBeNull();
    expect(st[1].type).toBe('assign');
  });

  it('} 也能结束 return 语句（无返回值写法不长在行尾）', () => {
    const p = parseProgram('func f() {\nif (a) { return }\nx = 1\n}');
    const st = p.functions.get('f').body.body;
    expect(st[0].type).toBe('if');
    expect(st[0].then.body[0].type).toBe('return');
    expect(st[0].then.body[0].expr).toBeNull();
  });

  it('return 的值与 } 同行也读得对', () => {
    const p = parseProgram('func f() {\nif (a) { return 1 }\n}');
    expect(p.functions.get('f').body.body[0].then.body[0].expr.value).toBe(1);
  });

  it('do-while 结尾分号可省略', () => {
    const p = parseProgram('func f() {\ndo { } while (a)\n}');
    expect(p.functions.get('f').body.body[0].type).toBe('do');
  });

  it('for-of 可省略 const', () => {
    const p = parseProgram('func process() { for (p of this.particles) { } }');
    expect(p.process.body.body[0].type).toBe('forof');
  });
});

describe('复合赋值运算符 += -= *= /= %= ^=', () => {
  it('setup：粒子字段与自定义字段复合赋值（AST 路径）', () => {
    const { particles } = evalSetup('let _p = this.spawn(); _p.scale = 2; _p.scale += 3; _p.a = 5; _p.a *= 2;');
    expect(particles[0].scale).toBe(5);
    expect(particles[0].cf.a).toBe(10);
  });

  it('process：局部变量与 for 递进复合赋值（VM 路径）', () => {
    const { particles } = evalProcess(`
let _p = this.spawn()
let s = 0
for (let i = 0; i < 5; i += 1) {
  s += i
}
_p.scale = s
`);
    expect(particles[0].scale).toBe(10);
  });

  it('process：向量整体与分量复合赋值（VM 路径）', () => {
    const { particles } = evalProcess(`
let _p = this.spawn()
_p.pos = [1, 2, 3]
_p.pos += vec(4, 5, 6)
_p.pos.x += 10
_p.scale = _p.pos.x
`);
    expect(particles[0].pos).toEqual([15, 7, 9]);
    expect(particles[0].scale).toBe(15);
  });

  it('process：幂与取模复合赋值（VM 路径）', () => {
    const { particles } = evalProcess(`
let _p = this.spawn()
let x = 2
x ^= 3
x += 1
x %= 3
_p.scale = x
`);
    expect(particles[0].scale).toBe(0); // 2^3=8 → +1=9 → %3=0
  });
});

describe('表达式求值（单表达式 ctx）', () => {
  it('算术/向量/矩阵', () => {
    expect(evalExpression('sin(PI/2)', { vars: {} })).toBeCloseTo(1);
    expect(evalExpression('2^3^2', { vars: {} })).toBe(512);
    expect(evalExpressionValue('vec(1,2,3).x', { vars: {} })).toBe(1);
    expect(evalExpressionValue('mat3(vec(1,0,0), vec(0,1,0), vec(0,0,1)) * vec(1,2,3)', { vars: {} }).z).toBe(3);
  });
  it('旧表达式 ctx 仍支持 this.index（UV 字段表达式）', () => {
    expect(evalExpression('this.index % 4', { i: 3, n: 16, t: 0, duration: 100, vars: {} })).toBe(3);
  });
  it('三元运算符允许换行', () => {
    expect(evalExpression('true ?\n 1 :\n 2', { vars: {} })).toBe(1);
    expect(evalExpression('false\n ? 1\n : 2', { vars: {} })).toBe(2);
    expect(evalExpression('true\n  ? 10\n  : 20', { vars: {} })).toBe(10);
  });
});

describe('spawn / particles / 自定义字段', () => {
  it('setup spawn 粒子并写内建属性', () => {
    const { particles } = evalSetup(`
for (let _k = 0; _k < 3; _k = _k + 1) {
  let _p = this.spawn();
  _p.pos = [_k, 0, 0];
  _p.color = [1, 0, 0, 0.5];
  _p.scale = 2;
  _p.life = 10;
}`);
    expect(particles.length).toBe(3);
    expect(particles[1].pos).toEqual([1, 0, 0]);
    expect(particles[1].color[3]).toBeCloseTo(0.5);
    expect(particles[1].scale).toBe(2);
    expect(particles[1].life).toBe(10);
  });

  it('自定义字段读写，未设置读 undefined', () => {
    const { particles } = evalSetup('let _p = this.spawn(); _p.foo = 7; _p.bar = _p.foo + 1;');
    expect(particles[0].cf.foo).toBe(7);
    expect(particles[0].cf.bar).toBe(8);
    const rt = makeRuntime();
    rt.spawn();
    const program = parseProgram('func process() { for (const _p of this.particles) { _p.nothing = _p.unknown; } }');
    runProcessFrame(program, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 });
    // noinspection JSUnresolvedVariable —— 这里就是要断言这个字段没被设上
    expect(rt.particles[0].cf.nothing).toBeUndefined();
  });

  it('rotation/billboard/spinSpace 读写与默认值（AST + VM 一致）', () => {
    const { particles } = evalSetup('let _p = this.spawn(); _p.rotation = [10, 20, 30]; _p.billboard = 0; _p.spinSpace = "world";');
    expect(particles[0].rotation).toEqual([10, 20, 30]);
    expect(particles[0].billboard).toBe(false);
    expect(particles[0].spinSpace).toBe('world');
    // 分量写回（VM 路径：process 循环体）
    const rt = makeRuntime();
    rt.spawn();
    const program = parseProgram('func process() { for (const _p of this.particles) { _p.rotation.y = _p.rotation.y + 5; _p.billboard = 1; } }');
    runProcessFrame(program, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 });
    expect(rt.particles[0].rotation).toEqual([0, 5, 0]);
    expect(rt.particles[0].billboard).toBe(true);
    // 非法 spinSpace 报错
    expect(() => evalSetup('let _p = this.spawn(); _p.spinSpace = "side";')).toThrow(/spinSpace/);
  });

  it('p.index 只读，spawn 序号递增', () => {
    const { particles } = evalSetup('let _a = this.spawn(); let _b = this.spawn(); let _c = this.spawn();');
    expect(particles.map(p => p.index)).toEqual([0, 1, 2]);
    const rt = makeRuntime();
    rt.spawn();
    const program = parseProgram('func process() { for (const _p of this.particles) { _p.index = 5; } }');
    expect(() => runProcessFrame(program, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 })).toThrow(/read-only/);
  });

  it('p.scale 标量写法原样存读（不破坏旧脚本）', () => {
    const { particles } = evalSetup('let _p = this.spawn(); _p.scale = 2.5;');
    expect(particles[0].scale).toBe(2.5);
    const rt = makeRuntime();
    rt.spawn();
    const program = parseProgram('func process() { for (const _p of this.particles) { _p.scale = _p.scale + 0.5; } }');
    runProcessFrame(program, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 });
    expect(rt.particles[0].scale).toBe(1.5);
  });

  it('p.scale 向量写法：vec2 补 z=1、vec3 原样、2/3 个数数组等价（AST setup 与 VM process 一致）', () => {
    // AST 路径：setup 里三种写法各来一次
    const ast = evalSetup(`
let _a = this.spawn();
_a.scale = vec2(3, 0.5);
let _b = this.spawn();
_b.scale = vec3(3, 0.5, 2);
let _c = this.spawn();
_c.scale = [4, 1];`);
    expect(ast.particles.map(p => p.scale)).toEqual([[3, 0.5, 1], [3, 0.5, 2], [4, 1, 1]]);
    // VM 路径：同样的写法放进 process 循环体
    const rt = makeRuntime();
    for (let i = 0; i < 3; i++) rt.spawn();
    const program = parseProgram(`func process() {
  for (const _p of this.particles) {
    if (_p.index == 0) { _p.scale = vec2(3, 0.5); }
    if (_p.index == 1) { _p.scale = vec3(3, 0.5, 2); }
    if (_p.index == 2) { _p.scale = [4, 1]; }
  }
}`);
    runProcessFrame(program, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 });
    expect(rt.particles.map(p => p.scale)).toEqual(ast.particles.map(p => p.scale));
  });

  it('p.scale 向量写入后读成 vec3：可读分量、可整体回写（VM process）', () => {
    const rt = makeRuntime();
    rt.spawn();
    const program = parseProgram(`func process() {
  for (const _p of this.particles) {
    _p.scale = vec2(2, 0.5);
    _p.scale.y = _p.scale.x + 1;
  }
}`);
    runProcessFrame(program, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 });
    expect(rt.particles[0].scale).toEqual([2, 3, 1]);
    // 分量写回在 setup（AST）路径同样成立
    const { particles } = evalSetup('let _p = this.spawn(); _p.scale = vec3(1, 2, 3); _p.scale.z = 9;');
    expect(particles[0].scale).toEqual([1, 2, 9]);
  });

  it('p.scale 非法写法报错（vec4、四个数的数组、字符串）', () => {
    expect(() => evalSetup('let _p = this.spawn(); _p.scale = vec4(1, 2, 3, 4);'))
      .toThrow(/particle\.scale requires a num, vec2 or vec3/);
    expect(() => evalSetup('let _p = this.spawn(); _p.scale = [1, 2, 3, 4];'))
      .toThrow(/particle\.scale requires a num, vec2, vec3 or array of 2-3 numbers/);
    expect(() => evalSetup('let _p = this.spawn(); _p.scale = "big";')).toThrow(/particle\.scale/);
    // VM 路径：数组元素类型不合法
    const rt = makeRuntime();
    rt.spawn();
    const program = parseProgram('func process() { for (const _p of this.particles) { _p.scale = ["a", 1]; } }');
    expect(() => runProcessFrame(program, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 }))
      .toThrow(/particle\.scale\[0]/);
  });

  it('this.viewScale / this.viewOffset：设置、读回与默认值（AST setup 与 VM process 一致）', () => {
    // AST 路径（setup）
    const ast = evalSetup(`
this.viewScale = 3
this.viewOffset = vec2(1, -2)
let _p = this.spawn()
_p.s = this.viewScale
_p.o = this.viewOffset`);
    expect(ast.ctx.view.scale).toBe(3);
    expect(ast.ctx.view.offset).toEqual([1, -2, 0]);
    expect(ast.particles[0].cf.s).toBe(3);
    expect(ast.particles[0].cf.o.y).toBe(-2);
    // VM 路径（process）：同一套语义，读回自己设的值
    const vm = evalProcess('this.viewScale = 0.5\nthis.viewOffset = [4, 5, 6]');
    expect(vm.ctx.view.scale).toBe(0.5);
    expect(vm.ctx.view.offset).toEqual([4, 5, 6]);
    // 默认值 1 / 0
    const def = evalSetup('let _p = this.spawn()\n_p.s = this.viewScale\n_p.o = this.viewOffset');
    expect(def.ctx.view.scale).toBe(1);
    expect(def.particles[0].cf.s).toBe(1);
    expect(def.particles[0].cf.o).toMatchObject({ x: 0, y: 0, z: 0 });
  });

  it('this 的视图变换只这两个可写，其余仍只读；非法取值报错', () => {
    expect(() => evalSetup('this.time = 1')).toThrow(/read-only/);
    expect(() => evalSetup('this.particles = 1')).toThrow(/read-only/);
    expect(() => evalSetup('this.viewScale = "x"')).toThrow(/viewScale requires a num/);
    expect(() => evalSetup('this.viewOffset = 5')).toThrow(/viewOffset requires a vec3/);
    expect(() => evalProcess('this.viewOffset = [1, 2]')).toThrow(/viewOffset/);
  });

  it('apply{} 里 this.viewScale/viewOffset 仍指函数对象，不会落进粒子自定义字段', () => {
    const { particles, ctx } = evalSetup(`
let _p = this.spawn()
this.viewScale = 4
_p.apply { this.viewScale = 9; this.viewOffset = vec2(1, 2) }
_p.a = this.viewScale`);
    expect(ctx.view.scale).toBe(9);
    expect(ctx.view.offset).toEqual([1, 2, 0]);
    expect(particles[0].cf.viewScale).toBeUndefined();
    expect(particles[0].cf.a).toBe(9);      // 读的是对象上的值，不是粒子字段
  });

  it('p.a = 1 按自定义字段写入（setup AST 路径）', () => {
    const { particles } = evalSetup('let _p = this.spawn(); _p.a = 1;');
    expect(particles[0].cf.a).toBe(1);
  });

  it('p.a 未设置时读取 undefined，设置后读取原值（AST 路径）', () => {
    const rt = makeRuntime();
    const program = parseProgram('func setup() {\nlet _p = this.spawn()\nlet _x = _p.a\n_p.a = 5\n_p.b = _p.a + 1\n}');
    runSetup(program, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn });
    expect(rt.particles[0].cf.a).toBe(5);
    expect(rt.particles[0].cf.b).toBe(6);
  });

  it('p.a = 1 在 process VM 路径同样按自定义字段写入（保留原始别名 a 而非 w）', () => {
    const rt = makeRuntime();
    rt.spawn();
    const program = parseProgram('func process() { for (const _p of this.particles) { _p.a = 1; _p.scale = _p.a + 1; } }');
    runProcessFrame(program, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 });
    expect(rt.particles[0].cf.a).toBe(1);
    expect(rt.particles[0].cf.w).toBeUndefined();
    expect(rt.particles[0].scale).toBe(2);
  });

  it('process VM 中局部向量分量赋值正常', () => {
    const rt = makeRuntime();
    rt.spawn();
    const program = parseProgram('func process() { for (const _p of this.particles) { let _v = vec(1, 2, 3); _v.x = 7; _p.scale = _v.x; } }');
    runProcessFrame(program, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 });
    expect(rt.particles[0].scale).toBe(7);
  });

  it('p.color.a 分量赋值仍是颜色 alpha', () => {
    const { particles } = evalSetup('let _p = this.spawn(); _p.color.a = 0.25;');
    expect(particles[0].color[3]).toBeCloseTo(0.25);
    expect(particles[0].cf.a).toBeUndefined();
  });

  it('p.color.a 分量赋值在 process VM 路径仍是颜色 alpha', () => {
    const rt = makeRuntime();
    rt.spawn();
    const program = parseProgram('func process() { for (const _p of this.particles) { _p.color.a = 0.25; } }');
    runProcessFrame(program, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 });
    expect(rt.particles[0].color[3]).toBeCloseTo(0.25);
    expect(rt.particles[0].cf.a).toBeUndefined();
  });

  it('p.color.alpha 分量赋值与读取（process VM 路径）', () => {
    const rt = makeRuntime();
    rt.spawn();
    const program = parseProgram('func process() { for (const _p of this.particles) { _p.color.alpha = 0.25; _p.scale = _p.color.alpha; } }');
    runProcessFrame(program, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 });
    expect(rt.particles[0].color[3]).toBeCloseTo(0.25);
    expect(rt.particles[0].scale).toBeCloseTo(0.25);
    expect(rt.particles[0].cf.alpha).toBeUndefined();
  });

  it('p.color.alpha 分量赋值与读取（setup AST 路径）', () => {
    const { particles } = evalSetup('let _p = this.spawn(); _p.color.alpha = 0.25; _p.scale = _p.color.alpha;');
    expect(particles[0].color[3]).toBeCloseTo(0.25);
    expect(particles[0].scale).toBeCloseTo(0.25);
  });

  it('vec4.alpha 是 w 别名，color 未知成员报错说明实际类型', () => {
    const rt = makeRuntime();
    rt.spawn();
    const program = parseProgram('func process() { for (const _p of this.particles) { let _v = vec4(1, 2, 3, 4); _p.scale = _v.alpha; } }');
    runProcessFrame(program, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 });
    expect(rt.particles[0].scale).toBe(4);
    expect(() => evalSetup('let _p = this.spawn(); let _c = _p.color; _c.foo = 1;')).toThrow(/member '\.foo' requires a particle or object, got color/);
    expect(() => evalProcess('let _v = vec(1, 2, 3); _v.foo = 1;')).toThrow(/member '\.foo' requires a particle or object, got vec3/);
  });

  it('p.kill 立即移除', () => {
    const rt = makeRuntime();
    const program = parseProgram('func process() { for (const _p of this.particles) { if (_p.index == 1) { _p.kill(); } } }');
    for (let i = 0; i < 3; i++) rt.spawn();
    runProcessFrame(program, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 });
    expect(rt.particles.map(p => p.index)).toEqual([0, 2]);
  });

  it('this.particles.size() 与下标访问', () => {
    const rt = makeRuntime();
    for (let i = 0; i < 3; i++) rt.spawn();
    const program = parseProgram('func process() { let _n = this.particles.size(); let _p = this.particles[1]; _p.scale = _n; }');
    runProcessFrame(program, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 });
    expect(rt.particles[1].scale).toBe(3);
  });

  it('this.particles.size 属性写法与 .size() 等价（setup=AST、process=VM 都认）', () => {
    const rt = makeRuntime();
    for (let i = 0; i < 3; i++) rt.spawn();
    const program = parseProgram(
      'func setup() { for (const _p of this.particles) { _p.scale = this.particles.size; } }\n' +
      'func process() { for (const _p of this.particles) { _p.light = this.particles.size; } }',
    );
    const obj = createObjectState(0);
    const ctx = { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 };
    runSetup(program, obj, ctx);
    expect(rt.particles.map(p => p.scale)).toEqual([3, 3, 3]);
    runProcessFrame(program, obj, ctx);
    expect(rt.particles.map(p => p.light)).toEqual([3, 3, 3]);
  });

  it('数组的 .size 属性同样认；列表/数组数量只读，未知成员报错并提示写法', () => {
    const rt = makeRuntime();
    rt.spawn();
    const ok = parseProgram('func process() { let _a = [1, 2, 3]; for (const _p of this.particles) { _p.scale = _a.size + this.particles.size; } }');
    runProcessFrame(ok, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 });
    expect(rt.particles[0].scale).toBe(4);   // 3 + 1

    const writeList = parseProgram('func process() { this.particles.size = 2; }');
    expect(() => runProcessFrame(writeList, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 }))
      .toThrow(/read-only/);

    const writeArr = parseProgram('func process() { let _a = [1]; _a.size = 2; }');
    expect(() => runProcessFrame(writeArr, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 }))
      .toThrow(/array '\.size' is read-only/);

    const unknown = parseProgram('func process() { let _n = this.particles.count; }');
    expect(() => runProcessFrame(unknown, createObjectState(0), { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 }))
      .toThrow(/particle list has no member '\.count'/);
  });
});

describe('tick / process 帧调度（script-lang 层）', () => {
  it('runTick 执行 tick 体，runProcessFrame 执行 process 体（无参数）', () => {
    const rt = makeRuntime();
    for (let i = 0; i < 2; i++) rt.spawn();
    const program = parseProgram('func tick() { for (const _p of this.particles) { _p.life = _p.life + 1; } }\nfunc process() { for (const _p of this.particles) { _p.scale = 1.5; } }');
    const obj = createObjectState(0);
    runTick(program, obj, { t: 1, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn });
    expect(rt.particles[0].life).toBe(0);
    runProcessFrame(program, obj, { t: 1, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 16.7 });
    expect(rt.particles[0].scale).toBe(1.5);
  });

  it('顶层变量在 if 内再写后仍可正确求值（VM 提升回归）', () => {
    const { particles } = evalProcess(`
let _p = this.spawn()
let t = 0
if (this.duration > 0) {
  t = this.time / this.duration
}
t = clamp(t, 0, 1)
let open = smoothstep(0, 1, t)
_p.scale = open
`, { t: 50 });
    expect(particles[0].scale).toBeCloseTo(0.5);
  });

  it('全局 let 处处可写，const 只读', () => {
    const program = parseProgram('let gv = 5\nconst cv = 2\nfunc setup() { gv = gv + 1; }\nfunc process() { gv = gv + 1; }');
    const rt = makeRuntime();
    const obj = createObjectState(0);
    runTopLevel(program, obj, { t: 0, duration: 100, vars: {} });
    runSetup(program, obj, { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn });
    expect(obj.globals.get('gv')).toBe(6);
    runProcessFrame(program, obj, { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0 });
    expect(obj.globals.get('gv')).toBe(7);
    expect(() => {
      const p2 = parseProgram('const c = 1\nfunc process() { c = 2; }');
      const o2 = createObjectState(0);
      runTopLevel(p2, o2, { t: 0, duration: 100, vars: {} });
      runProcessFrame(p2, o2, { t: 0, duration: 100, vars: {}, particles: [], spawn: () => ({}), deltaMs: 0 });
    }).toThrow(/const/);
  });

  it('顶层连续声明按源码顺序初始化', () => {
    const program = parseProgram('let a = 1, b = a + 1, c = b + a\nfunc process() {}');
    const obj = createObjectState(0);
    runTopLevel(program, obj, { t: 0, duration: 100, vars: {} });
    expect(obj.globals.get('a')).toBe(1);
    expect(obj.globals.get('b')).toBe(2);
    expect(obj.globals.get('c')).toBe(3);
  });

  it('setup 中连续声明（AST 路径）', () => {
    const { particles } = evalSetup('let a = 2, b = 3, c = a * b\nlet _p = this.spawn()\n_p.scale = c');
    expect(particles[0].scale).toBe(6);
  });

  it('process 中连续声明（VM 路径）', () => {
    const { particles } = evalProcess(`
let a = 2, b = 3, c = a + b
let _p = this.spawn()
_p.scale = c
`);
    expect(particles[0].scale).toBe(5);
  });

  it('const 连续声明只读（VM 路径）', () => {
    expect(() => evalProcess('const a = 1, b = 2\na = 3\n')).toThrow(/const/);
  });

  it('rand(seed)：同样的输入给同样的结果', () => {
    const a = evalExpression('rand(7)', { vars: {} });
    const b = evalExpression('rand(7)', { vars: {} });
    expect(a).toBe(b);
  });

  it('process 中 const 局部声明可正常初始化且只读（VM 路径）', () => {
    const { particles } = evalProcess(`
const a = 0
let _p = this.spawn()
_p.scale = a
`);
    expect(particles[0].scale).toBe(0);
    expect(() => evalProcess('const a = 0\na = 1\n')).toThrow(/const/);
  });
});

/* 循环里的 return 必须编成字节码：漏收块作用域时编译器会写出「return 后跟 EXIT_SCOPE」的死代码，
 * 条件跳转落到 RETURN 上、栈上没值，VM 直接抛 unknown bytecode op undefined，然后被
 * runProcessFrame 静默回退 AST（合法脚本，只是慢一个量级）。下面锁住两件事：
 * ① 这些写法确实走 VM（_vmUnsupported 不为真）；② VM 结果与回退 AST 逐帧一致。 */
describe('循环里的 return（VM 编译 + AST 一致性）', () => {
  // [名字, 源码]；名字里 ASCII 与中文混写会被检查器告警，所以用数组而不是对象键
  const LOOP_RETURNS = [
    // 这一条是原始崩法：while 体就是那个块，`if` 的假分支会落到块末尾的 EXIT_SCOPE/RETURN 上
    ['while 体直接 return（原始崩法）', 'let out = 0\nfunc process() {\n  let a = 0\n  while (a < 3) { a = a + 1; if (a > 1) { return } }\n}'],
    ['while', 'let out = 0\nfunc process() {\n  let a = 0\n  while (a < 5) {\n    a = a + 1\n    if (a > 2) { return }\n    out = out + a\n  }\n  out = 1000\n}'],
    ['for', 'let out = 0\nfunc process() {\n  for (let i = 0; i < 6; i = i + 1) {\n    if (i > 3) { return }\n    out = out + i\n  }\n  out = -1\n}'],
    ['for-of', 'let out = 0\nfunc process() {\n  let arr = [5, 6, 7, 8]\n  for (const v of arr) { if (v > 6) { return }\n    out = out + v\n  }\n  out = -1\n}'],
    ['do-while', 'let out = 0\nfunc process() {\n  let a = 0\n  do {\n    a = a + 1\n    if (a > 3) { return }\n    out = out + a\n  } while (a < 20)\n  out = -1\n}'],
    ['嵌套块里', 'let out = 0\nfunc process() {\n  let a = 0\n  while (a < 9) {\n    a = a + 1\n    if (a > 1) { if (a > 3) { return } }\n    out = out + a\n  }\n  out = 1000\n}'],
    ['带返回值', 'let out = 0\nfunc f(x) {\n  let a = 0\n  while (a < 9) { a = a + 1; if (a > x) { return a * 10 } }\n  return -1\n}\nfunc process() { out = f(4) }'],
  ];

  // 跑 3 帧，把全局标量、视图变换、粒子几何都记下来（VM 与 AST 两条路各来一份）
  function framesOf(source, forceAst) {
    const program = parseProgram(source);
    if (forceAst) program._vmUnsupported = true;   // runProcessFrame 见它就走 AST 回退
    const obj = createObjectState(3);
    const rt = makeRuntime();
    const ctx = { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 6.25, view: { scale: 1, offset: [0, 0, 0] } };
    runTopLevel(program, obj, ctx);
    runSetup(program, obj, ctx);
    const frames = [];
    for (let i = 0; i < 3; i++) {
      ctx.t = i * 6.25;
      runProcessFrame(program, obj, ctx);
      const globals = {};
      for (const k of [...obj.globals.keys()].sort()) {
        const v = obj.globals.get(k);
        if (typeof v === 'number' || typeof v === 'boolean') globals[k] = v;
      }
      frames.push(JSON.stringify({
        globals,
        view: [ctx.view.scale, ctx.view.offset[0], ctx.view.offset[1]],
        particles: rt.particles.map((p) => [p.pos[0], p.pos[1], p.rotation[2], Array.isArray(p.scale) ? p.scale[0] : p.scale, p.color[3], p.billboard]),
      }));
    }
    return { frames, vmUnsupported: program._vmUnsupported === true };
  }

  for (const [label, source] of LOOP_RETURNS) {
    it(`${label} 里的 return 走字节码 VM，且与 AST 回退结果逐帧一致`, () => {
      const vm = framesOf(source, false);
      const ast = framesOf(source, true);
      expect(vm.vmUnsupported, '应当编成字节码：回退 AST 会慢一个量级').toBe(false);
      expect(vm.frames).toEqual(ast.frames);
    });
  }

  it('for-of 遍历进入循环时的数组和粒子列表，保留随机调用顺序', () => {
    const source = `
let out = 0
func setup() { this.spawn(); this.spawn(); this.spawn(); }
func process() {
  const values = [2, 4]
  for (let value of values) {
    values.push(6)
    value = value + 1
    out = out + value
  }
  for (const particle of this.particles) {
    const next = this.spawn()
    next.pos = [particle.index, rand(), out]
    particle.kill()
  }
}
`;
    const vm = framesOf(source, false);
    expect(vm.vmUnsupported).toBe(false);
    expect(vm.frames).toEqual(framesOf(source, true).frames);
    const lastFrame = JSON.parse(vm.frames.at(-1));
    expect(lastFrame.globals.out).toBe(24);
    expect(lastFrame.particles.map(p => p[0])).toEqual([6, 7, 8]);
  });
});

/* 面板那条「未走字节码」提示的取值来源：vmUnsupported(program) 必须与真跑一帧后
 * runProcessFrame 自己的判断完全一致——否则界面上写的和实际跑的不是一件事，提示就成了假消息。 */
describe('vmUnsupported 与真实回退同一个值', () => {
  // [名字, 源码, 期望「没走字节码」]；名字混写 ASCII 与中文会被检查器告警，所以用数组而不是对象键
  const CASES = [
    ['普通每帧脚本', 'func process() { let p = this.spawn(); p.pos.x = 1; }', false],
    ['循环里带返回值（刚修过的那类）', 'func process() { let a = 0; while (a < 5) { a = a + 1; if (a > 2) { return } } }', false],
    ['循环里带中断与跳过语句（编译期硬拒绝）', 'func process() { for (let i = 0; i < 5; i = i + 1) { if (i == 2) { continue; } if (i > 3) { break; } } }', true],
    ['只有初始化没有每帧脚本', 'func setup() { let p = this.spawn(); }', false],
  ];

  for (const [label, source, expected] of CASES) {
    it(`${label}：面板值 = 真跑一帧后的回退标志`, () => {
      const panelValue = vmUnsupported(parseProgram(source));

      const program = parseProgram(source);
      const obj = createObjectState(0);
      const rt = makeRuntime();
      const ctx = { t: 0, duration: 100, vars: {}, particles: rt.particles, spawn: rt.spawn, deltaMs: 0, view: { scale: 1, offset: [0, 0, 0] } };
      runProcessFrame(program, obj, ctx);

      expect(panelValue).toBe(expected);
      expect(panelValue).toBe(program._vmUnsupported === true);
    });
  }

  it('不用先跑一帧就能判出来，判定结果写回 program._vmUnsupported', () => {
    const program = parseProgram('func process() { for (let i = 0; i < 2; i = i + 1) { if (i == 1) { break; } } }');
    expect(program._vmUnsupported, '光解析不判定：面板必须靠 vmUnsupported() 才有值').toBeUndefined();
    expect(vmUnsupported(program)).toBe(true);
    expect(program._vmUnsupported).toBe(true);
  });
});
