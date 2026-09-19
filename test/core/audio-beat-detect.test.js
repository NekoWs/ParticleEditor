/* detectBeats 回归：包返回形状（guess→{bpm,offset,tempo} / analyze→裸 tempo）与失败回退。
 * 实测 bug：旧实现把 analyze 的裸数字当对象读 .tempo/.offset → 浏览器里 BPM 恒为 0。 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const mock = vi.hoisted(() => ({ guessResult: null, analyzeResult: null, throwGuess: false }));
vi.mock('web-audio-beat-detector', () => {
  const mod = {
    guess: () => (mock.throwGuess ? Promise.reject(new Error('boom')) : Promise.resolve(mock.guessResult)),
    analyze: () => Promise.resolve(mock.analyzeResult),
  };
  // 真实包带 default 导出（module.default || module 取用它）；mock 缺 default 会让 vitest 代理抛错
  return { ...mod, default: mod };
});

import { detectBeats } from '../../src/objects/audio-analysis.js';
import { AUDIO_SR } from '../../src/objects/audio-assets.js';

class FakeOfflineAudioContext {
  createBuffer(_ch, len, sr) {
    return { copyToChannel() {} };
  }
}

beforeEach(() => {
  mock.guessResult = null;
  mock.analyzeResult = null;
  mock.throwGuess = false;
  globalThis.OfflineAudioContext = FakeOfflineAudioContext;
});

describe('BPM 检测（detectBeats）', () => {
  it('guess() 返回 { bpm, offset, tempo }：BPM 与首拍毫秒都取到', async () => {
    mock.guessResult = { bpm: 128, offset: 0.4637, tempo: 128.2 };
    const r = await detectBeats(new Float32Array(1024));
    expect(r).toEqual({ bpm: 128, offsetMs: 464 });
  });

  it('guess 结果缺 bpm 但带 tempo 时用 tempo 取整', async () => {
    mock.guessResult = { tempo: 95.4, offset: 0.25 };
    const r = await detectBeats(new Float32Array(1024));
    expect(r).toEqual({ bpm: 95, offsetMs: 250 });
  });

  it('检测抛错 / 非法值：回退 0，不把导入流程炸掉', async () => {
    mock.throwGuess = true;
    expect(await detectBeats(new Float32Array(1024))).toEqual({ bpm: 0, offsetMs: 0 });
    mock.throwGuess = false;
    mock.guessResult = { bpm: 0, offset: NaN };
    expect(await detectBeats(new Float32Array(1024))).toEqual({ bpm: 0, offsetMs: 0 });
  });

  it('构造 AudioBuffer 时用整曲样本数与采样率', async () => {
    let gotLen = 0, gotSr = 0;
    class SpyOfflineAudioContext {
      createBuffer(_ch, len, sr) {
        gotLen = len; gotSr = sr;
        return { copyToChannel() {} };
      }
    }
    globalThis.OfflineAudioContext = SpyOfflineAudioContext;
    mock.guessResult = { bpm: 120, offset: 0 };
    await detectBeats(new Float32Array(5000));
    expect(gotLen).toBe(5000);
    expect(gotSr).toBe(AUDIO_SR);
  });
});