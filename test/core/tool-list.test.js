/* 工具条注册表：五个工具 id 与定义完整性（initToolList 是 DOM 函数，不在纯逻辑测试范围）。 */
import { describe, it, expect } from 'vitest';
import { TOOL_IDS, toolDef } from '../../src/viewport/tool-list.js';

describe('工具注册表', () => {
  it('TOOL_IDS 恰好是五个工具且无重复', () => {
    expect(TOOL_IDS).toEqual(['select', 'move', 'rotate', 'scale', 'transform']);
    expect(new Set(TOOL_IDS).size).toBe(TOOL_IDS.length);
  });

  it('每个工具的 labelKey 与 icon 都是非空字符串', () => {
    for (const id of TOOL_IDS) {
      const def = toolDef(id);
      expect(def, id).not.toBeNull();
      expect(def.labelKey).toBe('tool.' + id);
      expect(typeof def.icon).toBe('string');
      expect(def.icon.length).toBeGreaterThan(0);
    }
  });

  it('未知 id 返回 null', () => {
    expect(toolDef('nope')).toBeNull();
    expect(toolDef('')).toBeNull();
    expect(toolDef(null)).toBeNull();
  });
});