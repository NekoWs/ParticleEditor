/* 音频对象的播放属性：定义/钳制/缺省、倍速映射与淡入淡出包络（纯计算，两端公式的权威来源） */
import { describe, it, expect } from 'vitest';

import {
  AUDIO_PROPS, AUDIO_PROP_KEYS, isAudioProp, audioPropDef, clampAudioProp, audioPropBase,
  normalizeAudioProps, audioOwnerId, audioIdOf, audioSpeedOf,
  audioLocalRawMs, audioContentMs, audioInContent, audioFadeEnv,
} from '../../src/objects/audio-props.js';

describe('属性定义与钳制', () => {
  it('键表就是 UI 与轨道要用的那一组', () => {
    expect(AUDIO_PROP_KEYS).toEqual(['vol', 'speed', 'pan', 'fadeIn', 'fadeOut']);
    expect(isAudioProp('vol')).toBe(true);
    expect(isAudioProp('loud')).toBe(false);
    expect(audioPropDef('nope')).toBeNull();
    expect(AUDIO_PROPS.every(d => d.min <= d.def && d.def <= d.max)).toBe(true);
  });

  it('clampAudioProp：非数值回缺省、越界夹边界、表外回 0', () => {
    expect(clampAudioProp('vol', 1.5)).toBe(1.5);
    expect(clampAudioProp('vol', 9)).toBe(2);
    expect(clampAudioProp('vol', -3)).toBe(0);
    expect(clampAudioProp('vol', NaN)).toBe(1);
    expect(clampAudioProp('vol', null)).toBe(1);
    expect(clampAudioProp('pan', -5)).toBe(-1);
    expect(clampAudioProp('speed', 0)).toBe(0.25);
    expect(clampAudioProp('speed', 100)).toBe(4);
    expect(clampAudioProp('fadeIn', -10)).toBe(0);
    expect(clampAudioProp('nope', 5)).toBe(0);
  });

  it('audioPropBase 读资产基础值，缺字段补默认', () => {
    expect(audioPropBase({ vol: 0.3, speed: 2 }, 'vol')).toBe(0.3);
    expect(audioPropBase({}, 'speed')).toBe(1);
    expect(audioPropBase({}, 'pan')).toBe(0);
    expect(audioPropBase(null, 'vol')).toBe(1);
    expect(audioPropBase({ vol: 99 }, 'vol')).toBe(2);
  });

  it('normalizeAudioProps 就地补齐非法/缺失字段', () => {
    const a = { vol: 'x', speed: 99 };
    expect(normalizeAudioProps(a)).toBe(a);
    expect(a.vol).toBe(1);
    expect(a.speed).toBe(4);
    expect(a.pan).toBe(0);
    expect(a.fadeIn).toBe(0);
    expect(a.fadeOut).toBe(0);
  });

  it('属主 id 前缀 a: 与反解', () => {
    expect(audioOwnerId('aud1')).toBe('a:aud1');
    expect(audioIdOf('a:aud1')).toBe('aud1');
    expect(audioIdOf('aud1')).toBe('aud1');
    expect(audioIdOf(null)).toBe('');
  });
});

describe('倍速映射与窗口', () => {
  it('内容位置 = (时间轴时间 − 起点) × 倍速', () => {
    expect(audioLocalRawMs(1350, 100, 2)).toBeCloseTo(2500, 10);
    expect(audioLocalRawMs(50, 100, 2)).toBeCloseTo(-100, 10);
    expect(audioContentMs(5000, 100, 4000, 2)).toBe(4000);   // 钳到内容长度
    expect(audioContentMs(0, 100, 4000, 2)).toBe(0);
    expect(audioContentMs(600, 100, 4000, 1)).toBe(500);
  });

  it('倍速兜底：0 / 负数 / 非数值一律按 1', () => {
    expect(audioSpeedOf(0)).toBe(1);
    expect(audioSpeedOf(-2)).toBe(1);
    expect(audioSpeedOf(NaN)).toBe(1);
    expect(audioSpeedOf('2')).toBe(2);
    expect(audioContentMs(600, 100, 4000, 0)).toBe(500);
  });

  it('窗口判定用未钳制的内容位置：倍速 2 时时间轴上的区间减半', () => {
    // 起点 0、内容 1000ms、倍速 2 → 时间轴 [0, 500) 内有声
    expect(audioInContent(0, 0, 1000, 2)).toBe(true);
    expect(audioInContent(499, 0, 1000, 2)).toBe(true);
    expect(audioInContent(500, 0, 1000, 2)).toBe(false);
    expect(audioInContent(-1, 0, 1000, 1)).toBe(false);
    expect(audioInContent(999, 0, 1000, 1)).toBe(true);
    expect(audioInContent(1000, 0, 1000, 1)).toBe(false);
  });
});

describe('淡入淡出包络', () => {
  it('两端各自线性，取较小值', () => {
    expect(audioFadeEnv(0, 1000, 100, 100)).toBe(0);
    expect(audioFadeEnv(50, 1000, 100, 100)).toBeCloseTo(0.5, 10);
    expect(audioFadeEnv(500, 1000, 100, 100)).toBe(1);
    expect(audioFadeEnv(950, 1000, 100, 100)).toBeCloseTo(0.5, 10);
    expect(audioFadeEnv(1000, 1000, 100, 100)).toBe(0);
  });

  it('时长为 0 或未设淡入淡出时恒为 1', () => {
    expect(audioFadeEnv(0, 1000, 0, 0)).toBe(1);
    expect(audioFadeEnv(500, 0, 100, 100)).toBe(1);   // 无长度信息时不做淡出
    expect(audioFadeEnv(500, 1000, 0, 100)).toBe(1);
  });

  it('包络不会越界（淡入长于整体时按比例夹住）', () => {
    expect(audioFadeEnv(-50, 1000, 100, 100)).toBe(0);
    expect(audioFadeEnv(2000, 1000, 100, 100)).toBe(0);
    expect(audioFadeEnv(100, 1000, 5000, 0)).toBeCloseTo(0.02, 10);
  });
});
