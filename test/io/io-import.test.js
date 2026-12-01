/* 工程导入（importProject）与撤销记录覆盖的直接测试。
 * io.js 静态引入重 DOM 模块，按 io-roundtrip 的做法换成假实现，只留 io.js 的导入/序列化逻辑真跑。
 * 原因：以前「打开工程」这条路没有任何直接测试，skipped 的引用坏了也测不出来。 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/objects/animation.js', () => ({
  rebuildPoints: vi.fn(), rebuildPointsTime: vi.fn(), maxMs: vi.fn(() => 0),
}));
vi.mock('../../src/ui/object-tree.js', () => ({
  refreshParticleTree: vi.fn(), groupCentroidValue: () => [0, 0, 0], targetComponentValue: () => 0,
}));
vi.mock('../../src/state/undo.js', () => ({ pushUndo: vi.fn(), cloneVars: (v, k) => v }));
vi.mock('../../src/ui/fx-panel.js', () => ({ updateLoopIndicator: vi.fn(), refreshPropPanel: vi.fn() }));
vi.mock('../../src/main.js', () => ({ updateTimeUI: vi.fn(), refreshProjectPanels: vi.fn() }));
vi.mock('../../src/ui/texture-editor.js', () => ({ markTextureChanged: vi.fn(), refreshTexturePanel: vi.fn(), refreshLoadedTextures: vi.fn() }));
vi.mock('../../src/ui/ui.js', () => ({ buildModal: vi.fn(), modalPrompt: vi.fn(), modalAlert: vi.fn() }));
vi.mock('../../src/viewport/interaction.js', () => ({ selectedGroupName: () => null }));
vi.mock('../../src/app/tauri-bridge.js', () => ({
  isTauri: vi.fn(() => false), openProjectPicker: vi.fn(), saveFilePicker: vi.fn(), setLastPath: vi.fn(), lastPath: vi.fn(),
}));

import { state, setDirty } from '../../src/state/constants.js';
import { createProjectFromPreset, exportAnimation, exportEffectFile, exportProject, importProject, migrateLegacyFunctions, textureToBase64, loadFile, openFile, saveFileAs, confirmDiscardChanges } from '../../src/project/io.js';
import { buildModal, modalAlert } from '../../src/ui/ui.js';
import * as tauriBridge from '../../src/app/tauri-bridge.js';
import { compileEffectLayers } from '../../src/effects/effect-export.js';
import { packProject, unpackProject } from '../../src/project/project-file.js';
import { decodePdrawc } from '../../src/export/pdrawc.js';

const blank = () => {
  state.particles = []; state.tracks = []; state.groups = {}; 
  state.textures = {}; state.groupUV = {}; state.groupSpinSpace = {}; state.groupRotSpace = {};
  state.cameras = []; state.texts = []; state.audios = []; state.tlEnabled = {};
  state.effects = []; state.timeline = { blocks: [] };
  state.pointSets = [];
  state.meshes = [];
  state.assetLib = { v: 1, name: '资产库', author: '', items: [] };
  state.key = null;
  state.loop = false;
};

it('读取带 f[] 的 v19 工程时保留图集、种子、运动外观及共享轨道的其他对象', () => {
  const effects = [];
  const tracks = [
    { pr: 'pos.x', m: 'op', ids: ['f:old', 'p0'], kf: [[150, 1, -1]] },
    { pr: 'spin.y', m: 'set', ids: ['old'], kf: [[200, 90, 0]] },
    { pr: 'rot.z', m: 'set', ids: ['f:old'], kf: [[200, 45, 0]] },
  ];
  migrateLegacyFunctions([{ id: 'old', st: 100, seed: 7, center: [2, 0, 0], blend: 'additive',
    uv: { texture: 'atlas', uvStart: [4, 8], expr: { fps: 'this.index+1' } }, renderOptions: { trailTicks: 8 } }], effects, tracks);
  const fx = effects[0];
  expect(fx.layers[0]).toMatchObject({ seed: 7, blend: 'additive', renderOptions: { trailTicks: 8 },
    uv: { texture: 'atlas', uvStart: [4, 8], fpsExpr: 'this.index+1' }, tracks: { 'rot.y': { kf: [[100, 90, 0]] } } });
  expect(fx.tracks['center.x'].kf).toEqual([[50, 3, -1]]);
  expect(tracks.map(tr => tr.ids)).toEqual([['p0'], ['f:' + fx.id + ':0']]);
});

describe('打开与保存目标', () => {
  const file = (doc, name = 'picked.pdraw') => ({ name, text: async () => JSON.stringify(doc) });
  it('欢迎页光束建工程、保存重开与两种播放导出均带线段贴图，移除 UV 后导出纯色', async () => {
    blank();
    const loop = document.createElement('input');
    loop.id = 'tl-loop';
    document.body.appendChild(loop);
    const writes = [];
    tauriBridge.isTauri.mockReturnValue(true);
    tauriBridge.saveFilePicker.mockImplementation(async (name, _ext, bytes) => { writes.push(bytes); return name; });
    let canvas;
    const previousBitmap = globalThis.createImageBitmap;
    try {
      await createProjectFromPreset('beam', 'beam-project');
      const name = state.effects[0].layers[0].uv.texture;
      const tex = state.textures[name];
      const png = textureToBase64(tex);
      expect(await saveFileAs()).toBe(true);
      const { doc, audio } = unpackProject(writes.pop());
      expect(doc.texData[name]).toBe(png);
      globalThis.createImageBitmap = vi.fn(async (blob) => {
        expect(Buffer.from(await blob.arrayBuffer()).toString('base64')).toBe(png);
        return { width: 16, height: 16, close() {} };
      });
      const originalCreate = document.createElement.bind(document);
      canvas = vi.spyOn(document, 'createElement').mockImplementation(tag => tag === 'canvas'
        ? { getContext: () => ({ drawImage() {}, getImageData: () => ({ data: tex.data }) }) }
        : originalCreate(tag));
      blank();
      await importProject(doc, audio);
      const fx = state.effects[0];
      expect(fx.layers[0].uv.texture).toBe(name);
      for (const texture of [name, null]) {
        fx.layers[0].uv.texture = texture;
        await exportAnimation();
        expect((await exportEffectFile(fx.id)).ok).toBe(true);
        expect(writes).toHaveLength(2);
        for (const bytes of writes.splice(0)) {
          const playback = await decodePdrawc(bytes);
          const uv = playback.functions[0].uv;
          if (texture) {
            const embedded = playback.textures[uv.textureIndex];
            expect(embedded.name).toBe(texture);
            expect(Buffer.from(embedded.png).toString('base64')).toBe(png);
          } else expect(uv).toBeNull();
        }
      }
    } finally {
      canvas?.mockRestore();
      if (previousBitmap) globalThis.createImageBitmap = previousBitmap;
      else delete globalThis.createImageBitmap;
      tauriBridge.isTauri.mockReturnValue(false);
      tauriBridge.saveFilePicker.mockReset();
    }
  });
  it('取消保存并打开后保留脏工程；另存为关闭失败时不切换到半写入文件', async () => {
    blank();
    state.fileHandle = null;
    setDirty(true);
    buildModal.mockResolvedValueOnce('save');
    window.showSaveFilePicker = vi.fn().mockRejectedValueOnce(new DOMException('cancel', 'AbortError'));
    try {
      expect(await confirmDiscardChanges('打开')).toBe('cancel');
      expect(state.dirty).toBe(true);
      const old = { name: 'old.pdraw' };
      state.fileHandle = old;
      const close = vi.fn().mockRejectedValue(new Error('disk full'));
      const abort = vi.fn();
      const next = { createWritable: async () => ({ write: vi.fn(), close, abort }) };
      window.showSaveFilePicker.mockResolvedValue(next);
      expect(await saveFileAs()).toBe(false);
      expect(modalAlert).toHaveBeenCalledWith(expect.any(String), 'disk full');
      expect(abort).toHaveBeenCalled();
      expect(state.fileHandle).toBe(old);
      expect(state.dirty).toBe(true);
      close.mockResolvedValueOnce(undefined);
      expect(await saveFileAs()).toBe(true);
      expect(state.fileHandle).toBe(next);
      expect(state.dirty).toBe(false);
    } finally { delete window.showSaveFilePicker; }
  });

  it('写入期间的新编辑继续标为未保存', async () => {
    blank();
    setDirty(true);
    const handle = { createWritable: async () => ({ write: () => setDirty(true), close: vi.fn() }) };
    window.showSaveFilePicker = async () => handle;
    try {
      expect(await saveFileAs()).toBe(false);
      expect(state.fileHandle).toBe(handle);
      expect(state.dirty).toBe(true);
    } finally { delete window.showSaveFilePicker; }
  });

  it('两个文件先后打开时，较慢的首次读取不会抢回工程或保存句柄', async () => {
    blank();
    let finishRead;
    const slow = { name: 'slow.pdraw', text: () => new Promise(resolve => { finishRead = resolve; }) };
    const loading = loadFile(slow, { handle: { name: slow.name } });
    const handle = { name: 'new.pdraw' };
    expect(await loadFile(file({ v: 19 }, handle.name), { handle })).toBe(true);
    finishRead(JSON.stringify({ v: 19, p: [{ id: 'old' }] }));
    expect(await loading).toBe(false);
    expect(state.name).toBe('new');
    expect(state.particles).toEqual([]);
    expect(state.fileHandle).toBe(handle);
  });

  it('选择器或拖放打开失败时保留原句柄与工程内容，成功拖放后清除旧覆盖目标', async () => {
    blank();
    const old = { name: 'old.pdraw' };
    state.fileHandle = old;
    state.particles = [{ id: 'original' }];
    setDirty(false);
    const invalid = file({ v: 19, p: [{ id: 'incoming' }], g: { bad: 4 } });
    const handle = { getFile: async () => invalid };
    window.showOpenFilePicker = async () => [handle];
    try {
      expect(await openFile()).toBe(false);
      expect(state.particles.map(p => p.id)).toEqual(['original']);
      expect(state.fileHandle).toBe(old);
      expect(await loadFile(invalid)).toBe(false);
      expect(state.fileHandle).toBe(old);
      handle.getFile = async () => file({ v: 19 });
      expect(await openFile()).toBe(true);
      expect(state.fileHandle).toBe(handle);
      expect(await loadFile(file({ v: 19 }))).toBe(true);
      expect(state.fileHandle).toBeNull();
    } finally { delete window.showOpenFilePicker; }
  });

  it('Tauri 取消另存为留在原工程，成功读取后才记录原生路径', async () => {
    blank();
    tauriBridge.isTauri.mockReturnValue(true);
    tauriBridge.setLastPath.mockClear();
    const picked = v => ({ name: 'x.pdraw', path: 'folder/x.pdraw', bytes: new TextEncoder().encode(JSON.stringify({ v })) });
    try {
      setDirty(true);
      buildModal.mockResolvedValueOnce('save');
      tauriBridge.saveFilePicker.mockResolvedValueOnce(null);
      expect(await confirmDiscardChanges('关闭')).toBe('cancel');
      setDirty(false);
      tauriBridge.openProjectPicker.mockResolvedValueOnce(picked(18)).mockResolvedValueOnce(picked(19));
      expect(await openFile()).toBe(false);
      expect(tauriBridge.setLastPath).not.toHaveBeenCalled();
      expect(await openFile()).toBe(true);
      expect(tauriBridge.setLastPath).toHaveBeenLastCalledWith('folder/x.pdraw');
      expect(await loadFile(file({ v: 19 }))).toBe(true);
      expect(tauriBridge.setLastPath).toHaveBeenLastCalledWith(null);
    } finally { tauriBridge.isTauri.mockReturnValue(false); }
  });
});

describe('工程导入 importProject', () => {
  it('旧变量轨道在延迟入场前的帧经迁移与导出仍保留原时刻和缓动', async () => {
    blank();
    await importProject({ v: 19, f: [{ id: 'old', st: 500, duration: 2000, source: 'func setup() {}',
      vars: { size: { b: 2, kf: [[0, 1, 0], [900, 3, -1]] } } }] });
    const effect = state.effects[0];
    expect(effect.layers[0].tracks['vars.size'].kf).toEqual([[-500, 1, 0], [400, 3, -1]]);
    expect(compileEffectLayers(effect).functions[0].vars.size).toEqual({ base: 2, kf: [[0, 1, 0], [900, 3, -1]] });
  });

  it('有序点集与层内快照随 ZIP 工程保存，旧工程打开后清空点集，坏坐标不替换工程', async () => {
    blank();
    const source = { name: '起点', points: [[3, 0, 0], [0.125, -2, 4]] };
    const target = { name: '终点', points: [[1, 2, 3]] };
    const formation = { target, options: { ticks: 12, allocation: 'index' } };
    const meshes = [{ id: 'm1', name: '旧网格', data: 'AAA' }];
    await importProject({ v: 19, pointSets: [source, target], meshes, effects: [{ layers: [{
      kind: 'emitter', placement: { type: 'pointset', pointSet: source }, formation,
    }] }] });
    const saved = unpackProject(packProject(exportProject(), []));
    await importProject({ v: 19 });
    expect(state.pointSets).toEqual([]);
    expect(state.meshes).toEqual([]);
    await importProject(saved.doc, saved.audio);
    expect(state.meshes).toEqual(meshes);
    expect(state.pointSets).toEqual([source, target]);
    expect(state.effects[0].layers[0].placement.pointSet).toEqual(source);
    expect(state.effects[0].layers[0].formation).toEqual(formation);
    await expect(importProject({ v: 19, pointSets: [{ name: '坏点', points: [[1, 2, null]] }] })).rejects.toThrow();
    expect(state.pointSets).toEqual([source, target]);
  });

  it('低于每秒一格的普通粒子及速度关键帧在存盘后保持原值', async () => {
    blank();
    const vel = [0.000125, -0.000000625, 0];
    const kf = [[0, 0.0000925, 3], [1000, 0.0000822, 3]];
    await importProject({ v: 19, p: [{ id: 'slow', vel }], t: [{ pr: 'vel.x', ids: ['slow'], kf }] });
    const saved = unpackProject(packProject(exportProject(), []));
    await importProject(saved.doc, saved.audio);
    expect(state.particles[0].vel).toEqual(vel);
    expect(state.tracks[0].kf.map(k => k[1])).toEqual(kf.map(k => k[1]));
  });

  it('带网格排布的 v19 工程打开即可预览，再存盘仍保留原网格', async () => {
    blank();
    const mesh = { id: 'm1', name: '三角形', data: { count: 3, min: [1, 2, 3], scale: 1,
      q: [0, 0, 0, 1, 0, 0, 0, 1, 0], idx: [0, 1, 2] } };
    await importProject({ v: 19, meshes: [mesh], effects: [{ layers: [{ kind: 'emitter',
      placement: { type: 'mesh', params: { meshId: mesh.id, mode: 'vertex', count: 3 } } }] }] });
    const [fx] = state.effects;
    expect(fx.layers[0].placement.pointSet.points).toEqual([[1,2,3], [2,2,3], [1,3,3]]);
    expect(compileEffectLayers(fx).issues).toEqual([]);
    expect(exportProject().meshes).toEqual([mesh]);
  });

  it('工程存盘再打开保留粒子与两类层的外观，关闭速度对齐后仍能继续调原来的强度', async () => {
    blank();
    const renderOptions = { alignVelocity: false, stretch: 1.75, softFade: 0.5, trailTicks: 0, trailSides: 6,
      trailStyle: { lingerTicks: 30, tailWidth: 0.35, headWidth: 2.5, tailColor: [0.2, 0.3, 0.4, 0.25], headColor: null } };
    await importProject({ v: 19, p: [{ id: 'p1', renderOptions }, { id: 'p2' }], effects: [{
      id: 'fx1', layers: [{ kind: 'emitter', renderOptions }, { kind: 'script', renderOptions }],
    }] });
    const { doc, audio } = unpackProject(packProject(exportProject(), []));
    blank();
    await importProject(doc, audio);
    expect(state.particles[0].renderOptions).toEqual(renderOptions);
    expect(state.particles[1].renderOptions).toBeUndefined();
    expect(state.effects[0].layers.map(layer => layer.renderOptions)).toEqual([renderOptions, renderOptions]);
    state.particles[0].renderOptions.stretch = 2;
    expect(doc.p[0].renderOptions.stretch).toBe(1.75);
    state.particles[0].renderOptions.trailStyle.tailColor[0] = 1;
    state.effects[0].layers[0].renderOptions.trailStyle.tailColor[1] = 0;
    expect(doc.p[0].renderOptions.trailStyle.tailColor).toEqual(renderOptions.trailStyle.tailColor);
    expect(doc.effects[0].layers[0].renderOptions.trailStyle.tailColor).toEqual(renderOptions.trailStyle.tailColor);
    expect(state.effects[0].layers[1].renderOptions.trailStyle.tailColor).toEqual(renderOptions.trailStyle.tailColor);
  });

  it('独立粒子的非法截面边数在替换当前工程前报错', async () => {
    blank();
    state.particles = [{ id: 'original' }];
    await expect(importProject({ v: 19, p: [{ renderOptions: { trailSides: 2 } }] })).rejects.toThrow('p[0].renderOptions');
    expect(state.particles).toEqual([{ id: 'original' }]);
  });

  it.each([
    ['script', { headColor: [0, 0, 1, 1.1] }], ['emitter', { lingerTicks: 0.5 }],
    ['script', { tailWidth: 9 }], ['emitter', { tailColour: [1, 1, 1, 1] }],
  ])('拒绝 %s 层的无效拖尾样式并保留当前工程', async (kind, trailStyle) => {
    blank();
    state.particles = [{ id: 'original' }];
    const renderOptions = { trailTicks: 0, trailStyle };
    await expect(importProject({ v: 19, effects: [{ layers: [{ kind, renderOptions }] }] }))
      .rejects.toThrow('effects[0].layers[0].renderOptions');
    expect(state.particles).toEqual([{ id: 'original' }]);
  });

  it('v19 工程完整应用：effects/timeline/lib/audios 都落地，不抛异常', async () => {
    blank();
    const doc = {
      v: 19,
      p: [], f: [], tex: [],
      effects: [{ id: 'a', name: '效果', start: 0, duration: 2000, center: [0, 0, 0], layers: [{ kind: 'emitter' }], tracks: {} }],
      timeline: { blocks: [] },
      lib: { v: 1, name: '库', author: '我', items: [{ id: 'x', version: '1.0.0', kind: 'object', name: 'X', obj: { type: 'points', points: [] } }] },
      audios: [{
        id: 'aud1', name: 'a.wav', fmt: 'wav', st: 0, durMs: 500, hopCount: 0, bpm: 120, beatOffsetMs: 0, onsetMax: 1, beats: [],
        vol: 0.5, speed: 2, pan: -1, fadeIn: 120, fadeOut: 240,
      }],
      t: [{ pr: 'vol', m: 'set', ids: ['a:aud1'], kf: [[0, 0.5, 3], [300, 0.8, 3]] }],
    };
    await expect(importProject(doc)).resolves.toBeUndefined();
    expect(state.effects.length).toBe(1);
    expect(state.effects[0].id).toBe('a');
    expect(state.timeline).toEqual({ blocks: [] });
    expect(state.assetLib.name).toBe('库');
    expect(state.audios.length).toBe(1);
    expect(state.audios[0].id).toBe('aud1');
    // 音频对象的播放属性与它的属性轨道（属主 'a:<id>'）都要落地
    expect(state.audios[0].vol).toBe(0.5);
    expect(state.audios[0].speed).toBe(2);
    expect(state.audios[0].pan).toBe(-1);
    expect(state.audios[0].fadeIn).toBe(120);
    expect(state.audios[0].fadeOut).toBe(240);
    // 效果线自己会建轨道，所以按属性找音频轨道
    const volTr = state.tracks.find(tr => tr.pr === 'vol');
    expect(volTr).toBeTruthy();
    expect(volTr.ids).toEqual(['a:aud1']);
    expect(volTr.kf.map(k => k[0])).toEqual([0, 300]);
    expect(state.hasProject).toBe(true);
  });

  it('旧音频数据（没有播放属性字段）导入后补缺省值', async () => {
    blank();
    const doc = {
      v: 19, p: [], t: [], f: [], tex: [],
      effects: [], timeline: { blocks: [] },
      audios: [{ id: 'aud1', name: 'old.wav', fmt: 'wav', st: 0, durMs: 500, hopCount: 0, bpm: 0, beatOffsetMs: 0, onsetMax: 1, beats: [] }],
    };
    await importProject(doc);
    expect(state.audios[0].vol).toBe(1);
    expect(state.audios[0].speed).toBe(1);
    expect(state.audios[0].pan).toBe(0);
    expect(state.audios[0].fadeIn).toBe(0);
    expect(state.audios[0].fadeOut).toBe(0);
  });

  it('旧版工程在闸门处被拒（不会留下半成品状态）', async () => {
    blank();
    await expect(importProject({ v: 18, p: [], effects: [] })).rejects.toThrow(/版本/);
  });

  it('贴图 → base64 PNG：同样的输入给同样的结果（encodePNG，两次输出逐字节相同）', () => {
    const data = new Uint8ClampedArray(2 * 2 * 4);
    for (let i = 0; i < data.length; i++) data[i] = (i * 37) % 256;
    data[3] = 255;
    const a = textureToBase64({ width: 2, height: 2, data });
    const b = textureToBase64({ width: 2, height: 2, data });
    expect(a).toBe(b);
    expect(a.startsWith('iVBORw0KGgo')).toBe(true);
  });
});
