// 手写脚本 GPU 段编译器（script-tsl）：结构与回退判定测试（Node 里建图，不跑 GPU）。
import { describe, it, expect } from 'vitest';
import { compileScriptProcessTSL } from '../../src/script/script-tsl.js';
import { PARTICLE_FIELD_COUNT } from '../../src/script/emit-wgsl.js';

const P = (body, cap) => compileScriptProcessTSL(`func process() {\n${body}\n}\n`, { cap });

describe('script-tsl：可编译子集', () => {
  it('纯数学 + 粒子字段读写 → 编译成功，缓冲尺寸 = cap×27', () => {
    const r = P('  this.scale = sin(this.x) * 0.5 + 1\n', 64);
    expect(r.ok).toBe(true);
    expect(r.cap).toBe(64);
    const arr = /** @type {Float32Array} */ (r.attr.array);
    expect(arr.length).toBe(64 * PARTICLE_FIELD_COUNT);
    expect(r.computeFn.count).toBe(64);
  });

  it('速度/位置积分、数组(vec)、分量访问 → 编译成功', () => {
    const r = P(`
      this.velocity = this.velocity + [0, 0.49, 0]
      this.position = this.position + this.velocity
      this.color = [sin(this.x), 0.5, this.y, 1]
      this.life = this.life - 1
    `);
    expect(r.ok).toBe(true);
  });

  it('if/while/for/break/continue/三元 → 编译成功', () => {
    const r = P(`
      let i = 0
      while (i < 4) {
        i = i + 1
        if (i == 2) { continue }
        this.scale = this.scale + i
      }
      for (let j = 0; j < 2; j = j + 1) {
        this.scale = this.scale + j
      }
      this.glow = (this.life > 10) ? 1 : 0
    `);
    expect(r.ok).toBe(true);
  });

  it('白名单内建（min/max/clamp/smoothstep/norm/atan2/vec）→ 编译成功', () => {
    const r = P('  this.scale = clamp(smoothstep(0, 1, this.x), 0, 1) + norm([1, 2, 3]) + atan2(this.x, 1)\n');
    expect(r.ok).toBe(true);
  });
});

describe('script-tsl：如实回退 CPU', () => {
  it('noise/fbm 等未实现内建 → 回退并点名', () => {
    const r = P('  this.scale = noise(this.x, this.y, 0)\n');
    expect(r.ok).toBe(false);
    expect(String(r.reason)).toContain('noise');
  });

  it('自定义函数调用 → 回退（内联编译后续轮做）', () => {
    const r = compileScriptProcessTSL(`
      func doubleIt(v) { return v * 2 }
      func process() {
        this.scale = doubleIt(this.scale)
      }
    `);
    expect(r.ok).toBe(false);
    expect(String(r.reason)).toContain('doubleIt');
  });

  it('process 里 lambda → 判定层回退', () => {
    const r = P('  let f = { a -> a * 2 }\n  this.scale = f(1)\n');
    expect(r.ok).toBe(false);
    expect(String(r.reason)).toContain('不可 GPU');
  });

  it('字符串（免同步段）→ 回退并说明原因', () => {
    const r = P('  let s = "hi"\n  this.scale = 1\n');
    expect(r.ok).toBe(false);
    expect(String(r.reason)).toContain('免同步');
  });

  it('全局变量读写 → 回退（CPU 侧拥有）', () => {
    const r = compileScriptProcessTSL(`
      let g = 0
      func process() {
        g = g + 1
        this.scale = g
      }
    `);
    expect(r.ok).toBe(false);
  });

  it('this.spawn / forof this.particles → 回退', () => {
    expect(P('  this.spawn({ position: [0, 0, 0] })\n').ok).toBe(false);
    expect(P('  for (const p of this.particles) { p.scale = 1 }\n').ok).toBe(false);
  });

  it('未知粒子字段 → 回退并点名', () => {
    const r = P('  this.foo = 1\n');
    expect(r.ok).toBe(false);
    expect(String(r.reason)).toContain('foo');
  });

  it('语法错误 → 回退并带错误信息', () => {
    const r = compileScriptProcessTSL('func process() { this.scale = }\n');
    expect(r.ok).toBe(false);
    expect(String(r.reason)).toContain('语法错误');
  });
});