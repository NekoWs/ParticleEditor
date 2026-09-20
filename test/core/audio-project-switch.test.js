/* 换工程后不能再用上一个工程的音频：资产 id 在不同工程里会重名（都叫 aud1），
   播放解码缓存只按 id 索引时，打开新工程会命中旧工程的解码缓冲（画新工程、听上一首）。
   这里钉住两条防线：缓存键带字节指纹 + 载入时清缓存/停播。 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';

// 音频播放经求值层连到 WebGL 场景，node 环境里没有 WebGL：把 interaction 桩掉（只读 audio-playback 的纯函数）
vi.mock('../../src/viewport/interaction.js', () => ({ rotateVector: (v) => v, selectedGroupName: () => null }));

import { assetKeyOf } from '../../src/objects/audio-playback.js';

const io = fs.readFileSync(path.join(process.cwd(), 'src/project/io.js'), 'utf8');

const asset = (id, len, fmt = 'wav') => ({ id, fmt, data: new Uint8Array(len) });

describe('换工程时的音频隔离', () => {
  it('缓存键带字节长度指纹：同名 id 的不同音频不会互相命中', () => {
    expect(assetKeyOf(asset('aud1', 100))).toBe('aud1:100');
    expect(assetKeyOf(asset('aud1', 200))).not.toBe(assetKeyOf(asset('aud1', 100)));
    expect(assetKeyOf({ id: 'aud1', fmt: 'ogg', data: null })).toBe('aud1:0');
  });

  it('载入工程时清掉解码缓存并停播（否则会听到上一个工程的音频）', () => {
    // 载入路径里必须调用这两步；顺序上先清缓存/停播，再按新字节注册 PCM
    expect(io).toMatch(/m\.clearAudioCache\(\)/);
    expect(io).toMatch(/m\.stopAudio\(\)/);
    const clear = io.indexOf('m.clearAudioCache()');
    const reregister = io.indexOf('setAssetWavPcm(a.id, a.data, wav)', clear);
    expect(clear).toBeGreaterThan(-1);
    expect(reregister).toBeGreaterThan(clear);   // 清完要重新注册，否则 WAV 采样变空
  });
});
