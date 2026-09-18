/* 自转/公转「空间」字段序列化时的取值约定 + pdrawc 二进制位取值约定 + UV 默认值存盘再读回（只读验证，不改动 src）。 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/objects/animation.js', () => ({
  baseComponent: () => 0, componentValueAt: () => 0, findTrackByPr: () => null,
  PR_TO_IDX: {}, trVersion: 0, rebuildPoints: vi.fn(), maxMs: vi.fn(() => 0),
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
import { exportProject, serializeParticle, serializeFunction, serializeText, parseParticlesTracks, parseFunction, parseText, serializeUV, parseUV } from '../../src/project/io.js';
import { buildPdrawc, decodePdrawc } from '../../src/export/pdrawc.js';
import { generateKeyPair } from '../../src/export/crypto.js';

function blankState() {
  state.particles = []; state.tracks = []; state.groups = {}; state.functions = [];
  state.textures = {}; state.groupUV = {}; state.groupSpinSpace = {}; state.groupRotSpace = {};
  state.cameras = []; state.texts = []; state.audios = []; state.tlEnabled = {};
  state.loop = false;
}

// ——— A1：.pdraw JSON 的空间字段取值约定 ———
describe('A1 .pdraw(JSON) 空间字段取值约定', () => {
  it('映射表：同一含义在五个对象上写成不同的数字', () => {
    const table = [];

    // 粒子
    table.push(['粒子 spinSpace', 'local', serializeParticle({ id: 'p0', pos: [0, 0, 0], color: [1, 1, 1, 1], scale: [1, 1, 1], spinSpace: 'local' }).ssp]);
    table.push(['粒子 spinSpace', 'world', serializeParticle({ id: 'p0', pos: [0, 0, 0], color: [1, 1, 1, 1], scale: [1, 1, 1], spinSpace: 'world' }).ssp]);

    // 函数对象
    const fxBase = { id: 'fx0', name: 'f', center: [0, 0, 0], source: '', seed: 0, vars: {}, duration: 0 };
    table.push(['函数对象 spinSpace', 'local', serializeFunction({ ...fxBase, spinSpace: 'local' }).ss]);
    table.push(['函数对象 spinSpace', 'world', serializeFunction({ ...fxBase, spinSpace: 'world' }).ss]);

    // 文字对象
    const txBase = { id: 't0', name: 'x', text: 'a', chars: [], color: [1, 1, 1, 1] };
    table.push(['文字对象 spinSpace', 'local', serializeText({ ...txBase, spinSpace: 'local' }).ss]);
    table.push(['文字对象 spinSpace', 'world', serializeText({ ...txBase, spinSpace: 'world' }).ss]);

    // 组 / 摄像机（走 exportProject 的 gss / rsw）
    blankState();
    state.groupSpinSpace = { g0: 'local' };
    table.push(['组 spinSpace', 'local', exportProject().gss && exportProject().gss.g0]);
    blankState();
    state.groupSpinSpace = { g0: 'world' };
    table.push(['组 spinSpace', 'world', exportProject().gss && exportProject().gss.g0]);
    blankState();
    state.cameras = [{ id: 'cam1', name: 'c', pos: [0, 0, 0], target: [0, 0, 0], roll: 0, fov: 50, rotSpace: 'local' }];
    table.push(['摄像机 rotSpace', 'local', exportProject().cam[0].rsw]);
    blankState();
    state.cameras = [{ id: 'cam1', name: 'c', pos: [0, 0, 0], target: [0, 0, 0], roll: 0, fov: 50, rotSpace: 'world' }];
    table.push(['摄像机 rotSpace', 'world', exportProject().cam[0].rsw]);

    const fmt = table.map(([o, v, n]) => `${o}=${v} -> ${n === undefined ? '(字段省略)' : n}`).join('\n');
    console.log('\n[A1] .pdraw 空间字段序列化映射表：\n' + fmt + '\n');
    blankState();

    // 取值确实相反（函数 local=1；粒子 local=省略）
    expect(table).toEqual([
      ['粒子 spinSpace', 'local', undefined],
      ['粒子 spinSpace', 'world', 1],
      ['函数对象 spinSpace', 'local', 1],
      ['函数对象 spinSpace', 'world', undefined],
      ['文字对象 spinSpace', 'local', undefined],
      ['文字对象 spinSpace', 'world', 1],
      ['组 spinSpace', 'local', 1],
      ['组 spinSpace', 'world', undefined],
      ['摄像机 rotSpace', 'local', undefined],
      ['摄像机 rotSpace', 'world', 1],
    ]);
  });

  it('同一份 .pdraw 中「都是 local」的函数对象与粒子存成不同数字（但各自读回无损）', () => {
    blankState();
    state.particles = [{ id: 'p0', pos: [0, 0, 0], color: [1, 1, 1, 1], scale: [1, 1, 1], spinSpace: 'local' }];
    state.functions = [{ id: 'fx0', name: 'f', center: [0, 0, 0], source: '', seed: 0, vars: {}, duration: 0, spinSpace: 'local', rotSpace: 'local' }];
    const out = exportProject();
    expect(out.p[0].ssp).toBeUndefined();
    expect(out.f[0].ss).toBe(1);
    console.log('\n[A1] 同一文件: 粒子 local => ssp=' + out.p[0].ssp + ' ; 函数 local => ss=' + out.f[0].ss);

    parseParticlesTracks(out);
    expect(state.particles[0].spinSpace).toBe('local');
    expect(parseFunction(out.f[0]).spinSpace).toBe('local');
  });

  it('文字对象的 ss 与函数对象的 ss 同名含义却相反（同名不同义的坑）', () => {
    const tx = serializeText({ id: 't0', name: 'x', text: 'a', chars: [], color: [1, 1, 1, 1], spinSpace: 'world' });
    const fx = serializeFunction({ id: 'fx0', name: 'f', center: [0, 0, 0], source: '', seed: 0, vars: {}, duration: 0, spinSpace: 'local' });
    expect(tx.ss).toBe(1);
    expect(fx.ss).toBe(1);
    console.log('\n[A1] 文字 ss=1 表示 world，函数 ss=1 表示 local：同名字段反义');
    expect(parseText(tx).spinSpace).toBe('world');
    expect(parseFunction(fx).spinSpace).toBe('local');
  });
});

// ——— A1-b：pdrawc 二进制位取值约定 ———
describe('A1-b pdrawc(二进制) 空间位取值约定', () => {
  async function roundTrip(over) {
    const key = await generateKeyPair();
    const st = {
      loop: false, textures: {}, particles: [], groups: {}, groupUV: {},
      groupSpinSpace: {}, groupRotSpace: {}, functions: [], cameras: [], texts: [], audios: [], tracks: [],
      key, ...over,
    };
    const bytes = await buildPdrawc(st, () => null);
    return await decodePdrawc(bytes);
  }

  it('粒子 world = 置位 bit32；函数 world = 清位 bit16（同一含义取值相反）', async () => {
    const base = { id: 'fx0', name: 'f', center: [0, 0, 0], source: '', seed: 0, vars: {}, duration: 0 };
    const d = await roundTrip({
      particles: [
        { id: 'pL', pos: [0, 0, 0], color: [1, 1, 1, 1], scale: [1, 1, 1], spinSpace: 'local' },
        { id: 'pW', pos: [0, 0, 0], color: [1, 1, 1, 1], scale: [1, 1, 1], spinSpace: 'world' },
      ],
      functions: [
        { ...base, id: 'fxL', spinSpace: 'local', rotSpace: 'local' },
        { ...base, id: 'fxW', spinSpace: 'world', rotSpace: 'world' },
      ],
      groups: { gL: ['pL'], gW: ['pW'] },
      groupSpinSpace: { gL: 'local', gW: 'world' },
      groupRotSpace: { gL: 'local', gW: 'world' },
      cameras: [
        { id: 'camL', name: 'a', pos: [0, 0, 0], target: [0, 0, 0], roll: 0, fov: 50, rotSpace: 'local' },
        { id: 'camW', name: 'b', pos: [0, 0, 0], target: [0, 0, 0], roll: 0, fov: 50, rotSpace: 'world' },
      ],
      texts: [
        { id: 'tL', name: 'x', text: 'a', chars: [], spinSpace: 'local', rotSpace: 'local' },
        { id: 'tW', name: 'y', text: 'b', chars: [], spinSpace: 'world', rotSpace: 'world' },
      ],
    });

    const rows = [
      ['粒子', 'local', `spinSpace=${d.particles[0].spinSpace}`],
      ['粒子', 'world', `spinSpace=${d.particles[1].spinSpace}`],
      ['函数对象', 'local', `spinLocal=${d.functions[0].spinLocal} rotLocal=${d.functions[0].rotLocal}`],
      ['函数对象', 'world', `spinLocal=${d.functions[1].spinLocal} rotLocal=${d.functions[1].rotLocal}`],
      ['组', 'local', `spinLocal=${d.groupSpinLocal[0]} rotLocal=${d.groupRotLocal[0]}`],
      ['组', 'world', `spinLocal=${d.groupSpinLocal[1]} rotLocal=${d.groupRotLocal[1]}`],
      ['摄像机', 'local', `rotLocal=${d.cameras[0].rotLocal}`],
      ['摄像机', 'world', `rotLocal=${d.cameras[1].rotLocal}`],
      ['文字对象', 'local', `spinSpace=${d.texts[0].spinSpace}`],
      ['文字对象', 'world', `spinSpace=${d.texts[1].spinSpace}`],
    ];
    console.log('\n[A1-b] pdrawc 解码结果（同一语义「world」在各对象上的位值）：\n' + rows.map(r => r.join(' ')).join('\n') + '\n');

    // 各对象自身存盘再读回无损（编码/解码成对自洽）
    expect(d.particles[0].spinSpace).toBe('local');
    expect(d.particles[1].spinSpace).toBe('world');
    expect(d.functions[0].spinLocal).toBe(true);
    expect(d.functions[1].spinLocal).toBe(false);
    expect(d.groupSpinLocal).toEqual([true, false]);
    expect(d.cameras[0].rotLocal).toBe(true);
    expect(d.cameras[1].rotLocal).toBe(false);
    expect(d.texts[0].spinSpace).toBe('local');
    expect(d.texts[1].spinSpace).toBe('world');

    // 粒子/文字 world 时标志位为 1；函数/组/摄像机 world 时标志位为 0 —— 同一格式内两种约定
    expect(d.particles[1].spinSpace === 'world').toBe(true);
    expect(d.functions[1].spinLocal).toBe(false);
    expect(d.groupSpinLocal[1]).toBe(false);
    expect(d.cameras[1].rotLocal).toBe(false);
    expect(d.texts[1].spinSpace === 'world').toBe(true);
  });

  it('frameSync 真的进入了二进制（bit64），不是空开关', async () => {
    const key = await generateKeyPair();
    const mk = (frameSync) => ({
      loop: false, textures: {}, particles: [], groups: {}, groupUV: {},
      groupSpinSpace: {}, groupRotSpace: {}, cameras: [], texts: [], audios: [], tracks: [], key,
      functions: [{ id: 'fx0', name: 'f', center: [0, 0, 0], source: '', seed: 0, vars: {}, duration: 0, frameSync }],
    });
    const off = await decodePdrawc(await buildPdrawc(mk(false), () => null));
    const on = await decodePdrawc(await buildPdrawc(mk(true), () => null));
    console.log('\n[frameSync] 二进制解码: off=' + off.functions[0].frameSync + ' on=' + on.functions[0].frameSync);
    expect(off.functions[0].frameSync).toBe(false);
    expect(on.functions[0].frameSync).toBe(true);
  });
});

// ——— 12：UV 默认值写入与读回一致 ———
describe('12 UV 默认值写入与读回一致', () => {
  it('应用内构造的 UV 一定带数组字段，因此 serializeUV 的 || 备用分支走不到，存盘再读回完全一致', () => {
    // 应用内 UV 由 defaultUV() 构造：uvSize/uvStep 都是数组
    const uv = {
      texture: 'tex', mode: 'static', texSize: [32, 32], uvStart: [0, 0], uvSize: [0, 0], uvStep: [0, 0],
      fps: 1, maxFrame: 1, loop: true, uvStartExpr: [null, null], uvSizeExpr: [null, null], uvStepExpr: [null, null],
      fpsExpr: null, maxFrameExpr: null,
    };
    const s = serializeUV(uv);
    const back = parseUV(s);
    console.log('\n[12] 应用内 UV: 序列化 uvSize=' + JSON.stringify(s.uvSize) + ' uvStep=' + JSON.stringify(s.uvStep));
    expect(s.uvSize).toEqual([0, 0]);
    expect(s.uvStep).toEqual([0, 0]);
    expect(back.uvSize).toEqual([0, 0]);
    expect(back.uvStep).toEqual([0, 0]);
    expect(back).toEqual(uv);
  });

  it('缺字段的 UV 写入与读取的备用值一致（都是 [0,0]）', () => {
    const partial = { texture: 'tex', mode: 'static' };
    const s = serializeUV(partial);
    console.log('\n[12] 缺字段 UV: serializeUV 回退 uvSize=' + JSON.stringify(s.uvSize) + ' uvStep=' + JSON.stringify(s.uvStep)
      + ' ; parseUV 对缺字段回退 uvSize=' + JSON.stringify(parseUV({ texture: 'tex', mode: 'static' }).uvSize));
    expect(s.uvSize).toEqual([0, 0]);
    expect(s.uvStep).toEqual([0, 0]);
    expect(parseUV({ texture: 'tex', mode: 'static' }).uvSize).toEqual([0, 0]);
    expect(parseUV({ texture: 'tex', mode: 'static' }).uvStep).toEqual([0, 0]);
  });

  it('pdrawc 的 UV 备用值与 io.js 一致（都是 [0,0]）', async () => {
    const key = await generateKeyPair();
    const st = {
      loop: false,
      textures: { tex: { width: 1, height: 1, data: new Uint8ClampedArray(4) } },
      particles: [{ id: 'p0', pos: [0, 0, 0], color: [1, 1, 1, 1], scale: [1, 1, 1], spinSpace: 'local',
        uv: { texture: 'tex', mode: 'static', texSize: [32, 32], uvStart: [0, 0], fps: 1, maxFrame: 1, loop: true } }],
      groups: {}, groupUV: {}, groupSpinSpace: {}, groupRotSpace: {}, functions: [], cameras: [], texts: [], audios: [], tracks: [], key,
    };
    const d = await decodePdrawc(await buildPdrawc(st, () => new Uint8Array([1, 2, 3])));
    console.log('\n[12] pdrawc 对缺 uvSize/uvStep 的 UV 写入: ' + JSON.stringify(d.particles[0].uv.uvSize) + ' / ' + JSON.stringify(d.particles[0].uv.uvStep));
    expect(d.particles[0].uv.uvSize).toEqual([0, 0]);
    expect(d.particles[0].uv.uvStep).toEqual([0, 0]);
  });
});
