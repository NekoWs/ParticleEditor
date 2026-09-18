/* script-lang 错误消息多语言化：模式键存在 + 中英文转换正确。 */
import { describe, it, expect } from 'vitest';
import { LANGS } from '../../src/i18n/langs.js';
import { SCRIPT_ERROR_PATTERNS, localizeScriptError } from '../../src/script/script-error-i18n.js';

describe('script 错误多语言', () => {
  it('所有模式键在 zh/en 中都存在', () => {
    for (const p of SCRIPT_ERROR_PATTERNS) {
      expect(p.key in LANGS.zh, `zh 缺失: ${p.key}`).toBe(true);
      expect(p.key in LANGS.en, `en 缺失: ${p.key}`).toBe(true);
    }
  });

  it('解析错误：中文翻译并保留行列号', () => {
    expect(localizeScriptError("unknown variable 'nope' (line 3, col 12)", 'zh'))
      .toBe("未知变量 'nope' (line 3, col 12)");
    expect(localizeScriptError("unknown variable 'nope' (line 3, col 12)", 'en'))
      .toBe("unknown variable 'nope' (line 3, col 12)");
  });

  it('常见运行时错误：中文翻译', () => {
    expect(localizeScriptError("array index 5 out of bounds (size 3)", 'zh')).toBe('数组下标 5 越界（大小 3）');
    expect(localizeScriptError("loop iteration limit (100000) exceeded", 'zh')).toBe('循环次数超过上限（100000）');
    expect(localizeScriptError("sin requires a num, got vec3", 'zh')).toBe('sin 需要数字，实际是 vec3');
    expect(localizeScriptError("particle.index is read-only", 'zh')).toBe('particle.index 是只读的');
    expect(localizeScriptError("member '.foo' requires a particle or object, got color", 'zh'))
      .toBe("成员 '.foo' 需要 particle 或对象，实际是 color");
  });

  it('英文保持不变，未知模式退回原文', () => {
    expect(localizeScriptError('some brand new message', 'zh')).toBe('some brand new message');
    expect(localizeScriptError('division by zero', 'en')).toBe('division by zero');
  });
});