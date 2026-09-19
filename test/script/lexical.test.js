// 词法常量与 parseError：脚本语言的关键字/常量/分量别名/内建名单的直接钉死（其余测试经 script-lang 间接用到它们）。
import { describe, it, expect } from 'vitest';

import {
  KEYWORDS, CTX_NAME, LIFECYCLE_FUNCS, CONSTANTS, COMP_ALIAS, COMP_NAMES,
  BUILTIN_FUNCTION_NAMES, BUILTIN_FUNCTIONS, parseError,
} from '../../src/script/lexical.js';

describe('关键字与保留名', () => {
  it('生命周期入口是保留函数名，不能用作自定义函数名', () => {
    for (const n of ['setup', 'tick', 'process']) {
      expect(LIFECYCLE_FUNCS.has(n)).toBe(true);
      expect(KEYWORDS.has(n)).toBe(true);
    }
  });

  it('this 是唯一保留的上下文访问名', () => {
    expect(CTX_NAME).toBe('this');
    expect(KEYWORDS.has('this')).toBe(false);   // this 走上下文解析，不在关键字集合里
  });

  it('控制流与字面量关键字齐全', () => {
    for (const n of ['func', 'return', 'if', 'else', 'while', 'do', 'for', 'of', 'const', 'let', 'break', 'continue', 'true', 'false', 'undefined', 'when']) {
      expect(KEYWORDS.has(n)).toBe(true);
    }
  });
});

describe('常量表', () => {
  it('PI/E/TAU 与 JS 数学常量一致', () => {
    expect(CONSTANTS.get('PI')).toBeCloseTo(Math.PI, 12);
    expect(CONSTANTS.get('E')).toBeCloseTo(Math.E, 12);
    expect(CONSTANTS.get('TAU')).toBeCloseTo(Math.PI * 2, 12);
    expect(CONSTANTS.get('HALF_PI')).toBeCloseTo(Math.PI / 2, 12);
    expect(CONSTANTS.get('QUARTER_PI')).toBeCloseTo(Math.PI / 4, 12);
    expect(CONSTANTS.get('DEG2RAD')).toBeCloseTo(Math.PI / 180, 12);
    expect(CONSTANTS.get('RAD2DEG')).toBeCloseTo(180 / Math.PI, 12);
  });
});

describe('向量分量别名', () => {
  it('r/g/b 是 x/y/z 的别名，a/alpha 是 w 的别名', () => {
    expect(COMP_ALIAS.r).toBe('x');
    expect(COMP_ALIAS.g).toBe('y');
    expect(COMP_ALIAS.b).toBe('z');
    expect(COMP_ALIAS.a).toBe('w');
    expect(COMP_ALIAS.alpha).toBe('w');
    for (const k of Object.keys(COMP_ALIAS)) expect(COMP_NAMES.has(k)).toBe(true);
  });
});

describe('内建函数名单', () => {
  it('无重复，且与 Set 视图一致', () => {
    expect(new Set(BUILTIN_FUNCTION_NAMES).size).toBe(BUILTIN_FUNCTION_NAMES.length);
    expect(BUILTIN_FUNCTIONS.size).toBe(BUILTIN_FUNCTION_NAMES.length);
    for (const n of BUILTIN_FUNCTION_NAMES) expect(BUILTIN_FUNCTIONS.has(n)).toBe(true);
  });

  it('名单与播放端契约测试的依赖保持稳定（关键内建不丢）', () => {
    // 这里钉死的只是「常用面」，两端完整名单由 test/format/player-format-contract.test.js 校验
    for (const n of ['vec3', 'sin', 'clamp', 'hash', 'noise', 'ease_linear', 'print']) {
      expect(BUILTIN_FUNCTIONS.has(n)).toBe(true);
    }
  });
});

describe('parseError', () => {
  it('错误信息带行号列号', () => {
    const e = parseError('boom', 3, 7);
    expect(e).toBeInstanceOf(Error);
    expect(e.message).toBe('boom (line 3, col 7)');
  });
});