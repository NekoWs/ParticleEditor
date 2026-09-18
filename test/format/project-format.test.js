// 工程格式（v19）单测：版本闸门 + 序列化结果稳定 + 存盘再读回结果完全相同。
import { describe, it, expect } from 'vitest';
import { checkProjectVersion, parseProjectDoc, serializeProjectDoc, stableStringify, PROJECT_VERSION } from '../../src/project/project-format.js';
import { normalizeProject, defaultEmitterLayer, defaultScriptLayer } from '../../src/effects/effect-model.js';

function sampleProject() {
  const emitter = defaultEmitterLayer('外环');
  emitter.blend = 'additive';
  emitter.uv = { texture: 'rune', mode: 'animated', cols: 4, rows: 4, fps: 20 };
  emitter.behaviors = [{ type: 'spin', on: true, params: { speed: 1.5 } }];
  emitter.curves = [{ target: 'emit.scale', curve: { type: 'keys', keys: [[0, 0.2], [1000, 1]] } }];
  const inner = defaultEmitterLayer('内环');
  inner.placement = { type: 'disc', params: { count: 128, radius: 1.2 } };
  const script = defaultScriptLayer('光柱');
  script.source = 'func setup() {\n}\n';
  script.vars = [{ name: 'intensity', expose: true }];
  return {
    effects: [
      { id: 'fx1', name: '魔法阵', start: 0, duration: 3000, layers: [emitter, inner] },
      { id: 'fx2', name: '护盾', start: 3000, duration: 1500, layers: [script] },
    ],
    timeline: { blocks: [] },
    textures: ['rune', 'glow'],
    meshes: [{ id: 'm1', name: '球', data: 'AAA' }],
  };
}

describe('工程格式：版本闸门', () => {
  it('v19 通过', () => {
    expect(checkProjectVersion({ v: 19 })).toEqual({ ok: true, version: 19 });
  });

  it('旧版（v18 及以下）被拒绝，并带明确版本号与要求版本', () => {
    for (const v of [1, 2, 17, 18]) {
      const r = checkProjectVersion({ v });
      expect(r.ok).toBe(false);
      expect(r.code).toBe('version-too-old');
      expect(r.version).toBe(v);
      expect(r.required).toBe(PROJECT_VERSION);
    }
  });

  it('更新版本（v20+）被拒绝且原因与「过旧」区分开', () => {
    const r = checkProjectVersion({ v: 20 });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('version-too-new');
    expect(r.version).toBe(20);
    // 不能把「太新」当成「太旧」报给用户——用户该做的是升级编辑器，不是重建工程
    expect(r.reason).not.toBe(checkProjectVersion({ v: 18 }).reason);
  });

  it('缺版本号 / 不是对象都拒绝，不猜格式', () => {
    expect(checkProjectVersion({}).code).toBe('no-version');
    expect(checkProjectVersion(null).code).toBe('not-a-project');
    expect(checkProjectVersion('str').code).toBe('not-a-project');
    expect(checkProjectVersion([]).code).toBe('not-a-project');
  });
});

describe('工程格式：解析', () => {
  it('v18 工程被拒绝，且不返回任何半成品', () => {
    const r = parseProjectDoc({ v: 18, objs: { rows: [] }, p: [] });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('version-too-old');
    expect(r.project).toBeUndefined();   // 拒绝时不留下半成品：没有 project 字段
  });

  it('v19 工程被接受并补全缺省字段', () => {
    const r = parseProjectDoc({ v: 19, effects: [{ id: 'a', layers: [{ kind: 'emitter' }] }] });
    expect(r.ok).toBe(true);
    expect(r.project.effects.length).toBe(1);
    expect(r.project.effects[0].layers[0].placements).toBeUndefined();
    expect(r.project.effects[0].layers[0].placement.type).toBe('ring');
  });

  it('缺少 effects 段的 v19 工程读成空效果（不报错，但结构合法）', () => {
    const r = parseProjectDoc({ v: 19 });
    expect(r.ok).toBe(true);
    expect(r.project.effects).toEqual([]);
    expect(r.project.timeline).toEqual({ blocks: [] });
  });
});

describe('工程格式：序列化', () => {
  it('写出 v19 与四段结构', () => {
    const doc = serializeProjectDoc(sampleProject());
    expect(doc.v).toBe(19);
    expect(Object.keys(doc).sort()).toEqual(['effects', 'meshes', 'textures', 'timeline', 'v']);
    expect(doc.effects[0].name).toBe('魔法阵');
    expect(doc.effects[1].layers[0].kind).toBe('script');
  });

  it('明确拒绝旧格式的字面量：写出来的东西一定是 v19', () => {
    // 防止有人把 v18 的文档再写回去（历史上 v18 与 v19 只差一个数字，最容易搞混）
    expect(serializeProjectDoc({ v: 18, effects: [] }).v).toBe(19);
  });
});

describe('工程格式：存盘再读回结果完全相同', () => {
  it('序列化 → 解析 → 再序列化，字节完全相同', () => {
    const p = normalizeProject(sampleProject());
    const first = stableStringify(serializeProjectDoc(p));
    const parsed = parseProjectDoc(JSON.parse(first));
    expect(parsed.ok).toBe(true);
    const second = stableStringify(serializeProjectDoc(parsed.project));
    expect(second).toBe(first);
  });

  it('多轮存盘再读回仍然结果完全相同（不会每读一次就漂移一点）', () => {
    let text = stableStringify(serializeProjectDoc(sampleProject()));
    for (let i = 0; i < 5; i++) {
      const parsed = parseProjectDoc(JSON.parse(text));
      expect(parsed.ok).toBe(true);
      text = stableStringify(serializeProjectDoc(parsed.project));
    }
    expect(text).toBe(stableStringify(serializeProjectDoc(sampleProject())));
  });

  it('存盘再读回保住每一层的关键数据（不是只剩下个壳）', () => {
    const parsed = parseProjectDoc(JSON.parse(stableStringify(serializeProjectDoc(sampleProject()))));
    const fx1 = parsed.project.effects[0];
    expect(fx1.layers.length).toBe(2);
    expect(fx1.layers[0].blend).toBe('additive');
    expect(fx1.layers[0].uv).toEqual({ texture: 'rune', mode: 'animated', cols: 4, rows: 4, fps: 20 });
    expect(fx1.layers[0].behaviors).toEqual([{ type: 'spin', on: true, params: { speed: 1.5 } }]);
    expect(fx1.layers[0].curves).toEqual([{ target: 'emit.scale', curve: { type: 'keys', keys: [[0, 0.2], [1000, 1]] } }]);
    expect(fx1.layers[1].placement).toEqual({ type: 'disc', params: { count: 128, radius: 1.2 } });
    const fx2 = parsed.project.effects[1];
    expect(fx2.start).toBe(3000);
    expect(fx2.duration).toBe(1500);
    expect(fx2.layers[0].source).toBe('func setup() {\n}\n');
    expect(fx2.layers[0].vars).toEqual([{ name: 'intensity', expose: true, base: 0 }]);
    expect(parsed.project.textures).toEqual(['rune', 'glow']);
    expect(parsed.project.meshes).toEqual([{ id: 'm1', name: '球', data: 'AAA' }]);
  });
});

describe('工程格式：序列化结果稳定', () => {
  it('键的书写顺序不影响结果（否则版本控制里全是假 diff）', () => {
    const a = { v: 19, effects: [{ id: 'x', name: 'n', duration: 1, start: 0, layers: [] }] };
    const b = { effects: [{ layers: [], start: 0, duration: 1, name: 'n', id: 'x' }], v: 19 };
    expect(stableStringify(a)).toBe(stableStringify(b));
  });

  it('数组顺序必须保留（层序就是渲染/导出序）', () => {
    const a = stableStringify({ v: 19, effects: [{ id: 'a' }, { id: 'b' }] });
    const b = stableStringify({ v: 19, effects: [{ id: 'b' }, { id: 'a' }] });
    expect(a).not.toBe(b);
  });
});
