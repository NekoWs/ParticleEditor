import { describe, expect, it } from 'vitest';
import { createPreviewRunner } from '../../src/script/preview-runtime.js';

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
