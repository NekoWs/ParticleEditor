/* 资产库（§9）：库格式、semver、依赖校验、合并冲突。合并只把「id + 版本都相同」当同一条目。 */
import { describe, it, expect } from 'vitest';

import {
  LIB_VERSION, parseVersion, formatVersion, compareVersions, satisfies, isValidItemId,
  emptyLibrary, makeLibraryItem, slugifyId, parseLibrary, serializeLibrary,
  checkRequirements, mergeLibrary, libraryIndex, itemStats,
} from '../../src/project/asset-library.js';

const ROW = {
  id: 'o1', type: 'mesh', name: '魔法阵',
  params: { primitive: 'box', width: 2, height: 2, depth: 2 },
  sampling: { method: 'surface', density: 8, seed: 0, jitter: 0.5 },
  look: { color: [0.5, 0.8, 1, 1], scale: 1, glow: true, light: 0, life: -1 },
  parent: 'o0',
};

describe('semver', () => {
  it('解析与格式化', () => {
    expect(parseVersion('1.2.3')).toEqual({ major: 1, minor: 2, patch: 3 });
    expect(parseVersion('v1.2.3')).toBeNull();
    expect(parseVersion('1.2')).toBeNull();
    expect(parseVersion('1.2.3.4')).toBeNull();
    expect(parseVersion(null)).toBeNull();
    expect(formatVersion({ major: 2, minor: 0, patch: 10 })).toBe('2.0.10');
  });

  it('比较按 major → minor → patch 逐级', () => {
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('1.2.4', '1.2.3')).toBe(1);
    expect(compareVersions('1.3.0', '1.2.9')).toBe(1);
    expect(compareVersions('2.0.0', '1.9.9')).toBe(1);
    expect(compareVersions('1.2.3', '2.0.0')).toBe(-1);
    expect(() => compareVersions('x', '1.0.0')).toThrow();
  });

  it('范围：* / 精确 / ^ / ~', () => {
    expect(satisfies('1.2.3', '*')).toBe(true);
    expect(satisfies('1.2.3', '')).toBe(true);
    expect(satisfies('1.2.3', '1.2.3')).toBe(true);
    expect(satisfies('1.2.4', '1.2.3')).toBe(false);
    expect(satisfies('1.9.0', '^1.2.0')).toBe(true);
    expect(satisfies('1.1.0', '^1.2.0')).toBe(false);
    expect(satisfies('2.0.0', '^1.2.0')).toBe(false);
    expect(satisfies('1.2.9', '~1.2.0')).toBe(true);
    expect(satisfies('1.3.0', '~1.2.0')).toBe(false);
  });

  it('非法范围**报错**而不是当成满足（否则依赖校验形同虚设）', () => {
    expect(() => satisfies('1.0.0', '>=1.0.0')).toThrow(/非法的版本范围/);
    expect(() => satisfies('1.0.0', '1.x')).toThrow();
  });

  it('非法版本不满足任何范围', () => {
    expect(satisfies('abc', '*')).toBe(false);
    expect(satisfies(null, '1.0.0')).toBe(false);
  });
});

describe('条目标识', () => {
  it('id 只允许字母数字点划线与下划线', () => {
    expect(isValidItemId('sparkle')).toBe(true);
    expect(isValidItemId('my.fx-1_v2')).toBe(true);
    expect(isValidItemId('魔法阵')).toBe(false);
    expect(isValidItemId('')).toBe(false);
    expect(isValidItemId('a'.repeat(65))).toBe(false);
    expect(isValidItemId(null)).toBe(false);
  });

  it('名字转 id：中文名字会得到空 id（由调用方补默认）', () => {
    expect(slugifyId('My Effect 01')).toBe('my-effect-01');
    expect(slugifyId('  前后空格  ')).toBe('');
    expect(slugifyId('魔法阵')).toBe('');
  });
});

describe('打包成库条目', () => {
  it('自包含：父级被丢掉（否则插进别的工程会指向不存在的父级）', () => {
    const r = makeLibraryItem({ ...ROW }, { meshes: [{ id: 'm1', vertices: 12 }] });
    expect(r.ok).toBe(true);
    expect(r.item.obj.parent).toBeUndefined();
    expect(r.item.obj.type).toBe('mesh');
    expect(r.item.meshes.length).toBe(1);
    expect(r.item.version).toBe('1.0.0');
    expect(r.item.id).toBe('o1');
  });

  it('名字生成不出合法 id 时退回物体 id；两者都不行才报错', () => {
    const a = makeLibraryItem({ ...ROW, name: 'My Effect' }, { name: 'My Effect' });
    expect(a.item.id).toBe('my-effect');
    const b = makeLibraryItem({ ...ROW, name: '魔法阵' }, {});
    expect(b.ok).toBe(true);
    expect(b.item.id).toBe('o1');
    const c = makeLibraryItem({ ...ROW, id: '魔法阵', name: '魔法阵' }, {});
    expect(c.ok).toBe(false);
    expect(c.reason).toMatch(/id 非法/);
  });

  it('版本号非法直接拒绝', () => {
    const r = makeLibraryItem(ROW, { id: 'x', version: '1.0' });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/版本号非法/);
  });

  it('物体数据不完整也拒绝', () => {
    expect(makeLibraryItem(null).ok).toBe(false);
    expect(makeLibraryItem({ id: 'x' }).reason).toMatch(/不完整/);
  });
});

describe('库文件读写', () => {
  const lib = () => {
    const l = emptyLibrary('合集', '作者');
    l.items.push(makeLibraryItem(ROW, { id: 'sparkle', version: '1.2.0' }).item);
    return l;
  };

  it('空库的骨架', () => {
    expect(emptyLibrary().v).toBe(LIB_VERSION);
    expect(emptyLibrary().items).toEqual([]);
  });

  it('序列化后再解析，内容一致', () => {
    const raw = serializeLibrary(lib());
    const back = parseLibrary(JSON.stringify(raw));
    expect(back.ok, back.reason).toBe(true);
    expect(back.lib.name).toBe('合集');
    expect(back.lib.items[0].id).toBe('sparkle');
    expect(back.lib.items[0].obj.sampling.density).toBe(8);
  });

  it('坏 JSON / 缺字段 / 版本太新都给具体原因', () => {
    expect(parseLibrary('{').reason).toMatch(/不是合法的 JSON/);
    expect(parseLibrary('{}').reason).toMatch(/库版本/);
    expect(parseLibrary({ v: 99, items: [] }).reason).toMatch(/更新的版本/);
    expect(parseLibrary({ v: 1 }).reason).toMatch(/items/);
    expect(parseLibrary({ v: 1, items: [{ id: 'a' }] }).reason).toMatch(/版本号非法/);
    expect(parseLibrary({ v: 1, items: [{ id: 'a', version: '1.0.0' }] }).reason).toMatch(/缺少物体数据/);
    expect(parseLibrary({ v: 1, items: [{ id: 'a', version: '1.0.0', obj: { type: 'mesh' } }, { id: 'a', version: '1.0.0', obj: { type: 'mesh' } }] }).reason).toMatch(/重复条目/);
  });

  it('依赖范围在解析阶段就报错（不留到用的时候）', () => {
    const bad = { v: 1, items: [{ id: 'a', version: '1.0.0', obj: { type: 'mesh' }, requires: [{ id: 'b', version: '>=1' }] }] };
    expect(parseLibrary(bad).reason).toMatch(/依赖范围非法/);
  });
});

describe('依赖校验', () => {
  it('缺依赖与版本不满足分开报', () => {
    const item = { id: 'a', version: '1.0.0', requires: [{ id: 'core', version: '^1.0.0' }, { id: 'extra', version: '*' }] };
    const r = checkRequirements(item, { core: '1.4.0' });
    expect(r.ok).toBe(false);
    expect(r.missing.map(m => m.id)).toEqual(['extra']);
    expect(r.mismatched).toEqual([]);
    const r2 = checkRequirements(item, { core: '2.0.0', extra: '0.1.0' });
    expect(r2.ok).toBe(false);
    expect(r2.mismatched[0]).toMatchObject({ id: 'core', have: '2.0.0' });
    const r3 = checkRequirements(item, { core: '1.0.0', extra: '3.0.0' });
    expect(r3.ok).toBe(true);
  });

  it('没有依赖的条目永远满足', () => {
    expect(checkRequirements({ id: 'a', version: '1.0.0' }, {}).ok).toBe(true);
  });

  it('Map 与普通对象都能当可用表', () => {
    const item = { requires: [{ id: 'x', version: '1.0.0' }] };
    expect(checkRequirements(item, new Map([['x', '1.0.0']])).ok).toBe(true);
    expect(checkRequirements(item, libraryIndex({ items: [{ id: 'x', version: '1.0.0' }] })).ok).toBe(true);
  });
});

describe('合并到当前库', () => {
  it('新 id 计入 added；id 相同版本相同算 same（不重复添加）', () => {
    const cur = emptyLibrary();
    const a = makeLibraryItem(ROW, { id: 'a', version: '1.0.0' }).item;
    const r1 = mergeLibrary(cur, { items: [a] });
    expect(r1.added).toEqual([{ id: 'a', version: '1.0.0' }]);
    const r2 = mergeLibrary(cur, { items: [a] });
    expect(r2.same).toEqual([{ id: 'a', version: '1.0.0' }]);
    expect(cur.items.length).toBe(1);
  });

  it('同一 id 的新版本保留两份，并标出方向（升级/降级）', () => {
    const cur = emptyLibrary();
    cur.items.push(makeLibraryItem(ROW, { id: 'a', version: '1.0.0' }).item);
    const up = mergeLibrary(cur, { items: [makeLibraryItem(ROW, { id: 'a', version: '1.1.0' }).item] });
    expect(up.updated[0]).toMatchObject({ id: 'a', version: '1.1.0', from: '1.0.0', direction: 'up' });
    expect(cur.items.length).toBe(2);
    const down = mergeLibrary(cur, { items: [makeLibraryItem(ROW, { id: 'a', version: '0.9.0' }).item] });
    expect(down.updated[0].direction).toBe('down');
  });
});

describe('条目统计', () => {
  it('面板要能看出这条资产是什么、多大', () => {
    const it = makeLibraryItem(ROW, { id: 'a', version: '1.0.0', meshes: [{ id: 'm', vertices: 12 }] }).item;
    const st = itemStats(it);
    expect(st.type).toBe('mesh');
    expect(st.primitive).toBe('box');
    expect(st.meshVerts).toBe(12);
    expect(st.bytes).toBeGreaterThan(0);
  });
});
