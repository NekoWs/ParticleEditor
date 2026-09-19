/* 文字对象：脚本 this.get 句柄、.pdraw 序列化、.pdrawc texts section 编码再解码 */
import { describe, it, expect, vi } from 'vitest';

// 纯逻辑模块（不 mock）
import {
  parseProgram, createObjectState, runSetup, runProcessFrame, runTopLevel, textValue,
} from '../../src/script/script-lang.js';
import {
  encodePdrawcUnsigned, decodePdrawc, PDRAWC_VERSION,
} from '../../src/export/pdrawc.js';
import { generateKeyPair } from '../../src/export/crypto.js';

// io.js 的 DOM/UI 依赖换成假模块
vi.mock('../../src/objects/animation.js', () => ({ rebuildPoints: vi.fn(), maxMs: vi.fn(() => 0) }));
vi.mock('../../src/ui/object-tree.js', () => ({ refreshParticleTree: vi.fn() }));
vi.mock('../../src/ui/fx-panel.js', () => ({ updateLoopIndicator: vi.fn() }));
vi.mock('../../src/main.js', () => ({ updateTimeUI: vi.fn() }));
vi.mock('../../src/objects/generators.js', () => ({ rebuildFunctionObject: vi.fn() }));
vi.mock('../../src/ui/texture-editor.js', () => ({ markTextureChanged: vi.fn(), refreshTexturePanel: vi.fn() }));
vi.mock('../../src/ui/ui.js', () => ({ buildModal: vi.fn(), modalPrompt: vi.fn(), modalAlert: vi.fn() }));
vi.mock('../../src/viewport/interaction.js', () => ({ selectedGroupName: () => null }));
// edit.js 用假模块：真实 edit.js 会拉起 interaction → scene → THREE WebGL，Node 环境加载不了
vi.mock('../../src/objects/edit.js', async () => {
  const { state } = await import('../../src/state/constants.js');
  let mockSerial = 0;
  return {
    addParticle(base) {
      const p = Object.assign({ id: 'p' + mockSerial++, color: [1, 1, 1, 1], scale: [1, 1, 1], glow: false, lightLevel: 0, pos: [0, 0, 0], vel: [0, 0, 0], life: 20 }, base);
      if (!Array.isArray(p.scale)) p.scale = [p.scale, p.scale, p.scale];
      state.particles.push(p);
      return p;
    },
    autoGroup(ids) {
      if (!ids || ids.length === 0) return null;
      const name = 'g_mock' + mockSerial++;
      state.groups[name] = ids.slice();
      state.expandedParticles.delete('g:' + name);
      return name;
    },
    removeGroupAndTracks(name) {
      const members = state.groups[name] || [];
      for (const id of members) {
        const idx = state.particles.findIndex(p => p.id === id);
        if (idx >= 0) state.particles.splice(idx, 1);
        state.tracks = state.tracks.filter(tr => !tr.ids.includes(id));
      }
      delete state.groups[name];
      delete state.groupUV[name];
      state.tracks = state.tracks.filter(tr => !tr.ids.includes('g:' + name));
      if (state.selectedGroup === name) state.selectedGroup = null;
      state.expandedParticles.delete('g:' + name);
      state.expandedProps.delete('g:' + name + '|@members');
      state.expandedProps.delete('g:' + name + '|@props');
    },
  };
});

import { exportProject, serializeText, parseText } from '../../src/project/io.js';
import { state } from '../../src/state/constants.js';
import { deleteTextObject, removeTextParticles, buildTextObject } from '../../src/objects/text-objects.js';

function makeTextRecord() {
  return {
    id: 'txt1', name: '标题', text: 'AB\n中', font: '"Press Start 2P", monospace',
    fontSize: 24, weight: 'bold', italic: true,
    color: [1, 0.5, 0, 0.8], strokeColor: [0, 0, 0, 1], strokeWidth: 2,
    align: 'center', lineHeight: 1.2, letterSpacing: 1,
    st: 5, life: 40, plane: 'XZ', groupName: '组1',
    chars: [
      { index: 0, code: 65, pos: [0.1, 0, -0.2], size: [0.4, 0.4], particles: ['粒子0'] },
      { index: 1, code: 66, pos: [0.5, 0, -0.2], size: [0.4, 0.4], particles: [] },
    ],
  };
}

describe('脚本 this.get（文字句柄）', () => {
  const TX = {
    name: 'title', text: 'Hello', st: 3, life: 20,
    chars: [
      { index: 0, code: 72, pos: [1, 2, 3], size: [0.4, 0.6], particles: ['p0', 'p1'] },
      { index: 1, code: 105, pos: [1.4, 2, 3], size: [0.3, 0.6], particles: [] },
    ],
  };
  const get = (name) => {
    if (name === 'title') return textValue(TX);
    throw new Error("unknown asset 'x'");
  };
  const ctxOver = { get };

  it('process 内读取字段与字符列表', () => {
    let out = null;
    const program = parseProgram(`let out = 0
func process() {
  let t = this.get("title")
  out = [t.name, t.text, t.st, t.life, t.chars.size(), t.chars[0].index, t.chars[0].code, t.chars[0].pos, t.chars[0].size, t.chars[0].particles, t.chars[1].particles.size()]
}`);
    const obj = createObjectState(0);
    const env = { t: 10, duration: 100, vars: {}, particles: [], spawn: () => null, get };
    runTopLevel(program, obj, env);
    runProcessFrame(program, obj, env);
    expect(obj.globals.get('out')).toEqual(['title', 'Hello', 3, 20, 2, 0, 72,
      { t: 'vec3', x: 1, y: 2, z: 3 }, { t: 'vec2', x: 0.4, y: 0.6 },
      ['p0', 'p1'], 0]);
  });

  it('setup 内同样可用', () => {
    const program = parseProgram('let out = 0\nfunc setup() {\n  out = this.get("title").chars[0].particles\n}');
    const obj = createObjectState(0);
    const env = { t: 0, duration: 100, vars: {}, particles: [], spawn: () => null, get };
    runTopLevel(program, obj, env);
    runSetup(program, obj, env);
    expect(obj.globals.get('out')).toEqual(['p0', 'p1']);
  });

  it('未知资产报错', () => {
    const program = parseProgram('func process() {\n  let t = this.get("nope")\n}');
    const obj = createObjectState(0);
    expect(() => runProcessFrame(program, obj, { t: 0, duration: 100, vars: {}, particles: [], spawn: () => null, get }))
      .toThrow(/unknown asset/);
  });

  it('缺少 get 注入时报错（expr/校验路径）', () => {
    const program = parseProgram('func process() {\n  let t = this.get("x")\n}');
    const obj = createObjectState(0);
    expect(() => runProcessFrame(program, obj, { t: 0, duration: 100, vars: {}, particles: [], spawn: () => null }))
      .toThrow(/not available/);
  });
});

describe('.pdraw 序列化', () => {
  it('serializeText/parseText 序列化后再解析（含默认值省略）', () => {
    const tx = makeTextRecord();
    const rt = parseText(serializeText(tx));
    expect(rt.id).toBe('txt1');
    expect(rt.text).toBe('AB\n中');
    expect(rt.fontSize).toBe(24);
    expect(rt.weight).toBe('bold');
    expect(rt.italic).toBe(true);
    expect(rt.color).toEqual([1, 0.5, 0, 0.8]);
    expect(rt.strokeColor).toEqual([0, 0, 0, 1]);
    expect(rt.strokeWidth).toBe(2);
    expect(rt.align).toBe('center');
    expect(rt.st).toBe(5);
    expect(rt.life).toBe(40);
    expect(rt.chars).toHaveLength(2);
    expect(rt.chars[0].particles).toEqual(['粒子0']);
  });

  it('默认样式省略字段', () => {
    const o = serializeText({
      id: 't1', name: 'a', text: '', font: '', fontSize: 16, weight: 'normal',
      italic: false, color: [1, 1, 1, 1], strokeColor: null, strokeWidth: 0,
      align: 'left', lineHeight: 1, letterSpacing: 0, st: 0, life: -1, chars: [],
    });
    expect(o.italic).toBeUndefined();
    expect(o.color).toBeUndefined();
    expect(o.life).toBeUndefined();
    expect(o.st).toBe(0);
  });

  it('exportProject v19 包含 texts', () => {
    state.particles = []; state.tracks = []; state.groups = {}; state.functions = [];
    state.textures = {}; state.groupUV = {}; state.groupSpinSpace = {}; state.groupRotSpace = {};
    state.cameras = []; state.loop = false; state.key = null; state.audios = []; state.tlEnabled = {};
    state.texts = [makeTextRecord()];
    const obj = exportProject();
    expect(obj.v).toBe(19);
    expect(obj.texts).toHaveLength(1);
    expect(obj.texts[0].chars[0].p).toEqual(['粒子0']);
  });
});

describe('.pdrawc texts section', () => {
  it('编码后再解码', async () => {
    const key = await generateKeyPair();
    const tx = makeTextRecord();
    tx.chars[0].particles = ['p0'];
    const st = {
      key,
      loop: false,
      textures: {},
      particles: [
        { id: 'p0', color: [1, 1, 1, 1], scale: [1, 1, 1], glow: false, lightLevel: 0, pos: [0, 0, 0], vel: [0, 0, 0], st: 0, life: -1, ent: null, uv: null },
        { id: 'p1', color: [1, 1, 1, 1], scale: [1, 1, 1], glow: false, lightLevel: 0, pos: [1, 0, 0], vel: [0, 0, 0], st: 0, life: -1, ent: null, uv: null },
      ],
      groups: { 组1: ['p0'] },
      groupUV: {}, groupSpinSpace: {}, groupRotSpace: {},
      functions: [],
      cameras: [],
      texts: [tx],
      tracks: [
        { pr: 'pos.x', m: 'op', ids: ['t:txt1'], kf: [[0, 0, 3], [100, 5, 3]] },
      ],
    };
    const unsigned = await encodePdrawcUnsigned(st, () => null);
    const decoded = await decodePdrawc(unsigned);
    expect(decoded.texts).toHaveLength(1);
    const dtx = decoded.texts[0];
    expect(dtx.id).toBe('txt1');
    expect(dtx.text).toBe('AB\n中');
    expect(dtx.fontSize).toBe(24);
    expect(dtx.italic).toBe(true);
    expect(dtx.strokeWidth).toBe(2);
    expect(dtx.align).toBe('center');
    expect(dtx.st).toBe(5);
    expect(dtx.life).toBe(40);
    expect(dtx.chars).toHaveLength(2);
    expect(dtx.chars[0].code).toBe(65);
    expect(dtx.chars[0].particleIndices).toEqual([0]);
    expect(dtx.chars[1].particleIndices).toEqual([]);
    expect(decoded.tracks).toHaveLength(1);
    expect(decoded.tracks[0].pr).toBe('pos.x');
    expect(decoded.tracks[0].ids).toEqual([{ kind: 4, index: 0 }]);
  });

  it('PDRAWC_VERSION 已升到 18（音频播放属性一版）', () => {
    expect(PDRAWC_VERSION).toBe(18);
  });
});

describe('文字对象记录操作', () => {
  it('buildTextObject 生成唯一 id/名称', () => {
    state.texts = [];
    const a = buildTextObject({ text: 'x', fontSize: 24 });
    const b = buildTextObject({ text: 'y', fontSize: 24 });
    expect(a.id).not.toBe(b.id);
    expect(a.name).not.toBe(b.name);
  });

  it('deleteTextObject 删除记录及其组内粒子（备用路径）', () => {
    state.texts = [];
    state.particles = [
      { id: 'p0', color: [1, 1, 1, 1], scale: [1, 1, 1], glow: false, lightLevel: 0, pos: [0, 0, 0], vel: [0, 0, 0], life: 20 },
    ];
    state.tracks = [{ pr: 'pos.x', m: 'set', ids: ['p0'], kf: [[0, 1, 3]] }];
    state.groups = {};
    const tx = buildTextObject({ text: 'x', fontSize: 24 });
    tx.groupName = null;
    tx.chars = [{ index: 0, code: 120, pos: [0, 0, 0], size: [0.2, 0.2], particles: ['p0'] }];
    deleteTextObject(tx);
    expect(state.texts).toHaveLength(0);
    expect(state.particles).toHaveLength(0);
    expect(state.tracks).toHaveLength(0);
  });

  it('removeTextParticles 直接删除成员粒子及其轨道（无组）', () => {
    state.texts = [];
    state.particles = [
      { id: 'p0', color: [1, 1, 1, 1], scale: [1, 1, 1], glow: false, lightLevel: 0, pos: [0, 0, 0], vel: [0, 0, 0], life: 20 },
    ];
    state.tracks = [{ pr: 'pos.x', m: 'set', ids: ['p0'], kf: [[0, 1, 3]] }];
    state.groups = {};
    const tx = buildTextObject({ text: 'x', fontSize: 24 });
    tx.chars = [{ index: 0, code: 120, pos: [0, 0, 0], size: [0.2, 0.2], particles: ['p0'] }];
    removeTextParticles(tx);
    expect(state.particles).toHaveLength(0);
    expect(state.tracks).toHaveLength(0);
    expect(tx.chars).toHaveLength(0);
  });
});