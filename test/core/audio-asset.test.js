/* 音频资产：取整、插值、脚本 audio 句柄、.pdraw 序列化、.pdrawc audio section 编码再解码 */
import { describe, it, expect, vi } from 'vitest';

import { parseProgram, createObjectState, runProcessFrame, runTopLevel, audioValue } from '../../src/script/script-lang.js';
import { audioValueAt, beatGrid, AUDIO_BANDS, AUDIO_HOP_MS } from '../../src/objects/audio-assets.js';
import { encodePdrawcUnsigned, decodePdrawc, PDRAWC_VERSION } from '../../src/export/pdrawc.js';
import { generateKeyPair } from '../../src/export/crypto.js';

vi.mock('../../src/objects/animation.js', () => ({ rebuildPoints: vi.fn(), maxMs: vi.fn(() => 0) }));
vi.mock('../../src/ui/object-tree.js', () => ({ refreshParticleTree: vi.fn() }));
vi.mock('../../src/ui/fx-panel.js', () => ({ updateLoopIndicator: vi.fn() }));
vi.mock('../../src/main.js', () => ({ updateTimeUI: vi.fn() }));
vi.mock('../../src/objects/generators.js', () => ({ rebuildFunctionObject: vi.fn() }));
vi.mock('../../src/ui/texture-editor.js', () => ({ markTextureChanged: vi.fn(), refreshTexturePanel: vi.fn() }));
vi.mock('../../src/ui/ui.js', () => ({ buildModal: vi.fn(), modalPrompt: vi.fn(), modalAlert: vi.fn() }));
vi.mock('../../src/viewport/interaction.js', () => ({ selectedGroupName: () => null }));

import { exportProject, serializeAudioAsset, parseAudioAsset } from '../../src/project/io.js';
import { state } from '../../src/state/constants.js';

function makeAudioAsset() {
  const n = 4;
  const a = {
    id: 'aud1', name: 'bgm', fmt: 'ogg', data: new Uint8Array([1, 2, 3, 4]),
    st: 100, durMs: 4000, hopCount: n,
    bpm: 128, beatOffsetMs: 0, onsetMax: 0.5,
    beats: [0, 469],
    rms: Uint16Array.from([0, 32768, 65535, 32768]),
    peak: Uint16Array.from([65535, 65535, 65535, 65535]),
    centroid: Uint16Array.from([0, 16384, 32768, 16384]),
    onset: Uint8Array.from([0, 128, 255, 128]),
    rolloff: Uint8Array.from([0, 64, 128, 64]),
    bands: new Uint8Array(n * AUDIO_BANDS),
    vol: 0.5, speed: 2, pan: -1, fadeIn: 200, fadeOut: 400,
  };
  for (let i = 0; i < n; i++) {
    for (let b = 0; b < AUDIO_BANDS; b++) a.bands[i * AUDIO_BANDS + b] = i * 32 + b;
  }
  return a;
}

describe('取整与插值', () => {
  it('audioValueAt 帧时线性插值', () => {
    const a = makeAudioAsset();
    // durMs=4000、hopCount=4 → 每 hop 1000ms；t=500 落在 hop0/hop1 之间 f=0.5
    const v = audioValueAt(a, 500);
    expect(v.rms).toBeCloseTo((0 + 32768) / 2 / 65535, 10);
    expect(v.peak).toBeCloseTo(1, 10);
    expect(v.centroid).toBeCloseTo((0 + 16384) / 2 / 65535 * 22050, 6);
    expect(v.onset).toBeCloseTo((0 + 128) / 2 / 255 * 0.5, 10);
    expect(v.bands[2]).toBeCloseTo((0 * 32 + 2 + 1 * 32 + 2) / 2 / 255, 10);
    const e = audioValueAt(a, 5000);
    expect(e.rms).toBeCloseTo(32768 / 65535, 10);
  });

  it('空列回退 0', () => {
    const v = audioValueAt({ hopCount: 0, durMs: 0 }, 0);
    expect(v.rms).toBe(0);
    expect(v.bands.length).toBe(AUDIO_BANDS);
  });

  it('beatGrid 按 BPM 网格铺设（整数毫秒）', () => {
    expect(beatGrid(1500, 120, 0)).toEqual([0, 500, 1000]);
    expect(beatGrid(100, 0, 0)).toEqual([]);
    // 非整数步长（128 BPM → 468.75ms）取整到毫秒，与 .pdrawc 的 varint 编码一致
    expect(beatGrid(1000, 128, 0)).toEqual([0, 469, 938]);
    expect(beatGrid(1000, 128, 0).every(Number.isInteger)).toBe(true);
  });

  it('hop 常量 512/44100', () => {
    expect(AUDIO_HOP_MS).toBeCloseTo(11.609977, 5);
  });
});

describe('脚本 this.get（音频句柄）', () => {
  it('字段 + band(i) 方法（AST 解释器）', () => {
    const a = makeAudioAsset();
    const program = parseProgram('let out = 0\nfunc process() { let a = this.get("bgm"); out = [a.name, a.st, a.length, a.progress, a.playing, a.loud, a.band(3), a.bpm, a.beats, a.onset]; }');
    const obj = createObjectState(0);
    const env = { t: 150, duration: 5000, vars: {}, particles: [], spawn: () => null, get: (name) => name === 'bgm' ? audioValue(a, 150, false) : null };
    runTopLevel(program, obj, env);
    runProcessFrame(program, obj, env);
    const out = obj.globals.get('out');
    expect(out[0]).toBe('bgm');
    expect(out[1]).toBe(100);
    expect(out[2]).toBe(4000);
    expect(out[3]).toBeCloseTo(50, 10);
    expect(out[4]).toBe(false);
    expect(out[6]).toBeCloseTo((0 * 32 + 3) * 0.95 / 255 + (1 * 32 + 3) * 0.05 / 255, 10);
    expect(out[7]).toBe(128);
    expect(out[8]).toEqual([0, 469]);
    expect(out[9]).toBeCloseTo((0 * 0.95 + 128 * 0.05) / 255 * 0.5, 10);
  });

  it('未知资产报错', () => {
    const program = parseProgram('func process() { let a = this.get("nope"); }');
    const obj = createObjectState(0);
    const env = { t: 0, duration: 100, vars: {}, particles: [], spawn: () => null, get: () => { throw new Error("unknown asset 'nope'"); } };
    runTopLevel(program, obj, env);
    expect(() => runProcessFrame(program, obj, env)).toThrow(/unknown asset/);
  });

  it('倍速决定内容本地时间：a.progress 与特征读数都按 (t − st) × speed 取', () => {
    const a = makeAudioAsset();
    // 时间轴 350ms、st=100、speed=2 → 内容位置 (350−100)×2 = 500ms
    const slow = parseProgram('let out = 0\nfunc process() { let a = this.get("bgm"); out = [a.progress, a.loud]; }');
    const obj = createObjectState(0);
    const env = { t: 350, duration: 5000, vars: {}, particles: [], spawn: () => null, get: () => audioValue(a, 350, true, 2) };
    runTopLevel(slow, obj, env);
    runProcessFrame(slow, obj, env);
    const out = obj.globals.get('out');
    expect(out[0]).toBeCloseTo(500, 10);
    expect(out[1]).toBeCloseTo(audioValueAt(a, 500).rms, 10);   // 与按内容位置直接查表一致

    // 缺省倍速 = 1：内容位置就是 t − st
    const obj2 = createObjectState(0);
    const env2 = { t: 350, duration: 5000, vars: {}, particles: [], spawn: () => null, get: () => audioValue(a, 350, true) };
    runTopLevel(slow, obj2, env2);
    runProcessFrame(slow, obj2, env2);
    expect(obj2.globals.get('out')[0]).toBeCloseTo(250, 10);
  });
});

describe('.pdraw / .pdrawc 音频序列化', () => {
  it('serializeAudioAsset/parseAudioAsset 序列化后再解析（各列结果完全相同）', () => {
    const a = makeAudioAsset();
    const rt = parseAudioAsset(serializeAudioAsset(a));
    expect(rt.id).toBe('aud1');
    expect(rt.fmt).toBe('ogg');
    expect(rt.st).toBe(100);
    expect(rt.durMs).toBe(4000);
    expect(rt.bpm).toBe(128);
    expect(rt.beats).toEqual([0, 469]);
    expect([...rt.rms]).toEqual([...a.rms]);
    expect([...rt.bands]).toEqual([...a.bands]);
  });

  it('播放属性进工程文件；旧工程缺字段时补缺省', () => {
    const rt = parseAudioAsset(serializeAudioAsset(makeAudioAsset()));
    expect(rt.vol).toBe(0.5);
    expect(rt.speed).toBe(2);
    expect(rt.pan).toBe(-1);
    expect(rt.fadeIn).toBe(200);
    expect(rt.fadeOut).toBe(400);

    const legacy = parseAudioAsset({ id: 'aud9', name: 'old', durMs: 100 });
    expect(legacy.vol).toBe(1);
    expect(legacy.speed).toBe(1);
    expect(legacy.pan).toBe(0);
    expect(legacy.fadeIn).toBe(0);
    expect(legacy.fadeOut).toBe(0);
  });

  it('exportProject v19 包含 audios + audioData', () => {
    state.particles = []; state.tracks = []; state.groups = {}; state.functions = [];
    state.textures = {}; state.groupUV = {}; state.groupSpinSpace = {}; state.groupRotSpace = {};
    state.cameras = []; state.texts = []; state.loop = false; state.key = null; state.tlEnabled = {};
    state.audios = [makeAudioAsset()];
    const obj = exportProject();
    expect(obj.v).toBe(19);
    expect(obj.audios).toHaveLength(1);
    expect(obj.audios[0].name).toBe('bgm');
    expect(obj.audioData.bgm).toMatch(/^AQIDBA==$/);
  });

  it('.pdrawc 编码后再解码', async () => {
    const key = await generateKeyPair();
    const st = {
      key, loop: false, textures: {},
      particles: [], groups: {}, groupUV: {}, groupSpinSpace: {}, groupRotSpace: {},
      functions: [], cameras: [], texts: [],
      audios: [makeAudioAsset()],
      tracks: [{ pr: 'vol', m: 'set', ids: ['a:aud1'], kf: [[0, 0.5, 3], [500, 1.25, 3]] }],
    };
    const unsigned = await encodePdrawcUnsigned(st, () => null);
    const decoded = await decodePdrawc(unsigned);
    expect(decoded.audios).toHaveLength(1);
    const a = decoded.audios[0];
    expect(a.id).toBe('aud1');
    expect(a.name).toBe('bgm');
    expect(a.fmt).toBe('ogg');
    expect(a.st).toBe(100);
    expect(a.durMs).toBe(4000);
    expect(a.hopCount).toBe(4);
    expect(a.bpm).toBeCloseTo(128, 5);
    expect(a.onsetMax).toBeCloseTo(0.5, 5);
    expect(a.beats).toEqual([0, 469]);
    expect([...a.data]).toEqual([1, 2, 3, 4]);
    expect([...a.rms]).toEqual([...makeAudioAsset().rms]);
    expect([...a.bands]).toEqual([...makeAudioAsset().bands]);
    // v18 播放属性 + 音频对象的属性轨道（引用 kind=5）
    expect(a.vol).toBeCloseTo(0.5, 5);
    expect(a.speed).toBeCloseTo(2, 5);
    expect(a.pan).toBeCloseTo(-1, 5);
    expect(a.fadeIn).toBe(200);
    expect(a.fadeOut).toBe(400);
    expect(decoded.tracks).toHaveLength(1);
    expect(decoded.tracks[0].pr).toBe('vol');
    expect(decoded.tracks[0].mode).toBe('set');
    expect(decoded.tracks[0].ids).toEqual([{ kind: 5, index: 0 }]);
    expect(decoded.tracks[0].kf.map(k => k[0])).toEqual([0, 500]);
  });

  it('PDRAWC_VERSION = 18（音频播放属性一版；播放端同步升级）', () => {
    expect(PDRAWC_VERSION).toBe(18);
  });
});