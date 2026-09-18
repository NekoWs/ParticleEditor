// 脚本层小工具单测：语法校验、变量名、vars 映射。
import { describe, it, expect } from 'vitest';
import { validateScriptSource, isValidVarName, varsToContainer } from '../../src/effects/script-layer.js';

describe('脚本源码校验', () => {
  it('空源码 ok（还没写不是错）；合法 setup ok', () => {
    expect(validateScriptSource('').ok).toBe(true);
    expect(validateScriptSource('').empty).toBe(true);
    expect(validateScriptSource('func setup() {\n}\n').ok).toBe(true);
    expect(validateScriptSource('func setup() {\n}\n').empty).toBeUndefined();
  });

  it('语法错 → ok:false 且带错误信息（编辑器/导出只报不改）', () => {
    const r = validateScriptSource('func setup( {');
    expect(r.ok).toBe(false);
    expect(typeof r.error).toBe('string');
    expect(r.error.length).toBeGreaterThan(0);
  });

  it('生成器吐出来的发射器脚本也能过校验（同一个语法）', () => {
    expect(validateScriptSource('func setup() {\n  this.spawn({ position: [0, 1, 0], life: 1000 });\n}\n').ok).toBe(true);
  });
});

describe('变量名与 vars 映射', () => {
  it('标识符才合法（进容器的名字必须能被播放端当变量用）', () => {
    expect(isValidVarName('speed')).toBe(true);
    expect(isValidVarName('_x1')).toBe(true);
    expect(isValidVarName('1x')).toBe(false);
    expect(isValidVarName('a-b')).toBe(false);
    expect(isValidVarName('')).toBe(false);
    expect(isValidVarName(null)).toBe(false);
  });

  it('varsToContainer：只带暴露的、名字合法的；base 转成数字', () => {
    const layer = {
      vars: [
        { name: 'speed', expose: true, base: 1.5 },
        { name: 'hidden', expose: false },
        { name: '1bad', expose: true },
        { name: 'bob', expose: true, base: '3' },
      ],
    };
    expect(varsToContainer(layer)).toEqual({
      speed: { base: 1.5, kf: [] },
      bob: { base: 3, kf: [] },
    });
    expect(varsToContainer(null)).toEqual({});
    expect(varsToContainer({ vars: null })).toEqual({});
  });
});