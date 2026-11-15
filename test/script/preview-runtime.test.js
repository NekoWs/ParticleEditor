/* preview-runtime.js：一次性预览、spawn 配置应用与常驻运行时推进语义。 */
import { describe, it, expect } from 'vitest';

import { vec2, vec3, vec4 } from '../../src/script/vec.js';
import {
  applySpawnConfig, newPreviewParticle, runProgramPreview, createPreviewRunner,
} from '../../src/script/preview-runtime.js';

// 脚本层对象值：{ t:'obj', fields:Map }
const obj = (fields) => ({ t: 'obj', fields: new Map(Object.entries(fields)) });

describe('applySpawnConfig', () => {
  it('各字段一次写全', () => {
    const w = applySpawnConfig(newPreviewParticle(0), obj({
      position: [1, 2, 3],
      velocity: vec3(4, 5, 6),
      color: vec3(0.1, 0.2, 0.3),
      scale: 2,
      glow: 0.6,
      light: 7.6,
      life: 2.5,
      uv: [0.25, 0.5],
    }));
    expect(w.pos).toEqual([1, 2, 3]);
    expect(w.vel).toEqual([4, 5, 6]);
    expect(w.color).toEqual([0.1, 0.2, 0.3, 1]);   // 颜色缺 alpha 补 1
    expect(w.scale).toBe(2);
    expect(w.glow).toBe(true);
    expect(w.light).toBe(8);
    expect(w.life).toBe(3);
    expect(w.cf.uv).toEqual([0.25, 0.5]);
  });

  it('scale 标量原样、vec2 补 z=1、vec3/数组按轴', () => {
    const sc = (v) => applySpawnConfig(newPreviewParticle(0), obj({ scale: v })).scale;
    expect(sc(2)).toBe(2);
    expect(sc(vec2(3, 0.5))).toEqual([3, 0.5, 1]);
    expect(sc(vec3(3, 0.5, 2))).toEqual([3, 0.5, 2]);
    expect(sc([4, 1])).toEqual([4, 1, 1]);
    expect(sc([4, 1, 2])).toEqual([4, 1, 2]);
  });

  it('color vec4 保留 alpha；light 钳 0..15；life 负值与非有限统一 -1', () => {
    const w = applySpawnConfig(newPreviewParticle(0), obj({
      color: [0.1, 0.2, 0.3, 0.4],
      light: 99,
      life: -7,
    }));
    expect(w.color).toEqual([0.1, 0.2, 0.3, 0.4]);
    expect(w.light).toBe(15);
    expect(w.life).toBe(-1);
    const w2 = applySpawnConfig(newPreviewParticle(0), obj({ light: -3, life: Infinity }));
    expect(w2.light).toBe(0);
    expect(w2.life).toBe(-1);
  });

  it('glow 以 0.5 为界', () => {
    expect(applySpawnConfig(newPreviewParticle(0), obj({ glow: 0.5 })).glow).toBe(false);
    expect(applySpawnConfig(newPreviewParticle(0), obj({ glow: 0.51 })).glow).toBe(true);
  });

  it('未知字段：默认报错，allowCustom 放行进 cf', () => {
    expect(() => applySpawnConfig(newPreviewParticle(0), obj({ foo: 1 })))
      .toThrow("unknown spawn config field 'foo'");
    const w = applySpawnConfig(newPreviewParticle(0), obj({ dx: 3, name: 'x' }), { allowCustom: true });
    expect(w.cf.dx).toBe(3);
    expect(w.cf.name).toBe('x');
  });

  it('config 不是对象报错', () => {
    expect(() => applySpawnConfig(newPreviewParticle(0), null)).toThrow('this.spawn(config) requires an object');
    expect(() => applySpawnConfig(newPreviewParticle(0), vec3(0, 0, 0))).toThrow('this.spawn(config) requires an object');
  });

  it('字段类型/维数错误报错', () => {
    const t = (fields) => () => applySpawnConfig(newPreviewParticle(0), obj(fields));
    expect(t({ position: [1, 2] })).toThrow("spawn config 'position' requires an array of 3 numbers");
    expect(t({ position: 5 })).toThrow("spawn config 'position' requires a vec3 or array of 3 numbers");
    expect(t({ position: vec4(1, 2, 3, 4) })).toThrow("spawn config 'position' requires a vec3");
    expect(t({ velocity: vec3(1, 1, 1) })).not.toThrow();
    expect(t({ velocity: ['a', 0, 0] })).toThrow("spawn config 'velocity[0]' requires a num");
    expect(t({ color: 5 })).toThrow("spawn config 'color' requires a color, vec3, vec4 or [r,g,b(,a)]");
    expect(t({ scale: 'x' })).toThrow("spawn config 'scale' requires a num, vec2, vec3 or array of 2-3 numbers");
    expect(t({ scale: vec4(1, 1, 1, 1) })).toThrow("spawn config 'scale' requires a num, vec2, vec3 or array of 2-3 numbers");
    expect(t({ scale: [1, 2, 3, 4] })).toThrow("spawn config 'scale' requires a num, vec2, vec3 or array of 2-3 numbers");
    expect(t({ scale: [1, 'a'] })).toThrow("spawn config 'scale[1]' requires a num");
    expect(t({ light: 'x' })).toThrow("spawn config 'light' requires a num");
    expect(t({ life: 'x' })).toThrow("spawn config 'life' requires a num");
    expect(t({ uv: [1] })).toThrow("spawn config 'uv' requires an array of 2 numbers");
    expect(t({ uv: vec3(1, 1, 1) })).toThrow("spawn config 'uv' requires a vec2");
  });
});

describe('runProgramPreview', () => {
  it('空源码返回空结果', () => {
    expect(runProgramPreview('')).toEqual({ particles: [], truncated: false });
    expect(runProgramPreview('   \n  ')).toEqual({ particles: [], truncated: false });
    //noinspection JSCheckFunctionSignatures —— 故意传 null 试空入参
    expect(runProgramPreview(null)).toEqual({ particles: [], truncated: false });
  });

  it('射灯配置可读回并在 process 调光或清除', () => {
    const result = runProgramPreview(`
func setup() {
  this.spawn({ light: 15, lightShape: [12, 45, 25, 1, 0, -90, "smooth"] })
}
func process() {
  let p = this.particles[0]
  p.position.x = p.lightShape[1]
  p.lightIntensity = 0.5
  p.position.y = p.lightIntensity
  p.lightShape = []
  p.position.z = p.lightShape.size
}`)
    expect(result.particles[0].pos).toEqual([45, 0.5, 0]);
    expect(() => applySpawnConfig(newPreviewParticle(0), obj({
      lightShape: [65, 45, 25, 1, 0, -90, 'smooth'],
    }))).toThrow(/out of bounds/);
  });

  it('timeMs 前进：process 最后一帧在精确时刻', () => {
    const src = `func setup() {
  this.spawn()
}
func process() {
  for (const p of this.particles) {
    p.position = [this.time, this.delta, 0]
  }
}`;
    expect(runProgramPreview(src, { timeMs: 0 }).particles[0].pos).toEqual([0, 0, 0]);
    const r130 = runProgramPreview(src, { timeMs: 130 }).particles[0];
    expect(r130.pos[0]).toBe(130);
    expect(r130.pos[1]).toBe(30);   // 精确补帧 delta = 130 − 100
    const r100 = runProgramPreview(src, { timeMs: 100 }).particles[0];
    expect(r100.pos).toEqual([100, 50, 0]); // 整格时刻最后一帧是完整步长
  });

  it('spawn 超过 maxParticles 截断并标记 truncated', () => {
    const src = `func setup() {
  for (let i = 0; i < 10; i++) {
    this.spawn({ position: [i, 0, 0] })
  }
}`;
    const capped = runProgramPreview(src, { maxParticles: 3 });
    expect(capped.particles.length).toBe(3);
    expect(capped.truncated).toBe(true);
    const ok = runProgramPreview(src, { maxParticles: 20 });
    expect(ok.particles.length).toBe(10);
    expect(ok.truncated).toBe(false);
  });
});

describe('createPreviewRunner', () => {
  const HITS_SRC = `func setup() {
  let p = this.spawn()
  p.hits = 0
}
func process() {
  for (const p of this.particles) {
    p.hits = p.hits + 1
  }
}`;

  it('advanceTo 前进：相同 T 不重跑，向前才跑', () => {
    const runner = createPreviewRunner(HITS_SRC);
    // 创建时已跑 t=0 的 process 一帧
    //noinspection JSUnresolvedVariable —— cf.hits 是脚本写的自定义字段
    const hitsAt = (ms) => runner.advanceTo(ms).particles[0].cf.hits;
    expect(hitsAt(0)).toBe(1);
    expect(hitsAt(0)).toBe(1);   // 相同 T 不重跑
    expect(hitsAt(50)).toBe(2);
    expect(hitsAt(50)).toBe(2);
    expect(hitsAt(100)).toBe(3);
  });

  it('tick 按 50ms 网格执行', () => {
    const src = `func setup() {
  this.spawn()
}
func tick() {
  let p = this.spawn()
  p.when = this.time
}`;
    const runner = createPreviewRunner(src);
    expect(runner.advanceTo(0).particles.length).toBe(2);
    const r = runner.advanceTo(120);
    expect(r.particles.length).toBe(4);
    //noinspection JSUnresolvedVariable —— cf.when 是脚本写的自定义字段
    const whenAt = (i) => r.particles[i].cf.when;
    expect(whenAt(1)).toBe(0);
    expect(whenAt(2)).toBe(50);
    expect(whenAt(3)).toBe(100);
  });

  it('寿命到期 pruneExpired：life>=0 的粒子在 spawn 时刻 + life 移除', () => {
    const src = `func setup() {
  this.spawn({ position: [1, 0, 0], life: 200 })
  this.spawn({ position: [2, 0, 0], life: 100 })
  this.spawn({ position: [3, 0, 0], life: -1 })
}`;
    const runner = createPreviewRunner(src);
    expect(runner.advanceTo(99).particles.length).toBe(3);
    const r = runner.advanceTo(100);
    expect(r.particles.length).toBe(2);
    expect(r.particles[0].pos[0]).toBe(1);
    expect(r.particles[1].pos[0]).toBe(3);
    expect(runner.advanceTo(200).particles.length).toBe(1);
    expect(runner.advanceTo(5000).particles[0].pos[0]).toBe(3); // life=-1 永不过期
  });

  it('process 精确时刻补帧：env.t 与 this.time 一致', () => {
    const src = `func setup() {
  this.spawn()
}
func process() {
  for (const p of this.particles) {
    p.position = [this.time, this.delta, 0]
  }
}`;
    const runner = createPreviewRunner(src);
    const p = runner.advanceTo(130).particles[0];
    expect(p.pos[0]).toBe(130); // 最后一帧 this.time == 130
    expect(p.pos[1]).toBe(30);  // delta = 130 − 100（补帧剩余步长）
  });

  it('倒退重建、一次性推进与逐帧推进逐点一致', () => {
    // velocity 逐帧积分 + 阻尼：单步大步长与逐帧积分结果不同，可验出「逐段推进」
    const src = `func setup() {
  this.spawn({ position: [10, 0, 0], velocity: [5, 0, 0], life: 100000 })
}
func process() {
  for (const p of this.particles) {
    p.position = p.position + p.velocity * (this.delta / 1000)
    p.velocity = p.velocity * 0.96
  }
}`;
    const snap = (r) => r.particles.map((p) => ({ pos: [...p.pos], vel: [...p.vel] }));
    // 逐帧推进（正确基准）
    const step = createPreviewRunner(src);
    for (let t = 50; t <= 1900; t += 50) step.advanceTo(t);
    const base = snap(step.advanceTo(1964));
    // 一次性大跳
    const jump = createPreviewRunner(src);
    const jumped = snap(jump.advanceTo(1964));
    // 前进过头再倒退（重建）
    const back = createPreviewRunner(src);
    back.advanceTo(2000);
    const backtracked = snap(back.advanceTo(1964));
    for (const [name, got] of [['大跳', jumped], ['倒退', backtracked]]) {
      expect(got.length, name).toBe(base.length);
      for (let i = 0; i < base.length; i++) {
        for (let c = 0; c < 3; c++) {
          expect(got[i].pos[c], `${name} 粒子 ${i} pos[${c}]`).toBeCloseTo(base[i].pos[c], 9);
          expect(got[i].vel[c], `${name} 粒子 ${i} vel[${c}]`).toBeCloseTo(base[i].vel[c], 9);
        }
      }
    }
  });
});
describe('print 输出', () => {
  it('setup 与 process 里的 print 都送到 opts.onPrint', () => {
    const lines = [];
    const runner = createPreviewRunner(
      'func setup() {\n  print("setup", 1)\n}\nfunc process() {\n  print("tick")\n}',
      { onPrint: (l) => lines.push(l) },
    );
    runner.advanceTo(100);
    expect(lines[0]).toBe('setup 1');
    expect(lines).toContain('tick');
  });

  it('跑两遍同一段（重建运行器）会再打一遍——由控制台做相邻合并', () => {
    const lines = [];
    const src = 'func setup() {\n  print("hi")\n}';
    createPreviewRunner(src, { onPrint: (l) => lines.push(l) }).advanceTo(0);
    createPreviewRunner(src, { onPrint: (l) => lines.push(l) }).advanceTo(0);
    expect(lines).toEqual(['hi', 'hi']);
  });

  it('没人接 onPrint 时静默（不往浏览器控制台打）', () => {
    const runner = createPreviewRunner('func setup() {\n  print("x")\n}', {});
    expect(() => runner.advanceTo(0)).not.toThrow();
  });
});
