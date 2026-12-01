/* 撤销栈覆盖边界与连续编辑会话令牌。
 * 撤销留底必须覆盖贴图/音频/资产库（缺了它们 Ctrl+Z 无反应）；连续编辑用令牌防交错吞点、防放弃会话卡死 pushUndo。 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/objects/animation.js', () => ({ rebuildPoints: vi.fn() }));
vi.mock('../../src/ui/fx-panel.js', () => ({ updateLoopIndicator: vi.fn() }));
vi.mock('../../src/main.js', () => ({ refreshUndoViews: vi.fn() }));

import { state } from '../../src/state/constants.js';
import {
  snapshot, restore, pushUndo, beginContinuous, endContinuous, continuousDirty, undoStack,
} from '../../src/state/undo.js';

const blank = () => {
  state.particles = []; state.tracks = []; state.groups = {}; 
  state.textures = {}; state.groupUV = {}; state.groupSpinSpace = {}; state.groupRotSpace = {};
  state.cameras = []; state.texts = []; state.audios = []; state.tlEnabled = {};
  state.effects = []; state.timeline = { blocks: [] }; state.selectedEffectId = null;
  state.selected = new Set(); state.selectedGroup = null; 
  state.selectedCamera = null; state.selectedText = null; state.selectedAudio = null;
  state.activeCamera = null; state.expandedParticles = new Set(); state.expandedProps = new Set();
  state.key = null;
};

describe('撤销留底覆盖', () => {
  it('撤销可还原普通粒子与效果层各自的拖尾透明度', () => {
    blank();
    const renderOptions = { trailTicks: 12, trailStyle: { headColor: [0, 1, 0, 0.5] } };
    state.particles = [{ id: 'p', pos: [0, 0, 0], color: [1, 1, 1, 1], renderOptions }];
    state.effects = [{ id: 'fx', layers: [{ kind: 'script', renderOptions: structuredClone(renderOptions) }] }];
    const saved = snapshot();
    state.particles[0].renderOptions.trailStyle.headColor[3] = 0;
    state.effects[0].layers[0].renderOptions.trailStyle.headColor[3] = 1;
    restore(saved);
    expect(state.particles[0].renderOptions.trailStyle.headColor[3]).toBe(0.5);
    expect(state.effects[0].layers[0].renderOptions.trailStyle.headColor[3]).toBe(0.5);
  });

  it('贴图 / 音频 / 资产库 / 密钥都进留底，restore 原样还原', () => {
    blank();
    state.textures = { a: { name: 'a', width: 2, height: 2, data: new Uint8ClampedArray(16) } };
    state.audios = [{ id: 'aud1', name: 'x', fmt: 'wav', st: 0, durMs: 100, hopCount: 0, bpm: 120, beatOffsetMs: 0, onsetMax: 1, beats: [1, 2], rms: new Uint16Array(0), peak: new Uint16Array(0), centroid: new Uint16Array(0), onset: new Uint8Array(0), rolloff: new Uint8Array(0), bands: new Uint8Array(0), data: null }];
    state.assetLib = { v: 1, name: '库', author: '我', items: [{ id: 'x', version: '1.0.0', kind: 'object', name: 'X', obj: { type: 'points' } }] };
    state.key = { alg: 'Ed25519', private: 'p', public: 'u' };
    const snap = snapshot();

    delete state.textures.a;
    state.audios.length = 0;
    state.assetLib = { v: 1, name: '空', author: '', items: [] };
    state.key = null;
    restore(snap);

    expect(Object.keys(state.textures)).toEqual(['a']);
    expect(state.textures.a.width).toBe(2);
    expect(state.audios.length).toBe(1);
    expect(state.audios[0].beats).toEqual([1, 2]);
    expect(state.assetLib.name).toBe('库');
    expect(state.key.public).toBe('u');
  });

  it('贴图留底共享像素引用：结构进栈，像素字节不复制', () => {
    blank();
    const data = new Uint8ClampedArray(4);
    state.textures = { a: { name: 'a', width: 1, height: 1, data } };
    const snap = snapshot();
    expect(snap.textures.a.data).toBe(data);
  });
});

describe('连续编辑会话令牌', () => {
  it('同一个令牌 = 同一会话只推一次留底', () => {
    blank();
    undoStack.length = 0;
    let tok = beginContinuous();
    tok = beginContinuous(tok);
    expect(undoStack.length).toBe(1);
    endContinuous(tok);
    expect(continuousDirty).toBe(false);
  });

  it('交错结束不会吞掉对方的会话；放弃的会话不卡死后续 begin', () => {
    blank();
    undoStack.length = 0;
    const a = beginContinuous();
    const b = beginContinuous();
    endContinuous(a);
    expect(continuousDirty).toBe(true);
    endContinuous(b);
    expect(continuousDirty).toBe(false);

    // 放弃会话（没人 endContinuous）：下一次 beginContinuous 照常推新留底
    const before = undoStack.length;
    beginContinuous();
    beginContinuous();
    expect(undoStack.length).toBe(before + 2);
  });
});
