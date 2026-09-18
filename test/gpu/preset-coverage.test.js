// P3 护栏：内置函数对象模板全部过 GPU 编译——不抛错、决策稳定（ok 必带原因）。
// 模板里自定义字段/全局变量等不在 GPU 子集的，如实回退（ok:false + 原因），不悄悄降级。
import { describe, it, expect } from 'vitest';
import { FUNCTION_PRESETS } from '../../src/state/constants.js';
import { analyzeScriptGpu } from '../../src/script/gpu-subset.js';
import { compileScriptProcessTSL } from '../../src/script/script-tsl.js';

describe('P3 护栏：内置模板 GPU 编译健壮性', () => {
  for (const [id, preset] of Object.entries(FUNCTION_PRESETS)) {
    it(`模板 ${id}（${preset.label}）：编译不抛、决策稳定`, () => {
      const params = Object.fromEntries((preset.params || []).map((p) => [p.key, p.def]));
      const built = preset.build(params);
      const src = String(built.source || '');
      if (!src.trim()) return;
      expect(() => analyzeScriptGpu(src)).not.toThrow();   // 判定器永远不炸
      const c = compileScriptProcessTSL(src, { cap: 2000 });
      expect(typeof c.ok).toBe('boolean');                  // 编译器永远给明确决策
      if (!c.ok) expect(String(c.reason).length).toBeGreaterThan(0);
    });
  }
});