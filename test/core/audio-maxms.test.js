/* 动画总长（maxMs）里的音频项：内容长度按基础倍速折算到时间轴。
   animation.js 那个 barrel 会连带 WebGL 场景，所以直接测求值层并把 interaction 桩掉。 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/viewport/interaction.js', () => ({
  rotateVector: (v) => v,
  selectedGroupName: () => null,
}));

import { state } from '../../src/state/constants.js';
import { maxMs, invalidateMaxMsCache } from '../../src/objects/animation-eval.js';

beforeEach(() => {
  state.tracks = [];
  state.particles = [];
  state.functions = [];
  state.texts = [];
  state.effects = [];
  state.audios = [];
  invalidateMaxMsCache();
});

const audio = (extra) => ({ id: 'aud1', name: 'bgm', st: 0, durMs: 4000, vol: 1, speed: 1, pan: 0, fadeIn: 0, fadeOut: 0, ...extra });

describe('音频对象计入动画总长', () => {
  it('起点 + 内容长度', () => {
    state.audios = [audio({ st: 500 })];
    invalidateMaxMsCache();
    expect(maxMs()).toBe(4500);
  });

  it('倍速 2 → 时间轴上的长度减半（听完只需一半时间）', () => {
    state.audios = [audio({ speed: 2 })];
    invalidateMaxMsCache();
    expect(maxMs()).toBe(2000);
  });

  it('倍速 0.5 → 长度翻倍；缺失倍速按缺省 1；越界夹到属性边界', () => {
    state.audios = [audio({ speed: 0.5 })];
    invalidateMaxMsCache();
    expect(maxMs()).toBe(8000);

    state.audios = [audio({ speed: undefined })];
    invalidateMaxMsCache();
    expect(maxMs()).toBe(4000);

    state.audios = [audio({ speed: 99 })];   // 夹到上限 4 → 听完只要 1s
    invalidateMaxMsCache();
    expect(maxMs()).toBe(1000);
  });

  it('倍速关键帧不改变总长（取基础倍速，近似）', () => {
    state.audios = [audio()];
    state.tracks = [{ pr: 'speed', m: 'set', ids: ['a:aud1'], kf: [[0, 4], [1000, 1]] }];
    invalidateMaxMsCache();
    expect(maxMs()).toBe(4000);
  });
});
