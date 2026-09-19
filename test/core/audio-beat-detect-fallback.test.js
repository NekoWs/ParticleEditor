/* detectBeats 的 analyze-only 回退：旧包形态只有 analyze（返回裸 tempo 数字）。
 * 单独成文件——vi.mock 的模块形态在首次 import 时定死，同一文件里没法再换一版 mock。 */
import { describe, it, expect, vi } from 'vitest';

const mock = vi.hoisted(() => ({ analyzeResult: null }));
vi.mock('web-audio-beat-detector', () => {
  const mod = { analyze: () => Promise.resolve(mock.analyzeResult) };
  return { ...mod, default: mod };
});

import { detectBeats } from '../../src/objects/audio-analysis.js';

describe('BPM 检测回退（只有 analyze）', () => {
  it('analyze 返回裸 tempo 数字：BPM 取整、offset 记 0', async () => {
    globalThis.OfflineAudioContext = class { createBuffer() { return { copyToChannel() {} }; } };
    mock.analyzeResult = 132.7;
    expect(await detectBeats(new Float32Array(1024))).toEqual({ bpm: 133, offsetMs: 0 });
  });
});