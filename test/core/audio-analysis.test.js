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

// —— 谱通量 vs 时域整流差：这两者的分界必须能被测试抓住 ——
// 恒定幅度不变频时，整流差分几乎不动（幅度没变），谱通量也接近 0；
// 恒定幅度**变频**时，波形的整流差仍然是「幅度没变」那一档，而谱通量会明显抬起来
// —— 这是「onset 必须是真谱通量、不能拿时域帧硬套公式」唯一可靠的判据。

// 分段纯音：每段频率不同、幅度恒定，段长为整数 hop。返回 { samples, segHop }（segHop[i] = 第 i hop 所在段号）
function toneSegments(freqs, hopsPerSeg, amp = 0.5) {
  const hops = freqs.length * hopsPerSeg;
  const s = new Float32Array(hops * AUDIO_FFT);
  for (let i = 0; i < s.length; i++) {
    const seg = Math.min(freqs.length - 1, Math.floor(i / (hopsPerSeg * AUDIO_FFT)));
    s[i] = amp * Math.sin((TAU * freqs[seg] * i) / AUDIO_SR);
  }
  return { samples: s, hops, segHop: (h) => Math.min(freqs.length - 1, Math.floor(h / hopsPerSeg)) };
}

// 时域整流差（改动前的行为）：拿时域帧喂进「只累计正增长」的公式。测试里自己算，用来做对照。

describe('谱通量与时域整流差的分界（恒定幅度变频）', () => {
  // 4 段 × 16 hop：440 → 1760 → 440 → 3520 Hz，幅度全程 0.5
  const FREQS = [440, 1760, 440, 3520];
  const HOPS_PER_SEG = 16;
  const { samples, segHop } = toneSegments(FREQS, HOPS_PER_SEG);

  // 时域整流差：与 src 改动前的公式一致（|x| 的逐点正增长之和，只看前 FFT/2-1 个采样）
  function rectifiedDiffAt(s) {
    const hopCount = Math.floor(s.length / AUDIO_FFT);
    const out = new Array(hopCount).fill(0);
    let prev = null;
    const frame = new Float32Array(AUDIO_FFT);
    for (let i = 0; i < hopCount; i++) {
      frame.set(s.subarray(i * AUDIO_FFT, (i + 1) * AUDIO_FFT));
      if (prev) {
        let sf = 0;
        for (let k = 0; k < AUDIO_FFT / 2 - 1; k++) {
          const d = Math.abs(frame[k]) - Math.abs(prev[k]);
          sf += (d + Math.abs(d)) / 2;
        }
        out[i] = sf;
      }
      prev = frame.slice();
    }
    return out;
  }

  it('段内（频率恒定）谱通量 ≈ 0，整流差却停在一个大得多的直流上', async () => {
    const cols = await analyzeSamples(samples);
    const rect = rectifiedDiffAt(samples);
    // 只看每段的中间 8 个 hop：避开变频那几帧的泄漏
    const steady = [];
    for (let h = 0; h < cols.onset.length; h++) {
      const ph = h % HOPS_PER_SEG;
      if (ph >= 4 && ph <= HOPS_PER_SEG - 2) steady.push(h);
    }
    expect(steady.length).toBeGreaterThan(10);
    const fluxMean = steady.reduce((a, h) => a + cols.onset[h], 0) / steady.length;
    const rectMean = steady.reduce((a, h) => a + rect[h], 0) / steady.length;
    // 谱通量：纯音稳态几乎没有新能量进来（只剩窗相位漂移的零头）
    expect(fluxMean, '纯音稳态的谱通量应当≈0').toBeLessThan(0.005);
    // 整流差：幅度没变，但它照样把波形整流后的电平全加起来 —— 一个与被测内容无关的大常数
    expect(rectMean, '整流差在稳态下是个大直流，这正是它「名不符实」的病根').toBeGreaterThan(5);
    expect(rectMean / Math.max(fluxMean, 1e-9)).toBeGreaterThan(1000);
    expectAllFinite(cols);
  });

  it('恒定幅度变频：谱通量必须显著上升，整流差几乎不变', async () => {
    const cols = await analyzeSamples(samples);
    const rect = rectifiedDiffAt(samples);
    // 段边界 hop（频率切换落在这一段里）
    const boundary = [];
    for (let h = 1; h < cols.onset.length; h++) if (segHop(h) !== segHop(h - 1)) boundary.push(h);
    expect(boundary.length).toBe(FREQS.length - 1);
    // 变频后的稳态 hop（边界之后 6 个 hop 之外的段内 hop）
    const after = [];
    for (let h = 0; h < cols.onset.length; h++) {
      const ph = h % HOPS_PER_SEG;
      const nearBoundary = boundary.some((b) => h >= b && h <= b + 6);
      if (!nearBoundary && ph >= 8 && ph <= HOPS_PER_SEG - 2) after.push(h);
    }
    const fluxSteady = after.reduce((a, h) => a + cols.onset[h], 0) / after.length;
    const fluxAtBoundary = Math.max(...boundary.map((h) => cols.onset[h]));
    const rectSteady = after.reduce((a, h) => a + rect[h], 0) / after.length;
    const rectAtBoundary = Math.max(...boundary.map((h) => rect[h]));

    // 谱通量：变频那几帧比稳态高出一个数量级以上
    expect(fluxAtBoundary, '变频处必须有明显的谱通量尖峰').toBeGreaterThan(0.05);
    expect(fluxAtBoundary / Math.max(fluxSteady, 1e-9)).toBeGreaterThan(20);

    // 整流差：幅度没变，所以边界处的峰值并不比稳态高多少（这正是「时域整流差」的盲区）
    expect(rectAtBoundary / Math.max(rectSteady, 1e-9)).toBeLessThan(1.5);
    expect(rectSteady, '整流差的稳态电平（与被测内容无关的大常数）').toBeGreaterThan(5);
  });

  it('谱通量尖峰落在正确的 hop 上（变频帧，不是前一帧也不是后一帧）', async () => {
    const cols = await analyzeSamples(samples);
    // 边界 hop = 第一段新频率样本进入的那一 hop
    const firstBoundary = HOPS_PER_SEG;
    expect(cols.onset.slice(1, firstBoundary - 1).every((v) => v < 0.01)).toBe(true);
    expect(cols.onset[firstBoundary]).toBeGreaterThan(0.05);
    expect(cols.onset[firstBoundary]).toBeGreaterThan(cols.onset[firstBoundary - 1] * 5);
  });

  it('列长度 = hopCount，且与 bands/centroid 同 hop 对齐', async () => {
    const cols = await analyzeSamples(samples);
    const hopCount = Math.floor(samples.length / AUDIO_FFT);
    expect(cols.onset).toHaveLength(hopCount);
    expect(cols.centroid).toHaveLength(hopCount);
    expect(cols.bands).toHaveLength(hopCount * AUDIO_BANDS);
    // 对齐判据：频带剖面「变化最大」的那一 hop 必须就是 onset 冒出尖峰的那一 hop
    // —— onset 与 bands 共用同一个 spec，错一格（用前一帧或后一帧的谱）这里就会红。
    const prof = (h) => {
      const o = [];
      let sum = 0;
      for (let k = 0; k < AUDIO_BANDS; k++) { o.push(cols.bands[h * AUDIO_BANDS + k]); sum += cols.bands[h * AUDIO_BANDS + k]; }
      return o.map((v) => v / Math.max(sum, 1e-12));   // 归一化：只看分布怎么变，不看总能量
    };
    const profDelta = (h) => {
      const a = prof(h - 1), b = prof(h);
      let d = 0;
      for (let k = 0; k < AUDIO_BANDS; k++) d += Math.abs(b[k] - a[k]);
      return d;
    };
    let bestH = 0, bestD = 0;
    for (let h = 1; h < hopCount; h++) if (profDelta(h) > bestD) { bestD = profDelta(h); bestH = h; }
    expect(bestD, '频带剖面在变频处必须有明显变化').toBeGreaterThan(1);
    // 剖面变化最大的那一 hop 必须正好是某次变频的边界 hop（三次变频里 440→3520 那次最大）
    expect(bestH % HOPS_PER_SEG, '边界必须落在段首那一 hop').toBe(0);
    expect(bestH).toBeGreaterThan(0);
    // 该 hop 的 onset 也必须是全曲峰值：两边都取自同一份 spec，错一格这里就对不上
    expect(cols.onset[bestH]).toBeGreaterThan(Math.max(...cols.onset) * 0.95);
    // 质心同 hop 跟着涨（440 → 3520Hz）：另一个「同一份 spec」的旁证
    expect(cols.centroid[bestH]).toBeGreaterThan(cols.centroid[bestH - 1] * 2);
    // bestH 前后各一格都要掉回去：错一格（拿前一帧或后一帧的谱）这里会留下同样大的值
    expect(cols.onset[bestH - 1]).toBeLessThan(0.01);
    expect(cols.onset[bestH + 1]).toBeLessThan(0.01);
    expect(profDelta(bestH + 1)).toBeLessThan(bestD / 100);
  });
});

describe('onset 分量纲（供文档与脚本标定参考）', () => {
  it('稳态纯音的 onset 接近 0（只有窗相位漂移的零头）', async () => {
    const cols = await analyzeSamples(sine(0.5, 440, 24));
    const steady = cols.onset.slice(1);
    const mean = steady.reduce((a, b) => a + b, 0) / steady.length;
    expect(mean).toBeLessThan(0.005);
  });

  it('起音处有尖峰且落在起音那一 hop', async () => {
    // 4 hop 静音 + 12 hop 正弦：起音落在 hop 4
    const s = new Float32Array(16 * AUDIO_FFT);
    for (let i = 4 * AUDIO_FFT; i < s.length; i++) s[i] = 0.5 * Math.sin((TAU * 440 * i) / AUDIO_SR);
    const cols = await analyzeSamples(s);
    expect(cols.onset[4]).toBeGreaterThan(0.05);
    for (let h = 5; h < cols.onset.length; h++) expect(cols.onset[h]).toBeLessThan(cols.onset[4] / 5);
    expect(Math.max(...cols.onset)).toBe(cols.onset[4]);
  });

  it('静音全 0', async () => {
    const cols = await analyzeSamples(silence(8, 100));
    for (const v of cols.onset) expect(v).toBe(0);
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