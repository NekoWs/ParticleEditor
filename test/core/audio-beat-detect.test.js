/* detectBeats：Node 可跑的拍速探测（纯 Float32Array，不碰浏览器 Web Audio）。
   老实现走 web-audio-beat-detector —— 那个包把活派给 Blob URL 建的 DOM Worker，Node 里没有 Worker，
   一调就 ReferenceError 被 catch 吞成 bpm 0（示例工程的 bpm/拍点就是这么烘成 0 的），所以这一路
   以前只有「mock 掉包、验返回形状」的假测试。现在自己算，这里用合成点击轨给真值真跑一遍。
   口径：测不出就报 bpm 0（界面显示「未知」），不填默认值糊过去。 */
import { describe, it, expect } from 'vitest';
import { detectBeats } from '../../src/objects/audio-analysis.js';
import { AUDIO_SR, AUDIO_FFT, audioBpmText, audioBeatCountText } from '../../src/objects/audio-assets.js';
import { t } from '../../src/i18n/i18n.js';

const TAU = Math.PI * 2;

// 合成点击轨：每拍一个 70Hz 衰减脉冲，可选整体起始偏移与叠噪声（噪声用固定种子，结果可复现）
function clicks(bpm, seconds, offsetMs = 0, noise = 0) {
  const n = Math.round(seconds * AUDIO_SR);
  const s = new Float32Array(n);
  const step = (60 / bpm) * AUDIO_SR;
  for (let k = 0; ; k++) {
    const at = Math.round((offsetMs / 1000) * AUDIO_SR + k * step);
    if (at >= n) break;
    for (let i = 0; i < 3000 && at + i < n; i++) s[at + i] += Math.exp(-i / 400) * Math.sin((TAU * 70 * i) / AUDIO_SR) * 0.9;
  }
  if (noise > 0) {
    let seed = 12345;
    for (let i = 0; i < n; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; s[i] += ((seed / 0x7fffffff) * 2 - 1) * noise; }
  }
  return s;
}

// 整曲常数：点击轨只有一个音色，测出来的内容长度就是采样数
const silence = (seconds) => new Float32Array(Math.round(seconds * AUDIO_SR));

// 首拍偏移只能比到「同一拍内的相位」：探测值 modulo 拍长 与真值比，容差取半个 hop
function offsetDiffMs(bpm, got, truth) {
  const step = 60000 / bpm;
  const a = ((got % step) + step) % step;
  const b = ((truth % step) + step) % step;
  const d = Math.abs(a - b);
  return Math.min(d, step - d);
}

describe('合成点击轨：多组真值', () => {
  const cases = [
    [120, 16, 0, 0],
    [120, 16, 137, 0.05],
    [140, 16, 0, 0.05],
    [140, 12, 500, 0],
    [96, 16, 33, 0.02],
    [123.7, 16, 250, 0.03],
    [75, 16, 0, 0.02],
    [174, 16, 12, 0.02],
    [200, 12, 0, 0.02],
    [60, 12, 0, 0.02],
  ];
  for (const [bpm, sec, off, noise] of cases) {
    it(`${bpm}BPM（${sec}s / 偏移 ${off}ms / 噪声 ${noise}）误差 ≤ 1BPM，首拍相位对得上`, async () => {
      const r = await detectBeats(clicks(bpm, sec, off, noise));
      expect(r.bpm).toBeGreaterThan(0);
      expect(Math.abs(r.bpm - bpm)).toBeLessThanOrEqual(1);
      // 首个拍点的相位：容差 20ms（一个 hop 11.6ms，够松也够说明问题）
      expect(offsetDiffMs(bpm, r.offsetMs, off)).toBeLessThanOrEqual(20);
    });
  }

  it('电平小 20 倍结果不变（瞬态与整体电平等比缩放，判据不受音量影响）', async () => {
    const loud = clicks(128, 16, 0, 0.05);
    const quiet = loud.slice();
    for (let i = 0; i < quiet.length; i++) quiet[i] *= 0.05;
    const a = await detectBeats(loud);
    const b = await detectBeats(quiet);
    expect(b.bpm).toBe(a.bpm);
    expect(Math.abs(b.offsetMs - a.offsetMs)).toBeLessThanOrEqual(12);
  });
});

describe('边界：测不出就报「未知」(bpm 0)', () => {
  it('静音：没有任何起跳', async () => {
    expect(await detectBeats(silence(10))).toEqual({ bpm: 0, offsetMs: 0 });
  });

  it('单个点击：只有一下，定不出拍', async () => {
    expect(await detectBeats(clicks(120, 0.1))).toEqual({ bpm: 0, offsetMs: 0 });
  });

  it('极短素材（0.3s / 1.0s / 2.0s）：拍点太少，不硬给一个数', async () => {
    for (const sec of [0.3, 1.0, 2.0]) {
      expect(await detectBeats(clicks(120, sec))).toEqual({ bpm: 0, offsetMs: 0 });
    }
  });

  it('空数组与不足一帧的输入：不抛错，报未知', async () => {
    expect(await detectBeats(new Float32Array(0))).toEqual({ bpm: 0, offsetMs: 0 });
    expect(await detectBeats(new Float32Array(AUDIO_FFT - 1))).toEqual({ bpm: 0, offsetMs: 0 });
  });

  it('白噪声：起跳淹没在自身电平里，报未知（不给假速度）', async () => {
    expect(await detectBeats(clicks(0, 10, 0, 0.5))).toEqual({ bpm: 0, offsetMs: 0 });
  });

  it('纯正弦：稳态音没有起跳，报未知', async () => {
    const s = new Float32Array(AUDIO_SR * 10);
    for (let i = 0; i < s.length; i++) s[i] = 0.5 * Math.sin((TAU * 440 * i) / AUDIO_SR);
    expect(await detectBeats(s)).toEqual({ bpm: 0, offsetMs: 0 });
  });
});

describe('调用形态', () => {
  it('长度不是 hop 整数倍：尾巴不足一帧也不影响结果', async () => {
    const base = clicks(120, 16);
    const s = new Float32Array(base.length + 377);
    s.set(base);
    const r = await detectBeats(s);
    expect(Math.abs(r.bpm - 120)).toBeLessThanOrEqual(1);
  });

  it('点击叠在响亮的持续音上（底鼓 + 持续 pad）：照样测得出', async () => {
    const base = clicks(120, 16);
    const mix = new Float32Array(base.length);
    for (let i = 0; i < mix.length; i++) mix[i] = (base[i] + 0.6 * Math.sin((TAU * 220 * i) / AUDIO_SR)) / 2;
    const r = await detectBeats(mix);
    expect(Math.abs(r.bpm - 120)).toBeLessThanOrEqual(1);
  });

  it('立体声降混成单声道后调用（monoAt44100 的产物）：照样测得出', async () => {
    const left = clicks(128, 16, 40, 0.03);
    const mono = new Float32Array(left.length);
    for (let i = 0; i < left.length; i++) mono[i] = (left[i] + 0.3 * Math.sin((TAU * 220 * i) / AUDIO_SR)) / 2;
    const r = await detectBeats(mono);
    expect(Math.abs(r.bpm - 128)).toBeLessThanOrEqual(1);
    expect(offsetDiffMs(128, r.offsetMs, 40)).toBeLessThanOrEqual(20);
  });
});

describe('界面文案：未知不显示成 0', () => {
  it('BPM 测不出（0/缺失/非数值）→「未知」', () => {
    const u = t('audioObj.unknown');
    expect(audioBpmText({ bpm: 0 })).toBe(u);
    expect(audioBpmText({})).toBe(u);
    expect(audioBpmText({ bpm: NaN })).toBe(u);
  });

  it('BPM 有值 → 数字（最多两位小数）', () => {
    expect(audioBpmText({ bpm: 137.769 })).toBe('137.77');
    expect(audioBpmText({ bpm: 120 })).toBe('120');
  });

  it('拍点数：速度未知时也是「未知」，有速度才报条数', () => {
    expect(audioBeatCountText({ bpm: 0, beats: [] })).toBe(t('audioObj.unknown'));
    expect(audioBeatCountText({ bpm: 128, beats: [0, 469, 938] })).toBe('3');
  });
});
