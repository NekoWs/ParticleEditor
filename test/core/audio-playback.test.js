/* 音频播放（编辑器预览）的回归测试：Web Audio 用假实现注入。
 * 实测 bug：播放开始后解码进行中，主循环每帧调用 updateAudioPlayback 都会并发解码同一文件
 * （decodeAsset 没去重），大文件几十路并发整段 PCM 驻留内存 → 网页 OOM 崩溃。 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

// —— 假 Web Audio：记录解码/建源/停源次数，解码时机由测试控制 ——
const fake = vi.hoisted(() => {
  const api = {
    decodeCalls: 0,
    sources: [],
    decodeResolvers: [],
    currentTime: 0,
    nowMs: 0,               // 受控的 performance.now 时钟（真实时钟在测试里跑得太快，速率会算成天文数字）
    buffer: { duration: 5 },
    failNext: false,
    stopped: 0,
    reset() {
      api.decodeCalls = 0;
      api.sources = [];
      api.decodeResolvers = [];
      api.currentTime = 0;
      api.nowMs = 0;
      api.failNext = false;
      api.stopped = 0;
    },
  };
  globalThis.performance = { now: () => api.nowMs };
  class FakeAudioContext {
    constructor() { this.state = 'running'; this.destination = {}; }
    resume() { return Promise.resolve(); }
    decodeAudioData() {
      api.decodeCalls++;
      if (api.failNext) { api.failNext = false; return Promise.reject(new Error('decode boom')); }
      return new Promise((resolve) => api.decodeResolvers.push(resolve));
    }
    createBufferSource() {
      const src = {
        buffer: null,
        playbackRate: { value: 0 },
        connect() {},
        start() {},
        stop() { api.stopped++; },
      };
      api.sources.push(src);
      return src;
    }
  }
  globalThis.window = { AudioContext: FakeAudioContext };
  return api;
});

import { state } from '../../src/state/constants.js';
import { updateAudioPlayback, clearAudioCache, stopAudio } from '../../src/objects/audio-playback.js';

const asset = () => ({ id: 'aud1', name: '测试', st: 0, durMs: 2000, hopCount: 10, data: new Uint8Array(8) });

beforeEach(() => {
  fake.reset();
  clearAudioCache();
  stopAudio();
  state.audios = [asset()];
  state.playing = true;
  state.scrubbing = false;
  state.time = 100;
});

const settle = () => new Promise(r => setTimeout(r, 0));

describe('解码并发去重（OOM 回归）', () => {
  it('解码期间每帧调用 updateAudioPlayback 只发起一次解码、只建一个源', async () => {
    const calls = [];
    for (let i = 0; i < 20; i++) calls.push(updateAudioPlayback());   // 模拟 20 帧
    await settle();
    expect(fake.decodeCalls).toBe(1);           // 并发帧复用同一份解码
    fake.decodeResolvers[0](fake.buffer);       // 解码完成
    await Promise.all(calls);
    await settle();
    expect(fake.sources.length).toBe(1);        // 只开了一个源
    expect(fake.sources[0].buffer).toBe(fake.buffer);
  });

  it('解码完成后继续播放不再重复解码、不重复建源（缓存命中 + 漂移小直接复用）', async () => {
    const p = updateAudioPlayback();            // 先发起，不要 await（解码由测试手动放行）
    await settle();
    expect(fake.decodeCalls).toBe(1);
    fake.decodeResolvers[0](fake.buffer);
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
    const q = updateAudioPlayback();            // 失败已从缓存移除 → 重试
    await settle();
    expect(fake.decodeCalls).toBe(2);
    fake.decodeResolvers[0](fake.buffer);
    await q;
  });

  it('清空缓存期间还在飞行的解码不回填（缓存代数闸）', async () => {
    const p = updateAudioPlayback();
    await settle();
    expect(fake.decodeCalls).toBe(1);
    clearAudioCache();                          // 解码尚未完成就清空
    fake.decodeResolvers[0](fake.buffer);
    await p;
    await settle();
    const q = updateAudioPlayback();            // 不该命中旧解码 → 重新解码
    await settle();
    expect(fake.decodeCalls).toBe(2);
    fake.decodeResolvers[1](fake.buffer);
    await q;
  });
});

describe('时间窗口与状态门控', () => {
  it('播放头不在音频区间内：停源、不解码', async () => {
    state.time = 3000;                          // 越过 durMs
    await updateAudioPlayback();
    await settle();
    expect(fake.decodeCalls).toBe(0);
  });

  it('未在播放/scrub：停源、不解码', async () => {
    state.playing = false;
    await updateAudioPlayback();
    await settle();
    expect(fake.decodeCalls).toBe(0);
  });
});

describe('scrub 拖动刮擦（实测：拖动只有嘈杂噪声的回归）', () => {
  beforeEach(async () => {
    state.playing = false;
    state.scrubbing = true;
    state.time = 100;
    // 模块级 scrub 状态（scrubRate/scrubOn/wasScrubbing）跨用例残留：先跑一帧非 scrub 帧复位，
    // 再清掉上一用例 stopAudio 留下的计数
    state.scrubbing = false;
    await updateAudioPlayback();
    await settle();
    state.scrubbing = true;
    fake.stopped = 0;
    fake.sources = [];
    fake.decodeResolvers = [];
  });

  // 推进一帧：timeMs = 新播放头位置（毫秒），dt = 真实帧间隔（毫秒）。
  // 解码一出现就立即放行（decodeResolvers 里挂着的都 resolve 掉）。
  async function frames(steps) {
    const ps = [];
    for (const [timeMs, dt] of steps) {
      state.time = timeMs;
      fake.nowMs += dt == null ? 16.7 : dt;
      fake.currentTime += dt == null ? 16.7 : dt;
      ps.push(updateAudioPlayback());
      while (fake.decodeResolvers.length) fake.decodeResolvers.shift()(fake.buffer);
      await settle();
    }
    await Promise.all(ps);
    await settle();
  }

  it('速率指数平滑：指针速度不逐帧直灌 playbackRate，且过 0.05 阈值才开声', async () => {
    // 慢拖 3 帧：原始速率 ≈ 1ms/16.7ms ≈ 0.06，EMA 逐帧爬升仍低于 0.05 发声阈值 → 不应出声
    await frames([[101, 16.7], [102, 16.7], [103, 16.7]]);
    expect(fake.sources.length).toBe(0);
    // 拖快（每帧 2ms ≈ 0.12 速率）：EMA 第 1 个快帧爬到 0.064 ≥ 0.05 → 出声
    await frames([[105, 16.7]]);
    expect(fake.sources.length).toBe(1);
    // 开声时速率是平滑后的中间值（≈0.064），不是原始 0.12
    expect(fake.sources[0].playbackRate.value).toBeCloseTo(0.064, 2);
    await frames([[107, 16.7]]);
    expect(fake.sources.length).toBe(1);
  });

  it('发声迟滞：慢拖在阈值附近不反复打点，几乎停住才停源', async () => {
    await frames([[105, 16.7], [107, 16.7], [109, 16.7]]);   // 出声（rate ≈0.069）
    expect(fake.sources.length).toBe(1);
    // 降到 0.06 附近（每帧 1ms）：仍在迟滞带内 → 音源保持、不重启、不停
    for (let t = 110; t <= 120; t += 1) {
      await frames([[t, 16.7]]);
    }
    expect(fake.sources.length).toBe(1);
    expect(fake.stopped).toBe(0);
    // 几乎停住（每帧 0.08ms ≈ 0.005 < 0.01）：停源，且不再开新源
    let t = 120.08;
    for (let i = 0; i < 10; i++) {
      await frames([[t, 16.7]]);
      t += 0.08;
    }
    expect(fake.stopped).toBeGreaterThan(0);
    expect(fake.sources.length).toBe(1);
  });

  it('快拖不逐帧重开：漂移 < 0.25s 时复用同一音源（旧实现 0.06s 阈值会每两帧打点一次）', async () => {
    // 先稳定到速率 ≈4（每帧 67ms 前进）
    for (let i = 0; i < 20; i++) {
      await frames([[100 + (i + 1) * 67, 16.7]]);
    }
    expect(fake.sources.length).toBe(1);
    const before = fake.sources.length;
    // 指针再加速到 6×（音源上限 4×）：每帧落后 ≈33ms，5 帧共 165ms < 250ms → 不应重开
    let t = 100 + 20 * 67;
    for (let i = 0; i < 5; i++) {
      t += 100;
      await frames([[t, 16.7]]);
    }
    expect(fake.sources.length).toBe(before);
  });

  it('方向反转才重开：反向拖动时音源换成负速率', async () => {
    // 正向拖动出声
    for (let i = 0; i < 6; i++) {
      await frames([[100 + (i + 1) * 17, 16.7]]);
    }
    expect(fake.sources.length).toBe(1);
    expect(fake.sources[0].playbackRate.value).toBeGreaterThan(0);
    // 反向拖动：EMA 跨过零 → 方向反转 → 重开并换负速率
    let t = 100 + 6 * 17;
    for (let i = 0; i < 3; i++) {
      t -= 17;
      await frames([[t, 16.7]]);
    }
    expect(fake.sources.length).toBe(2);
    expect(fake.sources[1].playbackRate.value).toBeLessThan(0);
  });
});