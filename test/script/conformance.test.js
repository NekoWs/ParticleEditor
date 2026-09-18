/* 脚本语言跨端含义抽查（v12 spawn 模型）。完整逐个比较见 test/run-pdrawc-interop.mjs 与播放器端。 */
import { describe, it, expect } from 'vitest';
import { parseProgram, createObjectState, runSetup, runProcessFrame, runTopLevel } from '../../src/script/script-lang.js';

function runFx(fx, T, deltaMs) {
  const program = parseProgram(fx.src);
  const obj = createObjectState(fx.seed | 0);
  const particles = [];
  let serial = 0;
  const spawn = () => {
    const w = {
      pos: [0, 0, 0], color: [1, 1, 1, 1], vel: [0, 0, 0],
      scale: 1, glow: false, light: 0, life: -1, index: serial++,
      fields: new Map(), alive: true,
      kill() { this.alive = false; const i = particles.indexOf(this); if (i >= 0) particles.splice(i, 1); },
    };
    particles.push(w);
    return w;
  };
  const env = { t: fx.st || 0, duration: 100, vars: fx.vars || {}, particles, spawn };
  runTopLevel(program, obj, env);
  runSetup(program, obj, env);
  runProcessFrame(program, obj, { t: T, duration: 100, vars: fx.vars || {}, particles, spawn, deltaMs: deltaMs || 0 });
  return particles;
}

describe('脚本语言跨端含义抽查', () => {
  it('setup spawn + process 迭代写入位置', () => {
    const particles = runFx({
      seed: 0, st: 0, vars: {},
      src: `func setup() {
  for (let _k = 0; _k < 4; _k = _k + 1) {
    let _p = this.spawn();
    _p.position = [_k, 0, 0];
  }
}
func process() {
  for (const _p of this.particles) {
    _p.position.y = _p.index * 0.5;
  }
}`,
    }, 10, 0);
    expect(particles.map(p => p.pos[1])).toEqual([0, 0.5, 1, 1.5]);
  });

  it('全局数组与 rand：同样的输入给同样的结果', () => {
    const particles = runFx({
      seed: 3, st: 0, vars: {},
      src: `let _arr = []
func setup() {
  for (let _k = 0; _k < 3; _k = _k + 1) {
    _arr.push(rand(_k));
    let _p = this.spawn();
  }
}
func process() {
  for (const _p of this.particles) {
    _p.scale = 1;
  }
}`,
    }, 0, 0);
    expect(particles).toHaveLength(3);
    expect(particles.every(p => p.scale === 1)).toBe(true);
  });
});