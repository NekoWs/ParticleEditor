/* 分量级编辑：关键帧写入（建轨/打帧/删除）与粒子/组增删改。
   animation.js 只桩掉 rebuildPoints/maxMs，求值与轨道索引（animation-eval）保持真实。 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// 可控的树状质心返回值（edit.js 的组/文字对象分支依赖它们）
const tree = vi.hoisted(() => ({
  centroid: [0, 0, 0],
  ownerCentroid: [0, 0, 0],
  currentCentroid: [0, 0, 0],
}));

vi.mock('../../src/objects/animation.js', async () => {
  const real = await import('../../src/objects/animation-eval.js');
  return { ...real, rebuildPoints: vi.fn(), maxMs: vi.fn(() => 0) };
});
vi.mock('../../src/viewport/interaction.js', () => ({
  // 真实 Rodrigues 旋转（animation-eval 的求值路径会用到）
  rotateVector(v, axis, angle) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const dot = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2];
    return [
      v[0] * c + (axis[1] * v[2] - axis[2] * v[1]) * s + axis[0] * dot * (1 - c),
      v[1] * c + (axis[2] * v[0] - axis[0] * v[2]) * s + axis[1] * dot * (1 - c),
      v[2] * c + (axis[0] * v[1] - axis[1] * v[0]) * s + axis[2] * dot * (1 - c),
    ];
  },
  selectedGroupName: () => null,
}));
vi.mock('../../src/ui/object-tree.js', () => ({
  groupCentroidValue: vi.fn(() => tree.centroid),
  ownerCentroidValue: vi.fn(() => tree.ownerCentroid),
  ownerCurrentCentroid: vi.fn(() => tree.currentCentroid),
}));
vi.mock('../../src/state/undo.js', () => ({ pushUndo: vi.fn() }));

import { state, nextGroupName } from '../../src/state/constants.js';
import { buildParticleIndex, buildTrackIndex, buildGroupIndex, findTrackByPr } from '../../src/objects/animation.js';
import { pushUndo } from '../../src/state/undo.js';
import {
  applyBaseValue, upsertKeyframe, defaultTrackMode, ensureTrack,
  addComponentKeyframe, editComponentBase, editValueAtPlayheadInner, keyframeForEdit, baseValueFor,
  removeKeyframe, removePropTracks, propHasKeyframes,
  addParticle, autoGroup, removeGroupAndTracks,
  renameParticle, renameGroup, moveParticlesToGroup, removeParticlesFromGroups,
} from '../../src/objects/edit.js';

// rebuildPoints 被桩掉后手动重建索引，模拟正常编辑流程里的缓存失效
const reindex = () => { buildParticleIndex(); buildTrackIndex(); buildGroupIndex(); };

beforeEach(() => {
  state.particles = [];
  state.tracks = [];
  state.groups = {};
  state.groupUV = {};
  state.groupSpinSpace = {};
  state.groupRotSpace = {};
  state.tlEnabled = {};
  state.functions = [];
  state.cameras = [];
  state.texts = [];
  state.audios = [];
  state.selected = new Set();
  state.selectedGroup = null;
  state.selectedFunction = null;
  state.selectedText = null;
  state.selectedCamera = null;
  state.expandedParticles = new Set();
  state.expandedProps = new Set();
  state.time = 0;
  state.defaultEasing = 3;
  tree.centroid = [0, 0, 0];
  tree.ownerCentroid = [0, 0, 0];
  tree.currentCentroid = [0, 0, 0];
  reindex();
  vi.clearAllMocks();
});

describe('applyBaseValue', () => {
  it('pos/col/vel 按分量写入', () => {
    const p = {};
    applyBaseValue(p, 'pos', [1, 2, 3]);
    applyBaseValue(p, 'col', [0.1, 0.2, 0.3, 0.4]);
    applyBaseValue(p, 'vel', [4, 5, 6]);
    expect(p.pos).toEqual([1, 2, 3]);
    expect(p.color).toEqual([0.1, 0.2, 0.3, 0.4]);
    expect(p.vel).toEqual([4, 5, 6]);
  });

  it('scl 写 scale 且无 Z 分量', () => {
    const p = {};
    applyBaseValue(p, 'scl', [2, 3]);
    expect(p.scale).toEqual([2, 3, 1]);
  });
});

describe('upsertKeyframe', () => {
  it('新帧插入并按时刻排序', () => {
    const kf = [];
    upsertKeyframe(kf, 300, 'a', 3);
    upsertKeyframe(kf, 100, 'b', 3);
    upsertKeyframe(kf, 200, 'c', 3);
    expect(kf.map(k => k[0])).toEqual([100, 200, 300]);
  });

  it('同一时刻覆盖值并保留原缓动', () => {
    const kf = [];
    upsertKeyframe(kf, 200, 1, 7);
    const k = upsertKeyframe(kf, 200, 9, 0);
    expect(kf.length).toBe(1);
    expect(k).toEqual([200, 9, 7]);
  });
});

describe('defaultTrackMode', () => {
  it('组/文字/函数对象的 pos 为 op，其余全为 set', () => {
    expect(defaultTrackMode('g:g1', 'pos')).toBe('op');
    expect(defaultTrackMode('t:txt1', 'pos')).toBe('op');
    expect(defaultTrackMode('f:fx0', 'pos')).toBe('op');
    expect(defaultTrackMode('g:g1', 'scl')).toBe('set');
    expect(defaultTrackMode('t:txt1', 'rot')).toBe('set');
    expect(defaultTrackMode('f:fx0', 'scl')).toBe('set');
    expect(defaultTrackMode('p0', 'pos')).toBe('set');
    expect(defaultTrackMode('c:cam1', 'pos')).toBe('set');
  });
});

describe('ensureTrack', () => {
  it('新轨道含 kf0 基线（set 模式基线取当前基础值）', () => {
    const p = addParticle({ pos: [1, 2, 3] });
    const tr = ensureTrack(p.id, 'pos', 'x', 'set');
    expect(tr).toMatchObject({ pr: 'pos.x', m: 'set', ids: [p.id], kf: [[0, 1, 3]] });
    expect(state.tracks).toContain(tr);
  });

  it('op 模式基线恒为 0', () => {
    const tr = ensureTrack('g:g1', 'pos', 'x', 'op');
    expect(tr).toMatchObject({ pr: 'pos.x', m: 'op', ids: ['g:g1'], kf: [[0, 0, 3]] });
  });

  it('已有轨道改为新 mode，不重复建轨', () => {
    ensureTrack('p0', 'pos', 'x', 'set');
    reindex();
    const tr2 = ensureTrack('p0', 'pos', 'x', 'op');
    expect(tr2.m).toBe('op');
    expect(state.tracks.length).toBe(1);
  });
});

describe('keyframeForEdit', () => {
  const kf = [[0, 1, 3], [500, 2, 3], [900, 3, 3]];

  it('取播放头之前（含同时刻）的最后一帧', () => {
    expect(keyframeForEdit(kf, 0)).toBe(kf[0]);
    expect(keyframeForEdit(kf, 300)).toBe(kf[0]);
    expect(keyframeForEdit(kf, 500)).toBe(kf[1]);
    expect(keyframeForEdit(kf, 899)).toBe(kf[1]);
    expect(keyframeForEdit(kf, 5000)).toBe(kf[2]);
  });

  it('播放头在第一帧之前 → 改第一帧；空数组返回 null', () => {
    expect(keyframeForEdit([[200, 5, 3], [400, 6, 3]], 50)[0]).toBe(200);
    expect(keyframeForEdit([], 100)).toBeNull();
    expect(keyframeForEdit(null, 100)).toBeNull();
  });
});

describe('addComponentKeyframe', () => {
  it('0t 也能建帧（过渡起点）', () => {
    const p = addParticle({ pos: [1, 2, 3] });
    state.time = 0;
    expect(addComponentKeyframe(p.id, 'pos', 'x')).toBe(true);
    reindex();
    const tr = findTrackByPr('pos.x', p.id);
    expect(tr.kf).toEqual([[0, 1, 3]]);
    expect(pushUndo).toHaveBeenCalledTimes(1);
  });

  it('t>0 建帧：set 模式存当前求值', () => {
    const p = addParticle({ pos: [1, 2, 3] });
    state.time = 500;
    expect(addComponentKeyframe(p.id, 'pos', 'x')).toBe(true);
    reindex();
    const tr = findTrackByPr('pos.x', p.id);
    expect(tr.m).toBe('set');
    expect(tr.kf).toEqual([[0, 1, 3], [500, 1, 3]]);
    expect(pushUndo).toHaveBeenCalledTimes(1);
  });

  it('op 轨道存差值（当前值 − 基础值）', () => {
    state.groups.g1 = [];
    tree.centroid = [2, 0, 0];
    state.tracks.push({ pr: 'pos.x', m: 'op', ids: ['g:g1'], kf: [[0, 0, 3], [500, 4, 3]] });
    reindex();
    state.time = 500;
    expect(addComponentKeyframe('g:g1', 'pos', 'x')).toBe(true);
    const tr = findTrackByPr('pos.x', 'g:g1');
    // 当前值 = 2 + 4 = 6，存 6 − 2 = 4
    expect(tr.kf[1]).toEqual([500, 4, 3]);
  });
});

describe('editComponentBase', () => {
  it('普通粒子：pos/col/vel/scl 写基础存储，rot 写 kf0', () => {
    const p = addParticle({ pos: [1, 2, 3], color: [0.1, 0.2, 0.3, 0.4], vel: [0, 0, 0], scale: [1, 1, 1] });
    editComponentBase(p.id, 'pos', 'x', 9);
    editComponentBase(p.id, 'col', 'g', 0.8);
    editComponentBase(p.id, 'vel', 'z', -2);
    editComponentBase(p.id, 'scl', 'x', 3);
    expect(p.pos).toEqual([9, 2, 3]);
    expect(p.color).toEqual([0.1, 0.8, 0.3, 0.4]);
    expect(p.vel).toEqual([0, 0, -2]);
    expect(p.scale).toEqual([3, 1, 1]);

    editComponentBase(p.id, 'rot', 'x', 30);
    reindex();
    const tr = findTrackByPr('rot.x', p.id);
    expect(tr).toMatchObject({ pr: 'rot.x', m: 'set', kf: [[0, 30, 3]] });
  });

  it('派生粒子基础属性只读', () => {
    const d = addParticle({ id: 'pD', fx: 'fx0', pos: [1, 2, 3] });
    editComponentBase(d.id, 'pos', 'x', 9);
    expect(d.pos).toEqual([1, 2, 3]);
  });

  it('组 pos：按当前质心平移全部成员', () => {
    const a = addParticle({ id: 'p0', pos: [1, 2, 3] });
    const b = addParticle({ id: 'p1', pos: [5, 6, 7] });
    state.groups.g1 = ['p0', 'p1'];
    tree.currentCentroid = [2, 0, 0];
    reindex();
    editComponentBase('g:g1', 'pos', 'x', 10);
    expect(a.pos[0]).toBe(9);  // 1 + (10 − 2)
    expect(b.pos[0]).toBe(13); // 5 + (10 − 2)
  });

  it('组 col/vel：写全部成员并同步 kf0', () => {
    const a = addParticle({ id: 'p0', color: [1, 1, 1, 1] });
    state.groups.g1 = ['p0'];
    state.tracks.push({ pr: 'col.r', m: 'set', ids: ['g:g1'], kf: [[0, 0, 3]] });
    reindex();
    editComponentBase('g:g1', 'col', 'r', 0.5);
    editComponentBase('g:g1', 'vel', 'y', 4);
    expect(a.color[0]).toBe(0.5);
    expect(a.vel).toEqual([0, 4, 0]);
    expect(findTrackByPr('col.r', 'g:g1').kf[0][1]).toBe(0.5);
  });

  it('文字对象 pos：按当前质心平移成员', () => {
    const a = addParticle({ id: 'p0', pos: [1, 1, 1] });
    state.texts = [{ id: 'txt1', chars: [{ particles: ['p0'] }] }];
    tree.currentCentroid = [0, 0, 0];
    reindex();
    editComponentBase('t:txt1', 'pos', 'y', 6);
    expect(a.pos).toEqual([1, 7, 1]);
  });

  it('函数对象 pos：写 center；有 op 轨道时减当前增量', () => {
    state.functions = [{ id: 'fx0', center: [3, 3, 3] }];
    reindex();
    editComponentBase('f:fx0', 'pos', 'x', 9);
    expect(state.functions[0].center).toEqual([9, 3, 3]);

    state.tracks.push({ pr: 'pos.x', m: 'op', ids: ['f:fx0'], kf: [[0, 0, 3], [500, 5, 3]] });
    state.time = 500;
    reindex();
    editComponentBase('f:fx0', 'pos', 'x', 9);
    expect(state.functions[0].center).toEqual([4, 3, 3]); // 9 − 5
  });

  it('函数对象 scl：无基础存储走 kf0', () => {
    state.functions = [{ id: 'fx0', center: [0, 0, 0] }];
    reindex();
    editComponentBase('f:fx0', 'scl', 'x', 2);
    reindex();
    expect(findTrackByPr('scl.x', 'f:fx0').kf[0][1]).toBe(2);
  });

  it('摄像机：pos/target/fov 写基础存储，rot 走 kf0', () => {
    state.cameras = [{ id: 'cam1', pos: [1, 2, 3], target: [4, 5, 6], fov: 70 }];
    editComponentBase('c:cam1', 'pos', 'z', 9);
    editComponentBase('c:cam1', 'target', 'x', 8);
    editComponentBase('c:cam1', 'fov', null, 55);
    expect(state.cameras[0].pos).toEqual([1, 2, 9]);
    expect(state.cameras[0].target).toEqual([8, 5, 6]);
    expect(state.cameras[0].fov).toBe(55);

    editComponentBase('c:cam1', 'rot', 'x', 30);
    reindex();
    expect(findTrackByPr('rot.x', 'c:cam1').kf[0][1]).toBe(30);
  });

  it('音频对象：属性写回资产基础值并钳制，同时同步已有 set 轨 kf0', () => {
    state.audios = [{ id: 'aud1', name: 'bgm', vol: 1, speed: 1, pan: 0, fadeIn: 0, fadeOut: 0 }];
    state.tracks.push({ pr: 'vol', m: 'set', ids: ['a:aud1'], kf: [[0, 1, 3]] });
    reindex();
    editComponentBase('a:aud1', 'vol', '', 0.4);
    expect(state.audios[0].vol).toBe(0.4);
    expect(findTrackByPr('vol', 'a:aud1').kf[0][1]).toBe(0.4);

    editComponentBase('a:aud1', 'speed', '', 99);   // 越界 → 夹到上限
    expect(state.audios[0].speed).toBe(4);
    editComponentBase('a:aud1', 'pan', '', -5);
    expect(state.audios[0].pan).toBe(-1);
    editComponentBase('a:aud1', 'fadeIn', '', 250);
    expect(state.audios[0].fadeIn).toBe(250);

    editComponentBase('a:aud1', 'loud', '', 1);     // 不是可编辑的音频属性：不写
    editComponentBase('a:nope', 'vol', '', 1);      // 不存在的对象不炸
    expect(state.audios[0].vol).toBe(0.4);
  });

  it('音频对象：轨道键就是属性名（标量），基础值取资产字段', () => {
    state.audios = [{ id: 'aud1', name: 'bgm', vol: 0.5, speed: 2, pan: 0, fadeIn: 0, fadeOut: 0 }];
    reindex();
    expect(baseValueFor('a:aud1', 'vol', '')).toBe(0.5);
    expect(baseValueFor('a:aud1', 'speed', '')).toBe(2);
    expect(baseValueFor('a:aud1', 'fadeOut', '')).toBe(0);

    state.time = 500;
    expect(addComponentKeyframe('a:aud1', 'vol', '')).toBe(true);
    reindex();
    const tr = findTrackByPr('vol', 'a:aud1');
    expect(tr.m).toBe('set');
    expect(tr.kf).toEqual([[0, 0.5, 3], [500, 0.5, 3]]);

    // 有关系帧后改值落在“播放头之前的那一帧”，基础值同步到 0t 帧
    editValueAtPlayheadInner('a:aud1', 'vol', '', 1.5, 500);
    expect(tr.kf[1][1]).toBe(1.5);
    editValueAtPlayheadInner('a:aud1', 'vol', '', 0.25, 0);
    expect(tr.kf[0][1]).toBe(0.25);
    expect(state.audios[0].vol).toBe(0.25);

    expect(propHasKeyframes('a:aud1', 'vol')).toBe(true);
    expect(propHasKeyframes('a:aud1', 'pan')).toBe(false);
    removePropTracks('a:aud1', 'vol');
    reindex();
    expect(findTrackByPr('vol', 'a:aud1')).toBeNull();
  });
});

describe('editValueAtPlayheadInner', () => {
  it('有关键帧：set 轨改播放头之前那一帧的值，op 轨存差值', () => {
    const p = addParticle({ id: 'p0', pos: [1, 2, 3] });
    state.tracks.push({ pr: 'pos.x', m: 'set', ids: ['p0'], kf: [[0, 1, 3], [500, 2, 3], [900, 3, 3]] });
    reindex();
    editValueAtPlayheadInner('p0', 'pos', 'x', 9, 700);   // 700 → 上一帧是 500
    expect(findTrackByPr('pos.x', 'p0').kf[1][1]).toBe(9);
    expect(findTrackByPr('pos.x', 'p0').kf[2][1]).toBe(3);
    expect(p.pos[0]).toBe(1);                              // 非 0t 帧不动基础值

    state.groups.g1 = [];
    tree.centroid = [2, 0, 0];
    state.tracks.push({ pr: 'pos.x', m: 'op', ids: ['g:g1'], kf: [[0, 0, 3], [500, 4, 3]] });
    reindex();
    editValueAtPlayheadInner('g:g1', 'pos', 'x', 10, 800);
    expect(findTrackByPr('pos.x', 'g:g1').kf[1][1]).toBe(8); // 10 − 2
  });

  it('绝不自动建帧：没有关键帧改基础值，有关键帧也不新增帧', () => {
    const p = addParticle({ id: 'p0', pos: [1, 2, 3] });
    state.tracks.push({ pr: 'pos.x', m: 'set', ids: ['p0'], kf: [[0, 1, 3], [500, 2, 3]] });
    reindex();
    editValueAtPlayheadInner('p0', 'pos', 'y', 7, 500);    // pos.y 无帧 → 基础值
    expect(p.pos).toEqual([1, 7, 3]);
    editValueAtPlayheadInner('p0', 'pos', 'x', 8, 300);    // 有关键帧 → 改 0t 那一帧
    expect(findTrackByPr('pos.x', 'p0').kf.length).toBe(2);
    expect(findTrackByPr('pos.x', 'p0').kf[0][1]).toBe(8);
    expect(findTrackByPr('pos.y', 'p0')).toBeNull();       // 不因编辑新建轨道
  });

  it('播放头在第一帧之前 → 改第一帧', () => {
    const p = addParticle({ id: 'p0', pos: [1, 2, 3] });
    state.tracks.push({ pr: 'pos.x', m: 'set', ids: ['p0'], kf: [[400, 2, 3], [900, 3, 3]] });
    reindex();
    editValueAtPlayheadInner('p0', 'pos', 'x', 9, 100);
    const tr = findTrackByPr('pos.x', 'p0');
    expect(tr.kf.map(k => k[0])).toEqual([400, 900]);
    expect(tr.kf[0][1]).toBe(9);
    expect(p.pos[0]).toBe(1);
  });

  it('0t 帧被编辑时同时写基础值（删轨道后不跳回旧值）', () => {
    const p = addParticle({ id: 'p0', pos: [1, 2, 3] });
    state.tracks.push({ pr: 'pos.x', m: 'set', ids: ['p0'], kf: [[0, 1, 3], [500, 2, 3]] });
    reindex();
    editValueAtPlayheadInner('p0', 'pos', 'x', 7, 0);
    expect(p.pos[0]).toBe(7);
    expect(findTrackByPr('pos.x', 'p0').kf[0][1]).toBe(7);
  });
});

describe('removeKeyframe', () => {
  it('删中间帧、删最后一帧后整条轨道被移除', () => {
    addParticle({ id: 'p0' });
    state.tracks.push({ pr: 'pos.x', m: 'set', ids: ['p0'], kf: [[100, 1, 3], [200, 2, 3], [300, 3, 3]] });
    reindex();
    removeKeyframe('p0', 'pos.x', 200);
    expect(findTrackByPr('pos.x', 'p0').kf.map(k => k[0])).toEqual([100, 300]);
    removeKeyframe('p0', 'pos.x', 300);
    expect(findTrackByPr('pos.x', 'p0').kf.map(k => k[0])).toEqual([100]);
    removeKeyframe('p0', 'pos.x', 100);
    expect(state.tracks.length).toBe(0);
    expect(pushUndo).toHaveBeenCalledTimes(3);
  });
});

describe('removePropTracks / propHasKeyframes', () => {
  it('移除该 id 该属性全分量轨道，其他属性保留', () => {
    addParticle({ id: 'p0' });
    state.tracks.push(
      { pr: 'pos.x', m: 'set', ids: ['p0'], kf: [[0, 0, 3]] },
      { pr: 'pos.y', m: 'set', ids: ['p0'], kf: [[0, 0, 3]] },
      { pr: 'col.r', m: 'set', ids: ['p0'], kf: [[0, 0, 3]] },
    );
    reindex();
    removePropTracks('p0', 'pos');
    expect(state.tracks.map(t => t.pr)).toEqual(['col.r']);
  });

  it('摄像机 fov 单分量轨道移除', () => {
    state.tracks.push({ pr: 'fov', m: 'set', ids: ['c:cam1'], kf: [[0, 70, 3]] });
    reindex();
    removePropTracks('c:cam1', 'fov');
    expect(state.tracks.length).toBe(0);
  });

  it('propHasKeyframes：0t 帧也算（它现在是可编辑的过渡起点）', () => {
    addParticle({ id: 'p0' });
    expect(propHasKeyframes('p0', 'pos')).toBe(false);
    state.tracks.push({ pr: 'pos.x', m: 'set', ids: ['p0'], kf: [[0, 0, 3]] });
    reindex();
    expect(propHasKeyframes('p0', 'pos')).toBe(true);
    state.tracks.push({ pr: 'pos.y', m: 'set', ids: ['p0'], kf: [[500, 1, 3]] });
    reindex();
    expect(propHasKeyframes('p0', 'pos')).toBe(true);
  });
});

describe('addParticle / autoGroup', () => {
  it('addParticle 补全缺省字段，scale 数字展开成三分量', () => {
    const p = addParticle({});
    expect(p.id).toBe('粒子0'); // nextId 用 i18n 默认粒子名
    expect(p.color).toEqual([1, 1, 1, 1]);
    expect(p.scale).toEqual([1, 1, 1]);
    expect(p.glow).toBe(false);
    expect(p.lightLevel).toBe(0);
    expect(p.pos).toEqual([0, 0, 0]);
    expect(p.vel).toEqual([0, 0, 0]);
    expect(p.life).toBe(20);
    expect(p.billboard).toBe(true);
    expect(p.spinSpace).toBe('local');

    const s = addParticle({ scale: 2 });
    expect(s.id).toBe('粒子1');
    expect(s.scale).toEqual([2, 2, 2]);
    const c = addParticle({ id: 'px', pos: [7, 8, 9] });
    expect(c.id).toBe('px');
    expect(c.pos).toEqual([7, 8, 9]);
  });

  it('autoGroup 建组并默认折叠；空入参返回 null', () => {
    const name = nextGroupName();
    state.expandedParticles.add('g:' + name);
    expect(autoGroup(['p0', 'p1'])).toBe(name);
    expect(state.groups[name]).toEqual(['p0', 'p1']);
    expect(state.expandedParticles.has('g:' + name)).toBe(false);

    expect(autoGroup([])).toBeNull();
    expect(autoGroup()).toBeNull();
  });
});

describe('removeGroupAndTracks', () => {
  it('连带清除成员/轨道/组级状态', () => {
    addParticle({ id: 'p0' });
    addParticle({ id: 'p1' });
    state.groups.g1 = ['p0', 'p1'];
    state.groupUV.g1 = { mode: 'static' };
    state.tracks.push(
      { pr: 'pos.x', m: 'set', ids: ['p0'], kf: [[0, 0, 3]] },
      { pr: 'pos.x', m: 'op', ids: ['g:g1'], kf: [[0, 0, 3]] },
    );
    state.selectedGroup = 'g1';
    state.expandedParticles.add('g:g1');
    state.expandedParticles.add('g:g1|@members');
    state.expandedParticles.add('g:g1|@props');
    reindex();

    removeGroupAndTracks('g1');
    expect(state.particles).toEqual([]);
    expect(state.groups.g1).toBeUndefined();
    expect(state.groupUV.g1).toBeUndefined();
    expect(state.tracks).toEqual([]);
    expect(state.selectedGroup).toBeNull();
    expect(state.expandedParticles.has('g:g1')).toBe(false);
    expect(state.expandedParticles.has('g:g1|@members')).toBe(false);
    expect(state.expandedParticles.has('g:g1|@props')).toBe(false);
  });
});

describe('renameParticle', () => {
  it('拒绝重名/空名/同名，成功时迁移组/轨道/选中/展开键', () => {
    const p0 = addParticle({ id: 'p0' });
    addParticle({ id: 'p1' });
    state.groups.g1 = ['p0'];
    state.tracks.push({ pr: 'pos.x', m: 'set', ids: ['p0'], kf: [[0, 0, 3]] });
    state.selected.add('p0');
    state.expandedParticles.add('p0');
    state.tlEnabled.p0 = ['pos'];
    reindex();

    expect(renameParticle('p0', 'p1')).toBe(false); // 重名
    expect(renameParticle('p0', '')).toBe(false);
    expect(renameParticle('p0', 'p0')).toBe(false);
    expect(state.particles.find(x => x.id === 'p0')).toBe(p0);

    expect(renameParticle('p0', 'p9')).toBe(true);
    expect(p0.id).toBe('p9');
    expect(state.groups.g1).toEqual(['p9']);
    expect(state.tracks[0].ids).toEqual(['p9']);
    expect(state.selected.has('p9')).toBe(true);
    expect(state.selected.has('p0')).toBe(false);
    expect(state.expandedParticles.has('p9')).toBe(true);
    expect(state.tlEnabled.p9).toEqual(['pos']);
    expect(state.tlEnabled.p0).toBeUndefined();
  });
});

describe('renameGroup', () => {
  it('拒绝重名/空名，成功时迁移 groupUV/groupSpinSpace/groupRotSpace/tlEnabled', () => {
    state.groups.g1 = ['p0'];
    state.groups.g2 = [];
    state.groupUV.g1 = { mode: 'animated' };
    state.groupSpinSpace.g1 = 'world';
    state.groupRotSpace.g1 = 'world';
    state.tlEnabled['g:g1'] = ['pos'];
    state.selectedGroup = 'g1';
    state.expandedParticles.add('g:g1');
    state.tracks.push({ pr: 'pos.x', m: 'op', ids: ['g:g1'], kf: [[0, 0, 3]] });
    reindex();

    expect(renameGroup('g1', 'g2')).toBe(false); // 重名
    expect(renameGroup('g1', '')).toBe(false);

    expect(renameGroup('g1', 'g9')).toBe(true);
    expect(state.groups.g9).toEqual(['p0']);
    expect(state.groups.g1).toBeUndefined();
    expect(state.tracks[0].ids).toEqual(['g:g9']);
    expect(state.selectedGroup).toBe('g9');
    expect(state.expandedParticles.has('g:g9')).toBe(true);
    expect(state.groupUV.g9).toEqual({ mode: 'animated' });
    expect(state.groupSpinSpace.g9).toBe('world');
    expect(state.groupRotSpace.g9).toBe('world');
    expect(state.tlEnabled['g:g9']).toEqual(['pos']);
    expect(state.tlEnabled['g:g1']).toBeUndefined();
  });
});

describe('moveParticlesToGroup / removeParticlesFromGroups', () => {
  it('搬移成员，源组清空即删除；空入参不动', () => {
    state.groups.g1 = ['p0', 'p1'];
    state.groups.g2 = ['p2'];
    moveParticlesToGroup(['p1'], 'g2');
    expect(state.groups.g1).toEqual(['p0']);
    expect(state.groups.g2).toEqual(['p2', 'p1']);
    moveParticlesToGroup(['p0'], 'g2');
    expect(state.groups.g1).toBeUndefined();
    expect(state.groups.g2).toEqual(['p2', 'p1', 'p0']);
    const calls = pushUndo.mock.calls.length;
    moveParticlesToGroup([], 'g2');
    expect(pushUndo.mock.calls.length).toBe(calls);
  });

  it('从所有组移除指定成员，空组删除', () => {
    state.groups.g1 = ['p0', 'p1'];
    state.groups.g2 = ['p0'];
    removeParticlesFromGroups(['p0']);
    expect(state.groups.g1).toEqual(['p1']);
    expect(state.groups.g2).toBeUndefined();
  });
});