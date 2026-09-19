/* 采样级音频 API：运行期 PCM 缓存（sampleAt/peakAt 的底座）+ 脚本句柄两个分发路径（VM/AST）。 */
import { describe, it, expect, beforeEach } from 'vitest';

import {
  setAssetPcm, getAssetPcm, clearAssetPcm, clearAllAssetPcm, assetPcmCount,
  pcmSampleAt, pcmPeakAt,
} from '../../src/objects/audio-pcm.js';
import { parseProgram, createObjectState, runTopLevel, runProcessFrame, audioValue } from '../../src/script/script-lang.js';

// 1 kHz：1 个采样 = 1ms，方便手算
const PCM = { data: Float32Array.from([0, 0.5, -0.5, 1, -1]), rate: 1000 };

describe('PCM 缓存', () => {
  beforeEach(() => clearAllAssetPcm());

  it('注册/读取/清除，并算出时长', () => {
    const e = setAssetPcm('aud1', PCM.data, PCM.rate);
    expect(e.durationMs).toBe(5);
    expect(getAssetPcm('aud1')).toBe(e);
    expect(assetPcmCount()).toBe(1);
    clearAssetPcm('aud1');
    expect(getAssetPcm('aud1')).toBeNull();
    expect(assetPcmCount()).toBe(0);
  });

  it('非法入参不注册（无 id / 无数据 / 采样率非正）', () => {
    expect(setAssetPcm('', PCM.data, 1000)).toBeNull();
    expect(setAssetPcm('a', null, 1000)).toBeNull();
    expect(setAssetPcm('a', PCM.data, 0)).toBeNull();
    expect(assetPcmCount()).toBe(0);
  });
});

describe('pcmSampleAt：逐采样读取（线性插值）', () => {
  it('整数点取原值、中间点线性插值', () => {
    expect(pcmSampleAt(PCM, 0)).toBe(0);
    expect(pcmSampleAt(PCM, 1)).toBeCloseTo(0.5, 12);
    expect(pcmSampleAt(PCM, 2)).toBeCloseTo(-0.5, 12);
    expect(pcmSampleAt(PCM, 3)).toBeCloseTo(1, 12);
    expect(pcmSampleAt(PCM, 0.5)).toBeCloseTo(0.25, 12);    // (0 + 0.5)/2
    expect(pcmSampleAt(PCM, 1.5)).toBeCloseTo(0, 12);       // (0.5 + -0.5)/2
    expect(pcmSampleAt(PCM, 2.5)).toBeCloseTo(0.25, 12);    // (-0.5 + 1)/2
  });

  it('越界与无数据回 0（等同静音），末尾点可用', () => {
    expect(pcmSampleAt(PCM, 4)).toBeCloseTo(-1, 12);
    expect(pcmSampleAt(PCM, -1)).toBe(0);
    expect(pcmSampleAt(PCM, 99)).toBe(0);
    expect(pcmSampleAt(null, 1)).toBe(0);
  });
});

describe('pcmPeakAt：窗口峰值（一列粒子代表一段时间时用它）', () => {
  it('取窗口内 |sample| 最大', () => {
    expect(pcmPeakAt(PCM, 0, 5)).toBeCloseTo(1, 12);
    expect(pcmPeakAt(PCM, 0, 2)).toBeCloseTo(0.5, 12);      // 采样 0,1
    expect(pcmPeakAt(PCM, 4, 1)).toBeCloseTo(1, 12);        // 只剩末尾 -1
    expect(pcmPeakAt(PCM, 1.2, 0.3)).toBeCloseTo(0.5, 12);  // 窗口不足一个采样也至少看 1 个
  });

  it('窗口越界：部分重叠取重叠部分，完全在外回 0（窗口是半开区间 [ms, ms+win)）', () => {
    expect(pcmPeakAt(PCM, -0.5, 2)).toBeCloseTo(0.5, 12);   // 与采样 0、1 重叠
    expect(pcmPeakAt(PCM, -2, 3)).toBe(0);                  // [-2,1) 只覆盖采样 0（值 0）
    expect(pcmPeakAt(PCM, -5, 2)).toBe(0);
    expect(pcmPeakAt(PCM, 10, 5)).toBe(0);
    expect(pcmPeakAt(null, 0, 1)).toBe(0);
  });
});

describe('脚本句柄：sampleAt / peakAt / sampleRate / waveReady', () => {
  beforeEach(() => clearAllAssetPcm());

  // 同一段脚本分别走字节码 VM（默认）与 AST（强制回退）两条分发路径
  function run(src, { ast = false, asset = null, at = 150 } = {}) {
    const program = parseProgram(src);
    if (ast) program._vmUnsupported = true;
    const obj = createObjectState(0);
    const env = {
      t: at, duration: 5000, vars: {}, particles: [], spawn: () => null,
      get: (name) => (name === 'bgm' && asset ? audioValue(asset, at, false) : null),
    };
    runTopLevel(program, obj, env);
    runProcessFrame(program, obj, env);
    return obj.globals.get('out');
  }

  const ASSET = { id: 'aud1', name: 'bgm', st: 0, durMs: 5, hopCount: 5, bands: new Uint8Array(80) };

  it('读到真实采样与窗口峰值（VM 与 AST 结果一致）', () => {
    setAssetPcm('aud1', PCM.data, PCM.rate);
    const src = 'let out = 0\nfunc process() { let a = this.get("bgm"); out = [a.sampleRate, a.waveReady, a.sampleAt(0.5), a.sampleAt(1.5), a.peakAt(0, 2)]; }';
    for (const ast of [false, true]) {
      const out = run(src, { ast, asset: ASSET });
      expect(out[0]).toBe(1000);
      expect(out[1]).toBe(true);
      expect(out[2]).toBeCloseTo(0.25, 12);
      expect(out[3]).toBeCloseTo(0, 12);
      expect(out[4]).toBeCloseTo(0.5, 12);
    }
  });

  it('尚未解码出 PCM 时：waveReady=false，采样回 0（脚本不报错、画面退化为静音）', () => {
    const src = 'let out = 0\nfunc process() { let a = this.get("bgm"); out = [a.sampleRate, a.waveReady, a.sampleAt(0.5)]; }';
    const out = run(src, { asset: ASSET });
    expect(out).toEqual([0, false, 0]);
  });

  it('参数校验：sampleAt 要 1 个 num、peakAt 要 2 个 num 且窗口 > 0', () => {
    setAssetPcm('aud1', PCM.data, PCM.rate);
    const bad = [
      'func process() { let a = this.get("bgm"); let x = a.sampleAt(); }',
      'func process() { let a = this.get("bgm"); let x = a.sampleAt("x"); }',
      'func process() { let a = this.get("bgm"); let x = a.peakAt(1); }',
      'func process() { let a = this.get("bgm"); let x = a.peakAt(1, 0); }',
      'func process() { let a = this.get("bgm"); let x = a.band(1, 2); }',
    ];
    for (const src of bad) {
      expect(() => run(src, { asset: ASSET })).toThrow();
      expect(() => run(src, { ast: true, asset: ASSET })).toThrow();
    }
  });
});