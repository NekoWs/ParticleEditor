/* 采样级音频 API（多声道）：运行期 PCM 缓存 + 脚本句柄两个分发路径（VM/AST）。 */
import { describe, it, expect, beforeEach } from 'vitest';

import {
  setAssetPcm, getAssetPcm, clearAssetPcm, clearAllAssetPcm, assetPcmCount,
  pcmSampleAt, pcmPeakAt, pcmMixAt,
} from '../../src/objects/audio-pcm.js';
import { parseProgram, createObjectState, runTopLevel, runProcessFrame, audioValue } from '../../src/script/script-lang.js';

// 1 kHz：1 个采样 = 1ms，方便手算
const L = Float32Array.from([0, 0.5, -0.5, 1, -1]);
const R = Float32Array.from([0, -1, 0.25, 0, 0.75]);
const MONO = Float32Array.from([0.1, -0.2, 0.3, -0.4, 0.5]);
const reg = (ch = [L, R]) => setAssetPcm('aud1', ch, 1000);

describe('PCM 缓存（多声道）', () => {
  beforeEach(() => clearAllAssetPcm());

  it('注册多声道：声道数、帧数、时长；单个 Float32Array 视为单声道', () => {
    const e = reg();
    expect(e.channelCount).toBe(2);
    expect(e.frameCount).toBe(5);
    expect(e.durationMs).toBe(5);
    expect(e.channels[0]).toBe(L);
    expect(getAssetPcm('aud1')).toBe(e);
    expect(assetPcmCount()).toBe(1);

    const mono = setAssetPcm('m', MONO, 1000);
    expect(mono.channelCount).toBe(1);
    expect(mono.frameCount).toBe(5);
  });

  it('keepAlive 挂住底层缓冲（防声道视图被回收）', () => {
    const buf = { fake: 'AudioBuffer' };
    const e = setAssetPcm('aud1', [L, R], 1000, buf);
    expect(e.keepAlive).toBe(buf);
  });

  it('清除：单个/全部；非法入参不注册', () => {
    reg();
    clearAssetPcm('aud1');
    expect(getAssetPcm('aud1')).toBeNull();
    expect(setAssetPcm('', [L], 1000)).toBeNull();
    expect(setAssetPcm('a', [], 1000)).toBeNull();
    expect(setAssetPcm('a', [L], 0)).toBeNull();
    expect(assetPcmCount()).toBe(0);
  });
});

describe('pcmSampleAt：逐采样读取（默认 0 声道，可指定声道）', () => {
  let entry;
  beforeEach(() => { clearAllAssetPcm(); entry = reg(); });

  it('缺省读 0 声道（左/单声道），整数点取原值、中间点线性插值', () => {
    expect(pcmSampleAt(entry, 0)).toBe(0);
    expect(pcmSampleAt(entry, 1)).toBeCloseTo(0.5, 12);
    expect(pcmSampleAt(entry, 2)).toBeCloseTo(-0.5, 12);
    expect(pcmSampleAt(entry, 0.5)).toBeCloseTo(0.25, 12);   // (0 + 0.5)/2
    expect(pcmSampleAt(entry, 1.5)).toBeCloseTo(0, 12);      // (0.5 + -0.5)/2
  });

  it('指定声道读该声道的真实样本（左右可以完全不同）', () => {
    expect(pcmSampleAt(entry, 1, 1)).toBeCloseTo(-1, 12);
    expect(pcmSampleAt(entry, 2, 1)).toBeCloseTo(0.25, 12);
    expect(pcmSampleAt(entry, 1, 0)).toBeCloseTo(0.5, 12);
    expect(pcmSampleAt(entry, 3.5, 1)).toBeCloseTo(0.375, 12); // (0 + 0.75)/2
  });

  it('越界时间回 0；非法声道回 0（脚本层另有显式报错）', () => {
    expect(pcmSampleAt(entry, -1)).toBe(0);
    expect(pcmSampleAt(entry, 99)).toBe(0);
    expect(pcmSampleAt(entry, 1, 2)).toBe(0);
    expect(pcmSampleAt(entry, 1, -1)).toBe(0);
    expect(pcmSampleAt(null, 1)).toBe(0);
  });
});

describe('pcmPeakAt / pcmMixAt', () => {
  let entry;
  beforeEach(() => { clearAllAssetPcm(); entry = reg(); });

  it('窗口峰值按声道取（半开区间 [ms, ms+win)）', () => {
    expect(pcmPeakAt(entry, 0, 5, 0)).toBeCloseTo(1, 12);
    expect(pcmPeakAt(entry, 0, 5, 1)).toBeCloseTo(1, 12);
    expect(pcmPeakAt(entry, 1, 1, 0)).toBeCloseTo(0.5, 12);   // 只有采样 1
    expect(pcmPeakAt(entry, 2, 2, 1)).toBeCloseTo(0.25, 12);  // 采样 2、3
  });

  it('窗口越界：部分重叠取重叠部分，完全在外回 0', () => {
    expect(pcmPeakAt(entry, -0.5, 2, 0)).toBeCloseTo(0.5, 12);
    expect(pcmPeakAt(entry, -5, 2, 0)).toBe(0);
    expect(pcmPeakAt(entry, 10, 5, 0)).toBe(0);
    expect(pcmPeakAt(entry, 0, 5, 9)).toBe(0);
  });

  it('pcmMixAt：多声道等权平均', () => {
    expect(pcmMixAt(entry, 1)).toBeCloseTo((0.5 + -1) / 2, 12);
    expect(pcmMixAt(entry, 2)).toBeCloseTo((-0.5 + 0.25) / 2, 12);
  });
});

describe('脚本句柄：多声道采样 API', () => {
  beforeEach(() => clearAllAssetPcm());

  const ASSET = { id: 'aud1', name: 'bgm', st: 0, durMs: 5, hopCount: 5, bands: new Uint8Array(80) };

  // 同一段脚本分别走字节码 VM（默认）与 AST（强制回退）两条分发路径
  function run(src, { ast = false, asset = ASSET } = {}) {
    const program = parseProgram(src);
    if (ast) program._vmUnsupported = true;
    const obj = createObjectState(0);
    const env = {
      t: 150, duration: 5000, vars: {}, particles: [], spawn: () => null,
      get: (name) => (name === 'bgm' && asset ? audioValue(asset, 150, false) : null),
    };
    runTopLevel(program, obj, env);
    runProcessFrame(program, obj, env);
    return obj.globals.get('out');
  }

  it('声道路由：a.channels / sampleAt(ms, ch) / peakAt(ms, win, ch)（VM 与 AST 一致）', () => {
    reg();
    const src = 'let out = 0\nfunc process() { let a = this.get("bgm"); out = [a.sampleRate, a.channels, a.waveReady, a.sampleAt(1), a.sampleAt(1, 1), a.sampleAt(2, 1), a.peakAt(2, 2, 1)]; }';
    for (const ast of [false, true]) {
      const out = run(src, { ast });
      expect(out[0]).toBe(1000);
      expect(out[1]).toBe(2);
      expect(out[2]).toBe(true);
      expect(out[3]).toBeCloseTo(0.5, 12);      // 缺省 = 0 声道
      expect(out[4]).toBeCloseTo(-1, 12);       // 右声道真实样本
      expect(out[5]).toBeCloseTo(0.25, 12);
      expect(out[6]).toBeCloseTo(0.25, 12);     // 右声道窗口峰值
    }
  });

  it('单声道文件：channels = 1，指定 1 声道显式报错', () => {
    setAssetPcm('aud1', MONO, 1000);
    const ok = run('let out = 0\nfunc process() { let a = this.get("bgm"); out = [a.channels, a.sampleAt(1)]; }');
    expect(ok[0]).toBe(1);
    expect(ok[1]).toBeCloseTo(-0.2, 6);   // Float32 存储，按 6 位比
    expect(() => run('func process() { let a = this.get("bgm"); let x = a.sampleAt(1, 1); }')).toThrow(/channel 1 out of range/);
    expect(() => run('func process() { let a = this.get("bgm"); let x = a.peakAt(1, 1, 3); }')).toThrow(/out of range/);
  });

  it('尚未解码出 PCM：channels/sampleRate = 0、waveReady=false、采样回 0 且不报错', () => {
    const out = run('let out = 0\nfunc process() { let a = this.get("bgm"); out = [a.channels, a.sampleRate, a.waveReady, a.sampleAt(1), a.peakAt(0, 1, 3)]; }');
    expect(out).toEqual([0, 0, false, 0, 0]);
  });

  it('参数校验：个数与类型（声道号必须是非负整数）', () => {
    reg();
    const bad = [
      'func process() { let a = this.get("bgm"); let x = a.sampleAt(); }',
      'func process() { let a = this.get("bgm"); let x = a.sampleAt(1, 1, 1); }',
      'func process() { let a = this.get("bgm"); let x = a.sampleAt("x"); }',
      'func process() { let a = this.get("bgm"); let x = a.sampleAt(1, 0.5); }',
      'func process() { let a = this.get("bgm"); let x = a.sampleAt(1, -1); }',
      'func process() { let a = this.get("bgm"); let x = a.peakAt(1); }',
      'func process() { let a = this.get("bgm"); let x = a.peakAt(1, 0); }',
      'func process() { let a = this.get("bgm"); let x = a.peakAt(1, 1, 1, 1); }',
    ];
    for (const src of bad) {
      expect(() => run(src)).toThrow();
      expect(() => run(src, { ast: true })).toThrow();
    }
  });
});