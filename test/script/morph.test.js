import { describe, expect, it } from 'vitest';
import { createPreviewRunner } from '../../src/script/preview-runtime.js';
import { createScriptMorph } from '../../src/script/morph.js';
import { vec3 } from '../../src/script/vec.js';

describe('morph', () => {
  const source = `
func setup() {
  this.spawn()
  morph([vec3(8, 0, 0)], {ticks: 4})
}`;

  it('从 setup 按动画时钟推进，重复采样和倒退求值一致', () => {
    const runner = createPreviewRunner(source);
    const x = (t) => runner.advanceTo(t).particles[0].pos[0];
    expect([x(0), x(25), x(75), x(75), x(200), x(25)]).toEqual([0, 1, 3, 3, 8, 1]);
  });

  // 校验值来自播放端 MorphAllocator.allocateIndexed 对同一组输入返回的完整槽位表。
  it.each([
    [256, 256, 1892242681], [257, 256, 1206779234],
    [1027, 1024, -402411836], [1024, 1027, 1720091302],
  ])('最近邻分配与播放端一致（%i 粒子，%i 槽）', (hostCount, slotCount, expectedHash) => {
    const slot = i => [i % 29, (i * 29) % 37, Math.floor(i / 29)];
    const hosts = Array.from({ length: hostCount }, (_, i) => {
      const [x, y, z] = slot(i * 7919 % slotCount);
      return { index: i, pos: [x + 2, y - 3, z + 1.25], vel: [0, 0, 0] };
    });
    const slots = Array.from({ length: slotCount }, (_, i) => vec3(...slot(i)));
    const morph = createScriptMorph(0, hosts, slots, { t: 'obj', fields: new Map([['ticks', 1]]) });
    morph.apply(100, hosts);
    const chosen = hosts.map(({ pos: [x, , z] }) => Number.isInteger(z) ? z * 29 + x : -1);
    expect(chosen.filter(i => i >= 0)).toHaveLength(Math.min(hostCount, slotCount));
    const hash = chosen.reduce((acc, index) => (Math.imul(acc, 31) + index) | 0, 1);
    expect(hash).toBe(expectedHash);
  });

  it('往返结束后沿回程方向继续飞，未分到槽位的粒子保持原位', () => {
    const runner = createPreviewRunner(`func setup() {
      this.spawn()
      this.spawn({ position: [30, 0, 0] })
      morph([vec3(4, 0, 0)], {ticks: 2, loop: 1, keep_velocity: true, allocation: "index"})
    }`);
    expect(runner.advanceTo(100).particles.map(p => p.pos[0])).toEqual([4, 30]);
    expect(runner.advanceTo(200).particles.map(p => p.pos[0])).toEqual([0, 30]);
    expect(runner.advanceTo(250).particles.map(p => p.pos[0])).toEqual([-2, 30]);
  });

  it('限速粒子抵达容差后就停住，无需等待同组其它粒子', () => {
    const runner = createPreviewRunner(`func setup() {
      this.spawn()
      this.spawn()
      morph([vec3(4, 0, 0), vec3(20, 0, 0)], {ticks: 4, max_speed: 1, eps: 1, easing: "in_quad", allocation: "index"})
    }`);
    expect(runner.advanceTo(200).particles[0].pos[0]).toBe(3);
    expect(runner.advanceTo(300).particles[0].pos[0]).toBe(3);
  });

  it.each([
    ['morph()', /morph/],
    ['morph([])', /at least one slot/],
    ['morph([1])', /must be vec2/],
    ['morph([vec2(0, 0)], {ticks: "2"})', /requires a finite number/],
    ['morph([vec2(0, 0)], {stager: 2})', /unknown morph option 'stager'/],
  ])('错误参数会定位到调用位置 %s', (call, error) => {
    expect(() => createPreviewRunner(`func setup() { this.spawn(); ${call}; }`)).toThrow(error);
  });
});
