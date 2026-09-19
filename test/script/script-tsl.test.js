// 手写脚本 GPU 段编译器（script-tsl）：结构与回退判定测试（Node 里建图，不跑 GPU）。
// 语义按 script-lang-spec §3：process 对象级执行，this 只读，改粒子走 for (const p of this.particles)。
import { describe, it, expect } from 'vitest';
import { compileScriptProcessTSL } from '../../src/script/script-tsl.js';
import { PARTICLE_FIELD_COUNT } from '../../src/script/emit-wgsl.js';

const P = (body, cap) => compileScriptProcessTSL(`func process() {\n${body}\n}\n`, { cap });

describe('script-tsl：可编译子集', () => {
  it('对象级纯计算 + 粒子循环（位置/速度/缩放）→ 编译成功', () => {
    const r = P(`
      let g = 0.49
      for (const p of this.particles) {
        p.velocity = p.velocity + [0, g, 0]
        p.position = p.position + p.velocity
        p.scale = sin(p.position.x) * 0.5 + 1
      }
    `, 64);
    expect(r.ok).toBe(true);
    expect(r.cap).toBe(64);
    const arr = /** @type {Float32Array} */ (r.attr.array);
    expect(arr.length).toBe(64 * PARTICLE_FIELD_COUNT);
    expect(r.computeFn.count).toBe(64);
  });

  it('颜色/分量写回、多个粒子循环顺序并入、控制流 → 编译成功', () => {
    const r = P(`
      let t2 = this.time / 1000
      for (const p of this.particles) {
        p.color = [sin(t2), 0.5, 0.2, 1]
        p.color.a = 0.8
        p.position.x = p.position.x + 0.1
        if (p.scale > 2) { p.scale = 2 }
        let i = 0
        while (i < 3) { p.scale = p.scale + i; i = i + 1 }
      }
      for (const p of this.particles) {
        p.life = p.life - 1
      }
    `);
    expect(r.ok).toBe(true);
  });

  it('白名单内建（clamp/smoothstep/norm/atan2/vec）→ 编译成功', () => {
    const r = P(`
      for (const p of this.particles) {
        p.scale = clamp(smoothstep(0, 1, p.position.x), 0, 1) + norm([1, 2, 3]) + atan2(p.position.x, 1)
      }
    `);
    expect(r.ok).toBe(true);
  });
});

describe('script-tsl：如实回退 CPU', () => {
  it('noise 等未实现内建 → 回退并点名', () => {
    const r = P('  for (const p of this.particles) { p.scale = noise(p.x, p.y, 0) }\n');
    expect(r.ok).toBe(false);
    expect(String(r.reason)).toContain('noise');
  });

  it('没有 this.particles 循环 → 回退并说明', () => {
    const r = P('  let a = 1 + 2\n');
    expect(r.ok).toBe(false);
    expect(String(r.reason)).toContain('this.particles');
  });

  it('对象级纯控制流可内联（if 声明供循环用）→ 编译成功', () => {
    const r = P(`
      if (this.time > 0) { let a = 1 }
      for (const p of this.particles) { p.scale = a }
    `);
    expect(r.ok).toBe(true);
  });

  it('对象级免同步段（字符串）→ 编译成功并标记 mixedFree', () => {
    const r = P(`
      let s = "hi"
      for (const p of this.particles) { p.scale = 1 }
    `);
    expect(r.ok).toBe(true);
    expect(r.mixedFree).toBe(true);
  });

  it('循环体内含 CPU 语句（字符串）→ 回退 VM', () => {
    const r = P(`
      for (const p of this.particles) {
        let s = "hi"
        p.scale = 1
      }
    `);
    expect(r.ok).toBe(false);
    expect(String(r.reason)).toContain('str');
  });

  it('this 只读字段之外的成员（this.delta）→ 回退', () => {
    const r = P('  for (const p of this.particles) { p.scale = this.delta }\n');
    expect(r.ok).toBe(false);
    expect(String(r.reason)).toContain('delta');
  });

  it('自定义粒子字段（p.foo 写+读）→ 编译成功，分配附加槽', () => {
    const r = P(`
      for (const p of this.particles) {
        p.foo = p.scale * 2
        p.scale = p.foo + 1
      }
    `);
    expect(r.ok).toBe(true);
    expect(r.stride).toBe(28);
    expect(Object.fromEntries(r.custom)).toEqual({ foo: 27 });
  });

  it('标准字段 rotation/billboard 读写、p.index 只读 → 编译成功', () => {
    const r = P(`
      for (const p of this.particles) {
        p.rotation = p.rotation + vec3(0, 1, 0)
        p.billboard = 0
        p.scale = p.index
      }
    `);
    expect(r.ok).toBe(true);
    expect(r.stride).toBe(27);
  });

  it('写只读字段 p.index → 回退并点名', () => {
    const r = P('  for (const p of this.particles) { p.index = 3 }\n');
    expect(r.ok).toBe(false);
    expect(String(r.reason)).toContain('只读');
  });

  it('自定义字段超过 8 个 → 回退并点名', () => {
    const body = [];
    for (let i = 1; i <= 9; i++) body.push(`        p.f${i} = ${i}`);
    const r = P(`      for (const p of this.particles) {\n${body.join('\n')}\n      }`);
    expect(r.ok).toBe(false);
    expect(String(r.reason)).toContain('超过');
  });

  it('自定义函数内联（参数/局部变量/return 值）→ 编译成功', () => {
    const r = compileScriptProcessTSL(`
      func doubleIt(v) { return v * 2 }
      func process() {
        for (const p of this.particles) {
          p.scale = doubleIt(p.scale)
        }
      }
    `);
    expect(r.ok).toBe(true);
  });

  it('函数链调用与 if 内 return → 编译成功', () => {
    const r = compileScriptProcessTSL(`
      func clamp01(v) {
        if (v < 0) { return 0 }
        if (v > 1) { return 1 }
        return v
      }
      func gain(v) { return clamp01(v) * 2 }
      func process() {
        for (const p of this.particles) {
          p.scale = gain(p.scale)
        }
      }
    `);
    expect(r.ok).toBe(true);
  });

  it('递归调用 → 回退并点名', () => {
    const r = compileScriptProcessTSL(`
      func loop(v) { return loop(v - 1) }
      func process() {
        for (const p of this.particles) { p.scale = loop(3) }
      }
    `);
    expect(r.ok).toBe(false);
    expect(String(r.reason)).toContain('递归');
  });

  it('函数体用了未实现内建 → 回退并点名', () => {
    const r = compileScriptProcessTSL(`
      func nz(v) { return noise(v, 0, 0) }
      func process() {
        for (const p of this.particles) { p.scale = nz(p.scale) }
      }
    `);
    expect(r.ok).toBe(false);
    expect(String(r.reason)).toContain('noise');
  });

  it('循环内 return → 回退（暂不支持）', () => {
    const r = compileScriptProcessTSL(`
      func find(v) {
        let i = 0
        while (i < 4) {
          if (i > v) { return i }
          i = i + 1
        }
        return 0
      }
      func process() {
        for (const p of this.particles) { p.scale = find(p.scale) }
      }
    `);
    expect(r.ok).toBe(false);
    expect(String(r.reason)).toContain('循环内 return');
  });

  it('全局变量读写 → 回退', () => {
    const r = compileScriptProcessTSL(`
      let g = 0
      func process() {
        g = g + 1
        for (const p of this.particles) { p.scale = g }
      }
    `);
    expect(r.ok).toBe(false);
  });

  it('lambda（动态派发）→ 回退并点名', () => {
    const r = P(`
      for (const p of this.particles) {
        let f = { a -> a * 2 }
        p.scale = f(1)
      }
    `);
    expect(r.ok).toBe(false);
    expect(String(r.reason)).toContain('lambda');
  });

  it('this.spawn / p.apply → 回退', () => {
    expect(P('  this.spawn({ position: [0, 0, 0] })\n').ok).toBe(false);
    expect(P('  for (const p of this.particles) { p.apply { this.scale = 1 } }\n').ok).toBe(false);
  });

  it('语法错误 → 回退并带错误信息', () => {
    const r = compileScriptProcessTSL('func process() { this.scale = }\n');
    expect(r.ok).toBe(false);
    expect(String(r.reason)).toContain('语法错误');
  });
});