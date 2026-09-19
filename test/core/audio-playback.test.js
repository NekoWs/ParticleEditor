/* 音频播放（编辑器预览）的回归测试：Web Audio 用假实现注入。
 * 实测 bug：播放开始后解码进行中，主循环每帧调用 updateAudioPlayback 都会并发解码同一文件
 * （decodeAsset 没去重），大文件几十路并发整段 PCM 驻留内存 → 网页 OOM 崩溃。 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

// —— 假 Web Audio：记录解码/建源次数，解码时机由测试控制 ——
const fake = vi.hoisted(() => {
  const api = {
    decodeCalls: 0,
    sources: [],
    decodeResolvers: [],
    currentTime: 0,
    buffer: { duration: 5 },
    failNext: false,
    reset() {
      api.decodeCalls = 0;
      api.sources = [];
      api.decodeResolvers = [];
      api.currentTime = 0;
      api.failNext = false;
    },
  };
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
        stop() {},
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