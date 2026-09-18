/* 贴图/UV + scale XYZ 序列化再读回 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/objects/animation.js', () => ({
  baseComponent: () => 0,
  componentValueAt: () => 0,
  findTrackByPr: () => null,
  PR_TO_IDX: {},
  trVersion: 0,
  rebuildPoints: vi.fn(),
  maxMs: vi.fn(() => 0),
}));
vi.mock('../../src/ui/object-tree.js', () => ({
  refreshParticleTree: vi.fn(),
  groupCentroidValue: () => [0, 0, 0],
  targetComponentValue: () => 0,
}));
vi.mock('../../src/state/undo.js', () => ({ pushUndo: vi.fn() }));
vi.mock('../../src/ui/fx-panel.js', () => ({ commitFunctionRebuild: vi.fn(), updateLoopIndicator: vi.fn() }));
vi.mock('../../src/main.js', () => ({ updateTimeUI: vi.fn() }));
vi.mock('../../src/objects/generators.js', () => ({ rebuildFunctionObject: vi.fn() }));
vi.mock('../../src/ui/texture-editor.js', () => ({ markTextureChanged: vi.fn(), refreshTexturePanel: vi.fn() }));
vi.mock('../../src/ui/ui.js', () => ({ buildModal: vi.fn(), modalPrompt: vi.fn() }));
vi.mock('../../src/viewport/interaction.js', () => ({ selectedGroupName: () => null }));

import { state, defaultUV, UV_MODES, autoFramesFor, effMaxFrame } from '../../src/state/constants.js';
import { addParticle } from '../../src/objects/edit.js';
import { serializeParticle, serializeUV, parseUV, parseParticlesTracks, exportProject } from '../../src/project/io.js';

describe('贴图/UV 与 scale 模型', () => {
  beforeEach(() => {
    state.particles = [];
    state.tracks = [];
    state.groups = {};
    state.groupUV = {};
    state.textures = {};
    state.functions = [];
    state.loop = true;
  });

  it('defaultUV 默认值', () => {
    expect(defaultUV(16, 16).texture).toBeNull();
    expect(defaultUV(32, 16).texSize[0]).toBe(32);
    expect(defaultUV(32, 16).texSize[1]).toBe(16);
    expect(defaultUV(32, 16).uvStart[0]).toBe(0);
    expect(defaultUV(32, 16).uvStart[1]).toBe(0);
    expect(defaultUV(32, 16).uvSize[0]).toBe(0);
    expect(defaultUV(32, 16).uvSize[1]).toBe(0);
    expect(defaultUV(32, 16).uvStep[0]).toBe(0);
    expect(defaultUV(32, 16).uvStep[1]).toBe(0);
    expect(defaultUV(16, 16).loop).toBe(true);
  });

  it('UV_MODES 取值', () => {
    expect(UV_MODES.static).toBe('静态');
    expect(UV_MODES.fill).toBe('填充');
    expect(UV_MODES.animated).toBe('动画');
  });

  it('自动帧数与帧范围', () => {
    const demoUv = { mode: 'animated', uvStart: [0, 0], uvSize: [4, 4], uvStep: [0, 4], maxFrame: 8, fps: 1, loop: true };
    expect(autoFramesFor(demoUv, 4, 24)).toBe(6);
    expect(effMaxFrame(demoUv, autoFramesFor(demoUv, 4, 24))).toBe(6);
    const stepx = demoUv.uvStep[0];
    const stepy = demoUv.uvStep[1];
    const cols = (stepx > 0 && demoUv.uvStart[0] < 4) ? Math.floor((4 - 1 - demoUv.uvStart[0]) / stepx) + 1 : 1;
    const eff = effMaxFrame(demoUv, 6);
    const cells = [];
    for (let f = 0; f < eff; f++) cells.push([demoUv.uvStart[0] + stepx * (f % cols), demoUv.uvStart[1] + stepy * Math.floor(f / cols)]);
    expect(cells.length).toBe(6);
    expect(cells[5][1]).toBe(20);
    expect(cells.every(c => c[1] >= 0 && c[1] + demoUv.uvSize[1] <= 24)).toBe(true);
  });

  it('UV 序列化后再解析', () => {
    const uv = { texture: 't1', mode: 'animated', texSize: [32, 16], uvStart: [4, 0], uvSize: [8, 8], uvStep: [8, 0], fps: 10, maxFrame: 4, loop: true };
    const puv = parseUV(serializeUV(uv));
    expect(puv.texSize[0]).toBe(32);
    expect(puv.texSize[1]).toBe(16);
    expect(puv.uvStart[0]).toBe(4);
    expect(puv.uvStart[1]).toBe(0);
    expect(puv.uvSize[0]).toBe(8);
    expect(puv.uvSize[1]).toBe(8);
    expect(puv.uvStep[0]).toBe(8);
    expect(puv.uvStep[1]).toBe(0);
    expect(puv.fps).toBe(10);
    expect(puv.maxFrame).toBe(4);
    expect(puv.loop).toBe(true);
    expect(parseUV(undefined)).toBeUndefined();
  });

  it('粒子 scale 序列化后再解析', () => {
    const ap = addParticle({});
    expect(Array.isArray(ap.scale)).toBe(true);
    expect(ap.scale.length).toBe(3);
    expect('style' in ap).toBe(false);

    const dp = addParticle({ pos: [0, 0, 0] });
    expect(serializeParticle(dp).sc).toBeUndefined();
    const sp = addParticle({ scale: [2, 1, 0.5] });
    const j = serializeParticle(sp);
    expect(Array.isArray(j.sc)).toBe(true);
    expect(j.sc[0]).toBe(2);
    expect(j.sc[2]).toBe(0.5);

    const uvp = addParticle({ uv: { texture: 't1', mode: 'static', texSize: [16, 16], uvStart: [0, 0], uvSize: [16, 16], uvStep: [16, 0], fps: 1, maxFrame: 1, loop: true } });
    expect(serializeParticle(uvp).uv.texture).toBe('t1');
    expect(serializeParticle(addParticle({})).uv).toBeUndefined();
  });

  it('导入时兼容 scale 数字与数组两种写法', () => {
    parseParticlesTracks({ p: [{ id: 'p0', pos: [0, 0, 0], sc: [2, 3, 4] }, { id: 'p1', pos: [1, 0, 0], sc: 5 }] });
    expect(state.particles[0].scale[0]).toBe(2);
    expect(state.particles[0].scale[2]).toBe(4);
    expect(state.particles[1].scale[0]).toBe(5);
    expect(state.particles[1].scale[1]).toBe(5);
  });

  it('exportProject 输出 UV 与贴图列表', () => {
    state.particles = [addParticle({ id: 'p0', pos: [0, 0, 0], scale: [2, 1, 1], uv: { texture: 't1', mode: 'static', texSize: [16, 16], uvStart: [0, 0], uvSize: [8, 8], uvStep: [8, 0], fps: 1, maxFrame: 1, loop: true } })];
    state.textures = { t1: { name: 't1', width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4) } };
    state.cameras = [];
    const proj = exportProject();
    expect(proj.tex[0]).toBe('t1');
    expect(proj.p[0].uv.texture).toBe('t1');
    expect(proj.v).toBe(19);
  });
});
