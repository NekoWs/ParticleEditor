/* 音频播放（编辑器预览）回归测试：Web Audio 用假实现注入。
 * 行为约定（仿 FL Studio）：
 *  - 只有播放状态出声；拖动播放头（scrub）本身不发声、不解码；
 *  - 播放中播放头跳格（拖动吸附 / 循环回卷）时停源重开，听到的是一格一格跳播；
 *  - 换源做 4ms 淡入/淡出，避免爆音。
 * 另：解码并发去重（decodeAsset 没去重时每帧并发解码同一文件 → 整段 PCM 同时驻留 → OOM）。 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

// 音频播放只用到求值层，但求值层经 viewport/interaction 连到 scene 的 WebGL 渲染器；
// node 环境没有 WebGL，这里把 interaction 桩掉（音频路径不碰 rotateVector）。
vi.mock('../../src/viewport/interaction.js', () => ({
  rotateVector: (v) => v,
  selectedGroupName: () => null,
}));

// —— 假 Web Audio：记录解码/建源/停源/淡入淡出，解码时机由测试控制 ——
const fake = vi.hoisted(() => {
  const api = {
    decodeCalls: 0,
    sources: [],
    gains: [],
    panners: [],
    decodeResolvers: [],
    currentTime: 0,
    buffer: { duration: 5 },
    failNext: false,
    stopped: 0,
    ramps: [],
    reset() {
      api.decodeCalls = 0;
      api.sources = [];
      api.gains = [];
      api.panners = [];
      api.decodeResolvers = [];
      api.currentTime = 0;
      api.failNext = false;
      api.stopped = 0;
      api.ramps = [];
    },
  };
  class FakeAudioContext {
    constructor(opts) { this.state = 'running'; this.destination = {}; api.ctxOpts = opts || null; }
    get currentTime() { return api.currentTime; }   // 音频时钟由测试推进（漂移判定依赖它）
    resume() { return Promise.resolve(); }
    decodeAudioData() {
      api.decodeCalls++;
      if (api.failNext) { api.failNext = false; return Promise.reject(new Error('decode boom')); }
      return new Promise((resolve) => api.decodeResolvers.push(() => resolve(api.buffer)));
    }
    createBufferSource() {
      const src = {
        buffer: null,
        playbackRate: { value: 0 },
        connected: null,
        startedAt: null,
        stoppedAt: null,
        connect(node) { this.connected = node; },
        start(when, offset) { this.startedAt = offset; },
        stop(when) { api.stopped++; this.stoppedAt = when === undefined ? 0 : when; },
      };
      api.sources.push(src);
      return src;
    }
    createGain() {
      const gain = {
        gain: {
          value: 1,
          setValueAtTime(v) { this.value = v; api.ramps.push(['set', v]); },
          linearRampToValueAtTime(v, t) { api.ramps.push(['to', v, t]); },
          cancelScheduledValues() { api.ramps.push(['cancel']); },
        },
        connect() {},
      };
      api.gains.push(gain);
      return gain;
    }
    createStereoPanner() {
      const p = { pan: { value: 0 }, connect() {} };
      api.panners.push(p);
      return p;
    }
  }
  globalThis.window = { AudioContext: FakeAudioContext };
  return api;
});

import { state } from '../../src/state/constants.js';
import { PCM_DECODE_RATE } from '../../src/objects/audio-analysis.js';
import { buildTrackIndex } from '../../src/objects/animation-eval.js';
import { updateAudioPlayback, clearAudioCache, stopAudio } from '../../src/objects/audio-playback.js';

const asset = () => ({ id: 'aud1', name: '测试', st: 0, durMs: 2000, hopCount: 10, data: new Uint8Array(8) });

beforeEach(() => {
  fake.reset();
  clearAudioCache();
  stopAudio();
  state.audios = [asset()];
  state.tracks = [];
  buildTrackIndex();          // 清空轨道索引缓存：每个用例的轨道都重新生效
  state.playing = true;
  state.scrubbing = false;
  state.time = 100;
  state.playSpeed = 1;
});

const settle = () => new Promise(r => setTimeout(r, 0));
// 推进一帧：timeMs = 播放头位置，dt = 真实帧间隔（毫秒，同时推进音频时钟）
async function frames(steps) {
  const ps = [];
  for (const [timeMs, dt] of steps) {
    state.time = timeMs;
    fake.currentTime += (dt == null ? 16.7 : dt) / 1000;   // Web Audio 的时钟是秒
    ps.push(updateAudioPlayback());
    while (fake.decodeResolvers.length) fake.decodeResolvers.shift()();
    await settle();
  }
  await Promise.all(ps);
  await settle();
}

describe('解码并发去重（OOM 回归）', () => {
  it('解码期间每帧调用 updateAudioPlayback 只发起一次解码、只建一个源', async () => {
    const calls = [];
    for (let i = 0; i < 20; i++) calls.push(updateAudioPlayback());
    await settle();
    expect(fake.decodeCalls).toBe(1);
    while (fake.decodeResolvers.length) fake.decodeResolvers.shift()();
    await Promise.all(calls);
    await settle();
    expect(fake.sources.length).toBe(1);
    expect(fake.sources[0].buffer).toBe(fake.buffer);
  });

  it('解码完成后继续播放不再重复解码、不重复建源（缓存命中 + 漂移小直接复用）', async () => {
    const p = updateAudioPlayback();
    await settle();
    expect(fake.decodeCalls).toBe(1);
    while (fake.decodeResolvers.length) fake.decodeResolvers.shift()();
    await p;
    await settle();
    await updateAudioPlayback();
    await updateAudioPlayback();
    expect(fake.decodeCalls).toBe(1);
    expect(fake.sources.length).toBe(1);
  });

  it('解码失败：停源并从缓存移除，下一次调用重试解码', async () => {
    fake.failNext = true;
    const p = updateAudioPlayback();
    await settle();
    await p;
    expect(fake.sources.length).toBe(0);
    const q = updateAudioPlayback();
    await settle();
    expect(fake.decodeCalls).toBe(2);
    while (fake.decodeResolvers.length) fake.decodeResolvers.shift()();
    await q;
  });

  it('清空缓存期间还在飞行的解码不回填（缓存代数闸）', async () => {
    const p = updateAudioPlayback();
    await settle();
    expect(fake.decodeCalls).toBe(1);
    clearAudioCache();
    while (fake.decodeResolvers.length) fake.decodeResolvers.shift()();
    await p;
    await settle();
    const q = updateAudioPlayback();
    await settle();
    expect(fake.decodeCalls).toBe(2);
    while (fake.decodeResolvers.length) fake.decodeResolvers.shift()();
    await q;
  });
});

describe('只有播放时出声（仿 FL Studio）', () => {
  it('未播放时（即使正在拖动播放头）不出声、不解码', async () => {
    state.playing = false;
    state.scrubbing = true;
    await frames([[100, 16.7], [200, 16.7], [300, 16.7]]);
    expect(fake.sources.length).toBe(0);
    expect(fake.decodeCalls).toBe(0);
  });

  it('播放头离开音频区间：停源、不出声', async () => {
    await frames([[100, 16.7]]);
    expect(fake.sources.length).toBe(1);
    state.time = 3000;                     // 越过 durMs
    await updateAudioPlayback();
    await settle();
    expect(fake.stopped).toBeGreaterThan(0);
  });

  it('暂停时停源', async () => {
    await frames([[100, 16.7]]);
    expect(fake.sources.length).toBe(1);
    state.playing = false;
    await updateAudioPlayback();
    await settle();
    expect(fake.stopped).toBeGreaterThan(0);
  });
});

describe('播放中拖动播放头：吸附跳格 → 跳播', () => {
  it('位置连续推进（漂移小）复用同一音源，不重开', async () => {
    await frames([[100, 16.7], [117, 16.7], [134, 16.7], [150, 16.7]]);
    expect(fake.sources.length).toBe(1);
    expect(fake.stopped).toBe(0);
  });

  it('位置跳格超过阈值（拖动吸附 / 循环回卷）→ 停源并从新位置重开', async () => {
    await frames([[100, 16.7]]);
    expect(fake.sources.length).toBe(1);
    expect(fake.sources[0].startedAt).toBeCloseTo(0.1, 6);
    // 播放中把播放头拖到 1.6s（模拟一格大跳）：应停源重开，新源从 1.6s 起
    await frames([[1600, 16.7]]);
    expect(fake.sources.length).toBe(2);
    expect(fake.stopped).toBeGreaterThan(0);
    expect(fake.sources[1].startedAt).toBeCloseTo(1.6, 6);
  });

  it('拖动时也照常出声（scrubbing 不影响播放），停止拖动后继续推进', async () => {
    state.scrubbing = true;
    await frames([[100, 16.7], [300, 16.7]]);    // 拖动中大跳 → 重开
    expect(fake.sources.length).toBeGreaterThanOrEqual(1);
    state.scrubbing = false;
    await frames([[317, 16.7]]);
    expect(fake.sources.length).toBeGreaterThanOrEqual(1);
  });

  it('playSpeed 变化时改速率并重新起算（不重开音源）', async () => {
    await frames([[100, 16.7]]);
    state.playSpeed = 2;
    await frames([[133, 16.7]]);
    expect(fake.sources.length).toBe(1);
    expect(fake.sources[0].playbackRate.value).toBe(2);
  });
});

describe('换源淡入淡出（消爆音）', () => {
  it('新源带 4ms 淡入；停源带淡出并把 stop 推后', async () => {
    fake.ramps.length = 0;
    await frames([[100, 16.7]]);
    expect(fake.gains.length).toBe(1);
    expect(fake.ramps.some(([k, v]) => k === 'set' && v === 0)).toBe(true);
    expect(fake.ramps.some(([k, v, t]) => k === 'to' && v === 1 && t > 0)).toBe(true);

    fake.ramps.length = 0;
    state.playing = false;
    await updateAudioPlayback();
    await settle();
    expect(fake.ramps.some(([k, v]) => k === 'to' && v === 0)).toBe(true);
    expect(fake.sources[0].stoppedAt).toBeGreaterThan(0);   // stop 被推后，等淡出走完
  });
});

describe('解码采样率', () => {
  it('按 PCM_DECODE_RATE 解码（用设备采样率会把示波器要的高频细节砍掉）', async () => {
    await frames([[100, 16.7]]);
    expect(fake.ctxOpts).toEqual({ sampleRate: PCM_DECODE_RATE });
    expect(PCM_DECODE_RATE).toBeGreaterThanOrEqual(96000);
  });
});

describe('音频对象的播放属性（可打关键帧）', () => {
  it('音量 × 淡入包络合成起播增益', async () => {
    state.audios = [{ ...asset(), vol: 0.5, fadeIn: 400 }];
    state.time = 200;                       // 内容位置 200ms、淡入 400ms → 包络 0.5
    fake.ramps.length = 0;
    await frames([[200, 16.7]]);
    expect(fake.gains.length).toBe(1);
    expect(fake.ramps.some(([k, v]) => k === 'to' && Math.abs(v - 0.25) < 1e-6)).toBe(true);
  });

  it('倍速：playbackRate = 全局速度 × 音频倍速，起播位置也按倍速折算', async () => {
    state.audios = [{ ...asset(), speed: 2 }];
    await frames([[600, 16.7]]);            // 内容位置 = 600 × 2 = 1200ms
    expect(fake.sources[0].playbackRate.value).toBe(2);
    expect(fake.sources[0].startedAt).toBeCloseTo(1.2, 6);
  });

  it('关键帧音量：每帧按播放头求值并平滑到新目标', async () => {
    state.audios = [asset()];
    state.tracks = [{ pr: 'vol', m: 'set', ids: ['a:aud1'], kf: [[0, 0.2], [1000, 1]] }];   // 线性
    buildTrackIndex();
    await frames([[0, 16.7]]);
    fake.ramps.length = 0;
    await frames([[16.7, 16.7]]);           // 0.2 + 0.8 × 0.0167 ≈ 0.21336
    expect(fake.sources.length).toBe(1);    // 漂移小，复用同一音源
    expect(fake.ramps.some(([k, v]) => k === 'to' && Math.abs(v - 0.21336) < 2e-3)).toBe(true);
  });

  it('声像：写入 StereoPanner，并随关键帧变化', async () => {
    state.audios = [asset()];
    state.tracks = [{ pr: 'pan', m: 'set', ids: ['a:aud1'], kf: [[0, -0.5], [1000, 0.5]] }];
    buildTrackIndex();
    await frames([[0, 16.7]]);
    expect(fake.panners.length).toBe(1);
    expect(fake.panners[0].pan.value).toBeCloseTo(-0.5, 6);
    await frames([[500, 16.7]]);            // 轨道中点 → 0（大跳重开，按新时刻写值）
    const last = fake.panners[fake.panners.length - 1];
    expect(last.pan.value).toBeCloseTo(0, 6);
  });

  it('倍速缩短可闻区间：倍速 2 时时间轴过半就停了', async () => {
    state.audios = [{ ...asset(), speed: 2 }];
    await frames([[900, 16.7]]);            // 内容 1800ms < 2000ms：还在
    expect(fake.sources.length).toBe(1);
    await frames([[1000, 16.7]]);           // 内容 2000ms：区间结束 → 停源
    expect(fake.stopped).toBeGreaterThan(0);
  });
});

