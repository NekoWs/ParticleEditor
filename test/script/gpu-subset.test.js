// P2 地基：手写脚本 GPU 子集判定与分块（宁严勿松）。
import { describe, it, expect } from 'vitest';
import { analyzeScriptGpu, classifyExpr } from '../../src/script/gpu-subset.js';
import { parseExpression } from '../../src/script/parser.js';
import { compileEmitter } from '../../src/script/emit-compile.js';

const expr = (s) => classifyExpr(parseExpression(s));

describe('表达式级 GPU 判定', () => {
  it('数值/变量/内建调用可 GPU；字符串/lambda/对象/未知调用不行', () => {
    expect(expr('1 + x * 2').gpu).toBe(true);
    expect(expr('noise(x, y, 0)').gpu).toBe(true);
    expect(expr('ease_in_out(0.3, 0, 1)').gpu).toBe(true);
    expect(expr('"hi"').gpu).toBe(false);
    expect(expr('{ a -> a * 2 }').gpu).toBe(false);
    expect(expr('{ a: 1 }').gpu).toBe(false);
    // 未知名按自定义函数对待（可内联）；函数体的递归检查在编译轮做
    expect(expr('notABuiltin(1)').gpu).toBe(true);
  });
  it('lambda 实参的调用不可 GPU（p.apply 等动态派发）', () => {
    expect(expr('p.apply { q -> q * 2 }').gpu).toBe(false);
  });
});

describe('脚本级分块与计划', () => {
  it('发射器风格（spawn 一次性 + 纯计算 process）→ setup 混合、process 全 GPU', () => {
    const r = analyzeScriptGpu(`
      func setup() {
        let i = 0
        while (i < 8) {
          this.spawn({ position: [sin(i), cos(i), 0], velocity: [0, 1, 0], color: [1, 0.5, 0.2, 1], life: 1000 })
          i = i + 1
        }
      }
      func process() {
        this.velocity = this.velocity + [0, 0.49, 0]
        this.position = this.position + this.velocity
      }
    `);
    expect(r.phases.setup.plan).toBe('mixed-free');
    expect(r.phases.process.plan).toBe('gpu');
    expect(r.overall).toBe('mixed-free');
  });

  it('process 里的 lambda（粒子级动态派发）→ 整段回退 CPU', () => {
    const r = analyzeScriptGpu(`
      func process() {
        let f = { a -> a * 2 }
        this.scale = f(1)
      }
    `);
    expect(r.phases.process.plan).toBe('cpu-fallback');
    expect(r.overall).toBe('cpu-fallback');
  });

  it('setup 里的 lambda 只算一次性 → 不触发回退，process 仍全 GPU', () => {
    const r = analyzeScriptGpu(`
      func setup() {
        let f = { a -> a * 2 }
        this.spawn({ position: [f(1), 0, 0], color: [1, 1, 1, 1], life: 100 })
      }
      func process() {
        this.scale = this.scale
      }
    `);
    expect(r.phases.setup.plan).toBe('mixed-free');
    expect(r.phases.process.plan).toBe('gpu');
  });

  it('process 里不碰粒子的 CPU 语句（字符串）→ 免同步混合', () => {
    const r = analyzeScriptGpu(`
      func process() {
        let s = "hello"
        this.scale = 1
      }
    `);
    expect(r.phases.process.plan).toBe('mixed-free');
    expect(r.phases.process.segments.map(x => x.kind)).toEqual(['cpu-free', 'gpu']);
  });

  it('when 语句在 process → 保守回退 CPU', () => {
    const r = analyzeScriptGpu(`
      func process() {
        when (this.x) {
          0 -> { this.scale = 1 }
          else -> { this.scale = 2 }
        }
      }
    `);
    expect(r.phases.process.plan).toBe('cpu-fallback');
  });

  it('tick 只算全局计数 → 全 GPU；空阶段标记 absent', () => {
    const r = analyzeScriptGpu(`
      let gTick = 0
      func tick() {
        gTick = gTick + 1
      }
      func process() {
        this.scale = noise(this.x, this.y, 0) * 0.5 + 1
      }
    `);
    expect(r.phases.tick.plan).toBe('gpu');
    expect(r.phases.setup.plan).toBe('absent');
    expect(r.overall).toBe('gpu');
  });

  it('自定义函数调用按可内联处理（函数体递归检查在编译轮补，判定不误杀）', () => {
    const r = analyzeScriptGpu(`
      func doubleIt(v) { return v * 2 }
      func process() {
        this.scale = doubleIt(this.scale)
      }
    `);
    expect(r.phases.process.plan).toBe('gpu');
  });

  it('发射器编译生成的脚本同样可判（setup 一次性、process 全 GPU）', () => {
    const built = compileEmitter(
      { placement: 'ring', count: 8, radius: 2, seed: 5 },
      [{ type: 'gravity', params: { g: 9.8 } }],
      {},
    );
    const r = analyzeScriptGpu(built.source);
    expect(r.phases.setup.plan).toBe('mixed-free');
    expect(r.phases.process.plan).toBe('gpu');
    expect(r.overall).toBe('mixed-free');
  });
});