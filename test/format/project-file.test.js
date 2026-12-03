/* 工程容器（STORE-only zip：project.json + 音频原始条目）：
   打包 → 解包要逐字节还原音频、JSON 里不再留 base64；老的纯 JSON 工程仍能读。 */
import { describe, it, expect } from 'vitest';

import { packProject, unpackProject, isProjectZip, PROJECT_ENTRY, AUDIO_DIR } from '../../src/project/project-file.js';
import { parseZip } from '../../src/export/zip.js';

const doc = () => ({
  v: 20, loop: true, g: {}, p: [], t: [], f: [], tex: [], guv: {}, effects: [], timeline: { blocks: [] },
  audios: [{ id: 'aud1', name: 'Primer', fmt: 'wav', st: 0, durMs: 1000, hopCount: 0, beats: [] }],
  audioData: { Primer: 'AQIDBA==' },   // 打包时应当被丢掉
});

const bytesOf = (n, seed = 0) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + seed) & 0xff);

describe('工程容器 zip', () => {
  it('打包：project.json 里没有 audioData，音频是独立条目且逐字节相同', () => {
    const data = bytesOf(5000, 3);
    const zip = packProject(doc(), [{ id: 'aud1', name: 'Primer', fmt: 'wav', data }]);
    expect(isProjectZip(zip)).toBe(true);
    const entries = parseZip(zip, { copy: false });
    expect([...entries.keys()].sort()).toEqual([AUDIO_DIR + 'aud1.wav', PROJECT_ENTRY].sort());
    const json = JSON.parse(new TextDecoder().decode(entries.get(PROJECT_ENTRY)));
    expect(json.audioData).toBeUndefined();
    expect(json.audioFiles).toEqual(['aud1.wav']);
    expect([...entries.get(AUDIO_DIR + 'aud1.wav')]).toEqual([...data]);
  });

  it('解包：doc 与音频都回来，音频按 id 索引', () => {
    const data = bytesOf(5000, 3);
    const { doc: back, audio } = unpackProject(packProject(doc(), [{ id: 'aud1', name: 'Primer', fmt: 'wav', data }]));
    expect(back.v).toBe(20);
    expect(back.audios[0].id).toBe('aud1');
    expect(audio.get('aud1').length).toBe(data.length);
    expect(audio.get('aud1')[4999]).toBe(data[4999]);
  });

  it('没有音频的工程也能打包（audioFiles 为空数组）', () => {
    const zip = packProject({ ...doc(), audios: [] }, []);
    const { audio } = unpackProject(zip);
    expect(audio.size).toBe(0);
  });

  it('老的纯 JSON 工程照常读（音频仍在 audioData 里）', () => {
    const legacy = new TextEncoder().encode(JSON.stringify(doc()));
    expect(isProjectZip(legacy)).toBe(false);
    const { doc: back, audio } = unpackProject(legacy);
    expect(back.v).toBe(20);
    expect(audio).toBeNull();
    expect(back.audioData.Primer).toBe('AQIDBA==');
  });
});
