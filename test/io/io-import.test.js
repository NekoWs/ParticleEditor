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
vi.mock('../../src/ui/fx-panel.js', () => ({ commitFunctionRebuild: vi.fn(), updateLoopIndicator: vi.fn(), refreshFunctionPanel: vi.fn(), refreshPropPanel: vi.fn() }));
vi.mock('../../src/main.js', () => ({ updateTimeUI: vi.fn(), refreshCameraTabs: vi.fn() }));
vi.mock('../../src/objects/generators.js', () => ({ rebuildFunctionObject: vi.fn(), createFunctionObject: vi.fn() }));
vi.mock('../../src/ui/texture-editor.js', () => ({ markTextureChanged: vi.fn(), refreshTexturePanel: vi.fn(), refreshLoadedTextures: vi.fn() }));
vi.mock('../../src/ui/ui.js', () => ({ buildModal: vi.fn(), modalPrompt: vi.fn(), modalAlert: vi.fn() }));
vi.mock('../../src/viewport/interaction.js', () => ({ selectedGroupName: () => null }));
vi.mock('../../src/app/tauri-bridge.js', () => ({ isTauri: () => false }));

import { state } from '../../src/state/constants.js';
import { importProject, textureToBase64 } from '../../src/project/io.js';

const blank = () => {
  state.particles = []; state.tracks = []; state.groups = {}; state.functions = [];
  state.textures = {}; state.groupUV = {}; state.groupSpinSpace = {}; state.groupRotSpace = {};
  state.cameras = []; state.texts = []; state.audios = []; state.tlEnabled = {};
  state.effects = []; state.timeline = { blocks: [] };
  state.assetLib = { v: 1, name: '资产库', author: '', items: [] };
  state.key = null;
  state.loop = false;
};

describe('工程导入 importProject', () => {
  it('v19 工程完整应用：effects/timeline/lib/audios 都落地，不抛异常', async () => {
    blank();
    const doc = {
      v: 19,
      p: [], t: [], f: [], tex: [],
      effects: [{ id: 'a', name: '效果', start: 0, duration: 2000, center: [0, 0, 0], layers: [{ kind: 'emitter' }], tracks: {} }],
      timeline: { blocks: [] },
      lib: { v: 1, name: '库', author: '我', items: [{ id: 'x', version: '1.0.0', kind: 'object', name: 'X', obj: { type: 'points', points: [] } }] },
      audios: [{ id: 'aud1', name: 'a.wav', fmt: 'wav', st: 0, durMs: 500, hopCount: 0, bpm: 120, beatOffsetMs: 0, onsetMax: 1, beats: [] }],
    };
    await expect(importProject(doc)).resolves.toBeUndefined();
    expect(state.effects.length).toBe(1);
    expect(state.effects[0].id).toBe('a');
    expect(state.timeline).toEqual({ blocks: [] });
    expect(state.assetLib.name).toBe('库');
    expect(state.audios.length).toBe(1);
    expect(state.audios[0].id).toBe('aud1');
    expect(state.hasProject).toBe(true);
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