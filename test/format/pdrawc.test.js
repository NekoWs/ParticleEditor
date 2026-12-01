/* .pdrawc 二进制编解码/签名 + .pdraw 密钥迁移 测试 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// 纯逻辑模块（不 mock）
import {
  generateKeyPair, signData, bytesToBase64, base64ToBytes, isEd25519Supported,
} from '../../src/export/crypto.js';
import {
  encodePdrawcUnsigned, assemblePdrawc, decodePdrawc, verifyPdrawc, buildPdrawc,
  PDRAWC_SIG_LEN, PDRAWC_VERSION, PDRAWC_MIN_VERSION,
} from '../../src/export/pdrawc.js';

// io.js 的 DOM/UI 依赖换成假实现（与 test-uv 相同的做法）
vi.mock('../../src/objects/animation.js', () => ({ rebuildPoints: vi.fn(), maxMs: vi.fn(() => 0) }));
vi.mock('../../src/ui/object-tree.js', () => ({ refreshParticleTree: vi.fn() }));
vi.mock('../../src/ui/fx-panel.js', () => ({ updateLoopIndicator: vi.fn() }));
vi.mock('../../src/main.js', () => ({ updateTimeUI: vi.fn() }));
vi.mock('../../src/ui/texture-editor.js', () => ({ markTextureChanged: vi.fn(), refreshTexturePanel: vi.fn() }));
vi.mock('../../src/ui/ui.js', () => ({ buildModal: vi.fn(), modalPrompt: vi.fn(), modalAlert: vi.fn() }));

import { state, EASING_NONE } from '../../src/state/constants.js';
import { applyProjectKey, ensureProjectKey, exportProject, parseProjectKey } from '../../src/project/io.js';

function makeProject() {
  return {
    loop: true,
    textures: { tex1: { width: 2, height: 2, data: new Uint8Array(16) } },
    particles: [
      {
        id: 'p0', color: [1, 0.5, 0, 1], scale: [2, 1, 1], glow: true, lightLevel: 10,
        pos: [1, 2, 3], vel: [0.1, 0.2, 0.3], st: 5, life: 20,
        ent: { p: 'fade', d: 5 },
        uv: { texture: 'tex1', mode: 'static', texSize: [16, 16], uvStart: [0, 0], uvSize: [8, 8], uvStep: [0, 0], fps: 1, maxFrame: 1, loop: true },
      },
      {
        id: 'p1', color: [1, 1, 1, 1], scale: [1, 1, 1], glow: false, lightLevel: 0,
        pos: [0, 0, 0], vel: [0, 0, 0], st: 0, life: -1, ent: null, uv: null,
      },
    ],
    groups: { g0: ['p0'] },
    groupUV: { g0: { texture: 'tex1', mode: 'fill', texSize: [16, 16], uvStart: [0, 0], uvSize: [16, 16], uvStep: [0, 0], fps: 1, maxFrame: 1, loop: true } },
    functions: [
      {
        id: 'fx0', center: [0, 0, 0], source: 'func setup() {}\nfunc tick() {}\nfunc process() {\n  for (const p of this.particles) {\n    p.position = [p.index, 0, 0];\n  }\n}', seed: 0, duration: 10, st: 0, ent: null, uv: null,
        vars: { amp: { base: 2, kf: [[0, 2, 3], [5, 4, [0.1, 0.2, 0.3, 0.4]]] } },
      },
    ],
    tracks: [
      { pr: 'pos.x', m: 'set', ids: ['p0'], kf: [[0, 1, 3], [10, 2, 3]] },
      { pr: 'pos.x', m: 'op', ids: ['g:g0', 'f:fx0'], kf: [[0, 0, 3]] },
      { pr: 'rot.y', m: 'set', ids: ['c:cam1'], kf: [[0, 90, 3]] },
    ],
    cameras: [
      { id: 'cam1', name: 'Cam 1', pos: [3, 1, 0], target: [0, 0, 0], roll: 0, fov: 50, rotSpace: 'local' },
    ],
  };
}

describe('.pdrawc 二进制', () => {
  it('挡住播放端无法读取的关键帧并指出对应轨道或变量', async () => {
    const key = await generateKeyPair();
    const project = { ...makeProject(), key };
    for (const kf of [[[4, 0], [3, 1]], [[-1, 1]], [[2147483648, 1]], [[0, Infinity]],
      [[2, 0, [0, 1, 1.1, 0]]], [[2, 1, [0, 1e100, 1, 0]]], [[0, 3, 14]], new Array(262145)]) {
      project.tracks[0].kf = kf;
      await expect(encodePdrawcUnsigned(project, () => null)).rejects.toThrow(/pos\.x/);
    }
    project.tracks = [];
    project.functions[0].vars.amp.kf = [[0, 1], [20, 2, [0, 0.1]]];
    await expect(encodePdrawcUnsigned(project, () => null)).rejects.toThrow(/amp/);
  });

  it('编码 → 解码回路', async () => {
    const project = makeProject();
    const renderOptions = { alignVelocity: true, stretch: 1.25, softFade: 0.5, trailTicks: 12, trailSides: 6 };
    project.particles[0].renderOptions = renderOptions;
    project.functions[0].renderOptions = renderOptions;
    const key = await generateKeyPair();
    const st = { ...project, key };
    const png = new Uint8Array([1, 2, 3, 4]);
    const unsigned = await encodePdrawcUnsigned(st, name => (name === 'tex1' ? png : null), project.functions);
    const decoded = await decodePdrawc(unsigned);

    expect(decoded.loop).toBe(true);
    expect(decoded.textures).toHaveLength(1);
    expect(decoded.textures[0].name).toBe('tex1');
    expect([...decoded.textures[0].png]).toEqual([1, 2, 3, 4]);

    expect(decoded.particles).toHaveLength(2);
    const [a, b] = decoded.particles;
    expect(a.renderOptions).toEqual(renderOptions);
    expect(b.renderOptions).toBeUndefined();
    expect(decoded.functions[0].renderOptions).toEqual(renderOptions);
    expect(a.color[0]).toBeCloseTo(1);
    expect(a.color[1]).toBeCloseTo(0.5);
    expect(a.scale[0]).toBeCloseTo(2);
    expect(a.glow).toBe(true);
    expect(a.lightLevel).toBe(10);
    expect(a.pos[0]).toBeCloseTo(1);
    expect(a.vel[2]).toBeCloseTo(0.3);
    expect(a.st).toBe(5);
    expect(a.life).toBe(20);
    expect(a.ent).toEqual({ p: 'fade', d: 5 });
    expect(a.uv.mode).toBe('static');
    expect(a.uv.textureIndex).toBe(0);
    expect(b.glow).toBe(false);
    expect(b.life).toBe(-1);
    expect(b.ent).toBeNull();
    expect(b.uv).toBeNull();

    expect(decoded.groups).toEqual([[0]]);
    expect(decoded.groupUV).toHaveLength(1);
    expect(decoded.groupUV[0].groupIdx).toBe(0);
    expect(decoded.groupUV[0].uv.mode).toBe('fill');

    expect(decoded.functions).toHaveLength(1);
    const fx = decoded.functions[0];
    expect(fx.source).toContain('this.particles');
    expect(fx.seed).toBe(0);
    expect(fx.duration).toBe(10);
    expect(fx.vars[0].name).toBe('amp');
    expect(fx.vars[0].base).toBeCloseTo(2);
    expect(fx.vars[0].kf).toHaveLength(2);
    expect(fx.vars[0].kf[0]).toEqual([0, 2, 3]);
    expect(fx.vars[0].kf[1][0]).toBe(5);
    expect(fx.vars[0].kf[1][1]).toBeCloseTo(4);
    const bez = fx.vars[0].kf[1][2];
    expect(bez[0]).toBeCloseTo(0.1);
    expect(bez[1]).toBeCloseTo(0.2);
    expect(bez[2]).toBeCloseTo(0.3);
    expect(bez[3]).toBeCloseTo(0.4);

    expect(decoded.tracks).toHaveLength(3);
    expect(decoded.tracks[0]).toMatchObject({ pr: 'pos.x', mode: 'set', ids: [{ kind: 0, index: 0 }] });
    expect(decoded.tracks[1].mode).toBe('op');
    expect(decoded.tracks[1].ids).toEqual([{ kind: 1, index: 0 }, { kind: 2, index: 0 }]);
    // v8：摄像机 rot 轨道 + 旋转空间 flags
    expect(decoded.tracks[2]).toMatchObject({ pr: 'rot.y', mode: 'set', ids: [{ kind: 3, index: 0 }] });
    expect(decoded.cameras).toHaveLength(1);
    expect(decoded.cameras[0]).toMatchObject({ id: 'cam1', name: 'Cam 1', roll: 0, fov: 50 });
    expect(decoded.cameras[0].rotLocal).toBe(true);
  });

  it('摄像机旋转空间 world → 编码 rotLocal=false', async () => {
    const project = makeProject();
    project.cameras[0].rotSpace = 'world';
    const key = await generateKeyPair();
    const st = { ...project, key };
    const unsigned = await encodePdrawcUnsigned(st, () => null, project.functions);
    const decoded = await decodePdrawc(unsigned);
    expect(decoded.cameras[0].rotLocal).toBe(false);
  });

  it('无缓动 easing 编码 → 解码', async () => {
    const project = makeProject();
    project.tracks[0].kf = [[0, 1, EASING_NONE], [10, 2, EASING_NONE]];
    const key = await generateKeyPair();
    const st = { ...project, key };
    const unsigned = await encodePdrawcUnsigned(st, name => (name === 'tex1' ? new Uint8Array([1]) : null), project.functions);
    const decoded = await decodePdrawc(unsigned);
    expect(decoded.tracks[0].kf[0][2]).toBe(EASING_NONE);
    expect(decoded.tracks[0].kf[1][2]).toBe(EASING_NONE);
  });

  it('签名通过、篡改失败', async () => {
    const project = makeProject();
    const key = await generateKeyPair();
    const st = { ...project, key };
    const unsigned = await encodePdrawcUnsigned(st, name => (name === 'tex1' ? new Uint8Array([9]) : null), project.functions);
    const sig = await signData(key.private, unsigned);
    expect(sig.length).toBe(PDRAWC_SIG_LEN);

    const file = assemblePdrawc(unsigned, sig);
    expect(await verifyPdrawc(file)).toBe(true);

    const tampered = file.slice();
    tampered[10] ^= 0xff;
    expect(await verifyPdrawc(tampered)).toBe(false);
  });

  it('buildPdrawc 输出可验签的完整文件', async () => {
    const project = makeProject();
    const key = await generateKeyPair();
    const st = { ...project, key };
    const file = await buildPdrawc(st, name => (name === 'tex1' ? new Uint8Array([7]) : null), project.functions);
    expect(file.length).toBeGreaterThan(PDRAWC_SIG_LEN);
    expect(await verifyPdrawc(file)).toBe(true);
    // 签名覆盖范围之外的字节不会被误读成 body
    const decoded = await decodePdrawc(file.subarray(0, file.length - PDRAWC_SIG_LEN));
    expect(decoded.textures[0].name).toBe('tex1');
  });

  it('base64 与字节互转', () => {
    const bytes = new Uint8Array([0, 1, 2, 254, 255]);
    expect([...base64ToBytes(bytesToBase64(bytes))]).toEqual([...bytes]);
  });
});

describe('.pdraw v5 密钥', () => {
  beforeEach(() => {
    state.key = null;
  });

  it('parseProjectKey 解析有效/无效密钥', () => {
    expect(parseProjectKey(null)).toBeNull();
    expect(parseProjectKey({ alg: 'RSA', private: 'x', public: 'y' })).toBeNull();
    expect(parseProjectKey({ alg: 'Ed25519', private: 'x', public: 'y' })).toEqual({ alg: 'Ed25519', private: 'x', public: 'y' });
  });

  it('applyProjectKey 采用已有密钥，不标记', async () => {
    const key = { alg: 'Ed25519', private: 'p', public: 'u' };
    expect(await applyProjectKey({ key })).toBe(false);
    expect(state.key).toEqual(key);
  });

  it('applyProjectKey 缺密钥时自动生成并标记', async () => {
    const generated = await applyProjectKey({});
    if (await isEd25519Supported()) {
      expect(generated).toBe(true);
      expect(state.key.alg).toBe('Ed25519');
      expect(typeof state.key.private).toBe('string');
      expect(typeof state.key.public).toBe('string');
    } else {
      expect(generated).toBe(false);
      expect(state.key).toBeNull();
    }
  });

  it('ensureProjectKey 修复「不点新建直接保存」缺私钥场景', async () => {
    state.key = null;
    const ok = await ensureProjectKey();
    if (await isEd25519Supported()) {
      expect(ok).toBe(true);
      expect(state.key.alg).toBe('Ed25519');
      expect(typeof state.key.private).toBe('string');
      expect(typeof state.key.public).toBe('string');
    } else {
      expect(ok).toBe(false);
      expect(state.key).toBeNull();
    }
  });

  it('exportProject 输出 v19 + key', () => {
    state.key = { alg: 'Ed25519', private: 'p', public: 'u' };
    state.particles = [];
    state.tracks = [];
    state.groups = {};
    
    state.textures = {};
    state.groupUV = {};
    state.cameras = [];
    state.loop = true;
    const out = exportProject();
    expect(out.v).toBe(19);
    expect(out.key).toEqual({ alg: 'Ed25519', private: 'p', public: 'u' });

    state.key = null;
    const out2 = exportProject();
    expect(out2.v).toBe(19);
    expect(out2.key).toBeUndefined();
  });
});

describe('版本兼容阶梯（§10.5.2 A3）', () => {
  it('更高版本的包照读已知段，并在返回值里标 newer', async () => {
    const project = makeProject();
    const key = await generateKeyPair();
    const unsigned = await encodePdrawcUnsigned({ ...project, key }, () => null, project.functions);
    // 版本是 magic 之后的第一个 varint（17 < 128，占一个字节）
    const bumped = Uint8Array.from(unsigned);
    expect(bumped[4]).toBe(PDRAWC_VERSION);
    bumped[4] = PDRAWC_VERSION + 1;
    const decoded = await decodePdrawc(bumped);
    expect(decoded.version).toBe(PDRAWC_VERSION + 1);
    expect(decoded.newer).toBe(true);
  });

  it('低于下限时给出说得清的错（含最低版本号）', async () => {
    const project = makeProject();
    const key = await generateKeyPair();
    const unsigned = await encodePdrawcUnsigned({ ...project, key }, () => null, project.functions);
    const old = Uint8Array.from(unsigned);
    old[4] = 5;
    await expect(decodePdrawc(old)).rejects.toThrow(/版本过旧/);
    await expect(decodePdrawc(old)).rejects.toThrow(/v5/);
    await expect(decodePdrawc(old)).rejects.toThrow(new RegExp('v' + PDRAWC_MIN_VERSION));
  });

  it('当前版本不带 newer 标记（别把正常包当新版本）', async () => {
    const project = makeProject();
    const key = await generateKeyPair();
    const unsigned = await encodePdrawcUnsigned({ ...project, key }, () => null, project.functions);
    const decoded = await decodePdrawc(unsigned);
    expect(decoded.version).toBe(PDRAWC_VERSION);
    expect(decoded.newer).toBe(false);
  });
});
