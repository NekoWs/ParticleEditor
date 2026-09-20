/* analyzeSamples：Node 可跑的逐 hop 特征提取（自实现 FFT/Hann 窗，特征公式走 Meyda）。
   不测 decodeToMono44100（要浏览器 OfflineAudioContext，Node 没有；烘焙示例工程靠 node-web-audio-api 顶）。
   BPM/首拍探测是纯 Float32Array 的，测试在 audio-beat-detect.test.js。
   谱通量（onset）由 src 自实现——meyda 5.6.3 的 spectralFlux 所有构建都是坏的，见 audio-analysis.js。 */
import { describe, it, expect } from 'vitest';
import { analyzeSamples } from '../../src/objects/audio-analysis.js';
import { AUDIO_SR, AUDIO_FFT, AUDIO_BANDS } from '../../src/objects/audio-assets.js';

const TAU = Math.PI * 2;

// 合成 440Hz 正弦：整数 hop + 尾巴
function sine(amp, freq, hops, tail = 0) {
  const s = new Float32Array(hops * AUDIO_FFT + tail);
  for (let i = 0; i < s.length; i++) s[i] = amp * Math.sin((TAU * freq * i) / AUDIO_SR);
  return s;
}

// 全零采样
function silence(hops, tail = 0) {
  return new Float32Array(hops * AUDIO_FFT + tail);
}

// 恒定电平
function dc(level, hops, tail = 0) {
  const s = new Float32Array(hops * AUDIO_FFT + tail);
  s.fill(level);
  return s;
}

// 所有列 + bands 全部有限
function expectAllFinite(cols) {
  for (const k of ['rms', 'peak', 'centroid', 'rolloff', 'onset']) {
    for (const v of cols[k]) expect(Number.isFinite(v)).toBe(true);
  }
  for (const v of cols.bands) expect(Number.isFinite(v)).toBe(true);
}

describe('列形状', () => {
  it('列长度 = floor(len/FFT)，bands 长度 = hopCount × AUDIO_BANDS', async () => {
    const cols = await analyzeSamples(sine(0.5, 440, 4, 200));   // 2248 样本 → 4 hop
    expect(cols.rms).toHaveLength(4);
    expect(cols.peak).toHaveLength(4);
    expect(cols.centroid).toHaveLength(4);
    expect(cols.rolloff).toHaveLength(4);
    expect(cols.onset).toHaveLength(4);
    expect(cols.bands).toHaveLength(4 * AUDIO_BANDS);
  });

  it('单个完整 hop 带尾巴仍是 1 hop', async () => {
    const cols = await analyzeSamples(sine(0.5, 440, 1, 200));   // 712 样本 → 1 hop
    expect(cols.rms).toHaveLength(1);
    expect(cols.bands).toHaveLength(1 * AUDIO_BANDS);
  });

  it('不足一 hop 返回空列', async () => {
    for (const len of [0, AUDIO_FFT - 1]) {
      const cols = await analyzeSamples(new Float32Array(len));
      expect(cols.rms).toHaveLength(0);
      expect(cols.peak).toHaveLength(0);
      expect(cols.centroid).toHaveLength(0);
      expect(cols.rolloff).toHaveLength(0);
      expect(cols.onset).toHaveLength(0);
      expect(cols.bands).toHaveLength(0);
    }
  });
});

describe('onset 谱通量（src 自实现）', () => {
  it('静音段 onset 恒 0，突发起点处 onset 明显抬升', async () => {
    // 前 2 hop 静音、后 2 hop 突发正弦：onset[2] 应检测到能量上升
    const s = new Float32Array(4 * AUDIO_FFT);
    for (let i = 2 * AUDIO_FFT; i < s.length; i++) s[i] = 0.5 * Math.sin((TAU * 440 * i) / AUDIO_SR);
    const cols = await analyzeSamples(s);
    expect(cols.onset[0]).toBe(0);
    expect(cols.onset[1]).toBe(0);
    expect(cols.onset[2]).toBeGreaterThan(0);
    expectAllFinite(cols);
  });
});

describe('正弦信号（440Hz、幅值 0.5）', () => {
  it('rms ≈ 幅值/√2（rms/peak 在原始帧上算，Hann 窗只进幅度谱）', async () => {
    const cols = await analyzeSamples(sine(0.5, 440, 4, 200));
    // 每 hop 不是整数周期，逐 hop 偏差 ±0.004 以内，容差 0.02 足够
    for (const v of cols.rms) expect(Math.abs(v - 0.5 / Math.SQRT2)).toBeLessThan(0.02);
  });

  it('首个 hop 峰值小于幅值（采样点没正好落在峰值相位），容差宽松', async () => {
    const cols = await analyzeSamples(sine(0.5, 440, 4, 200));
    expect(cols.peak[0]).toBeLessThan(0.5);
    expect(cols.peak[0]).toBeGreaterThan(0.49);
  });

  it('onset 首 hop 恒为 0，全部特征值有限', async () => {
    const cols = await analyzeSamples(sine(0.5, 440, 4, 200));
    expect(cols.onset[0]).toBe(0);
    expectAllFinite(cols);
  });
});

describe('静音', () => {
  it('rms/peak/onset/centroid 全 0，bands 全 0（质心对全零谱算 0/0，src 已防护为 0）', async () => {
    const cols = await analyzeSamples(silence(3, 100));
    for (const v of cols.rms) expect(v).toBe(0);
    for (const v of cols.peak) expect(v).toBe(0);
    for (const v of cols.onset) expect(v).toBe(0);
    for (const v of cols.centroid) expect(v).toBe(0);
    for (const v of cols.rolloff) expect(v).toBe(0);
    for (const v of cols.bands) expect(v).toBe(0);
  });
});

describe('直流信号（电平 0.3）', () => {
  it('rms = 电平，peak = 电平（恒定值，窗不影响原始帧）', async () => {
    const cols = await analyzeSamples(dc(0.3, 2, 100));
    expect(cols.rms[0]).toBeCloseTo(0.3, 6);
    expect(cols.rms[1]).toBeCloseTo(0.3, 6);
    expect(cols.peak[0]).toBeCloseTo(0.3, 6);
    expect(cols.peak[1]).toBeCloseTo(0.3, 6);
  });

  it('全部特征值有限', async () => {
    expectAllFinite(await analyzeSamples(dc(0.3, 2, 100)));
  });
});