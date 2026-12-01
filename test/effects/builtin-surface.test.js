/* 「生成程序只准用播放端现有内建」的自动检查：编辑器 JS 运行时是照着播放端的实现再写一份，
 * 多用一个 JS 端才有的函数（如 random）预览不报错、到游戏里才炸，只能靠 npm test 抓。
 * 检查对象 = 所有会进容器的程序：发射器（每种发射方式 × 排布 × 行为）与内置模板层程序。 */
import { describe, it, expect } from 'vitest';

import { coerceEmitter, EMIT_MODES, PLACEMENTS, BEHAVIORS, defaultBehavior } from '../../src/script/emitters.js';
import { compileEmitter } from '../../src/script/emit-compile.js';
import { compileEffectLayers } from '../../src/effects/effect-export.js';
import { normalizeEffect } from '../../src/effects/effect-model.js';
import { buildFromTemplate, EFFECT_TEMPLATES } from '../../src/effects/effect-templates.js';
import { parseProgram, SCRIPT_FUNCTION_NAMES } from '../../src/script/script-lang.js';

const ALLOWED = new Set(SCRIPT_FUNCTION_NAMES);
// 语法关键字不是函数，但会被 `名字(` 这个正则捞到（`if (`/`while (`/`func x(`）
const KEYWORDS = new Set(['if', 'while', 'func', 'let', 'return', 'else', 'for', 'true', 'false']);

/** 取出程序里所有**被调用**的名字 */
function calledNames(src) {
  // 先把**定义**（`func setup(`）抹成 `func(`，否则函数名会被当成调用；
  // 再要求名字前面不是 `.`，这样 `this.spawn(` 这种运行时方法不会被当成内建。
  const s = String(src).replace(/func\s+[A-Za-z_][A-Za-z0-9_]*\s*\(/g, 'func(');
  const out = new Set();
  for (const m of s.matchAll(/(?:^|[^.\w])([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) out.add(m[1]);
  return out;
}

function checkProgram(label, source) {
  const bad = [];
  const declared = parseProgram(source).functions;
  for (const name of calledNames(source)) {
    if (KEYWORDS.has(name) || declared.has(name)) continue;
    if (!ALLOWED.has(name)) bad.push(name);
  }
  expect(bad, `${label} 用了播放端没有的内建: ${bad.join(', ')}`).toEqual([]);
  // 显式禁止 random：播放端随机只由 hash(seed, salt) 提供
  expect(/\brandom\s*\(/.test(String(source)), `${label} 用到了 random()`).toBe(false);
}

describe('发射器生成的程序：每种发射方式 × 排布', () => {
  // EMIT_MODES 只留 'all'（分批爆发/持续补粒已删，显示过程走 emit.count 关键帧轨道）
  for (const mode of EMIT_MODES) {
    for (const placement of ['grid', 'line', 'ring', 'disc', 'sphere', 'ball', 'cube', 'volume', 'point', 'lattice']) {
      it(`${mode} / ${placement}`, () => {
        const em = coerceEmitter({ enabled: true, placement, mode, count: 12, radius: 2, size: 2, cols: 4, rows: 4, n: 4 });
        expect(em.placement).toBe(placement);
        const r = compileEmitter(em, []);
        expect(r.ok, r.reason || '').toBe(true);
        checkProgram(`emitter/${mode}/${placement}`, r.source);
      });
    }
  }
});

describe('发射器生成的程序：每种行为都过一遍', () => {
  for (const type of Object.keys(BEHAVIORS)) {
    it(`行为 ${type}`, () => {
      const em = coerceEmitter({ enabled: true, mode: 'all', count: 10, radius: 2 });
      const r = compileEmitter(em, [defaultBehavior(type)]);
      expect(r.ok, r.reason || '').toBe(true);
      checkProgram(`behavior/${type}`, r.source);
    });
  }

  it('行为叠加（多个行为同时开）', () => {
    const em = coerceEmitter({ enabled: true, mode: 'all', count: 10, radius: 2 });
    const r = compileEmitter(em, ['spin', 'spray', 'spectrum', 'gravity', 'drag'].map(defaultBehavior));
    expect(r.ok, r.reason || '').toBe(true);
    checkProgram('behaviors/stacked', r.source);
  });

  it('行为参数挂曲线（曲线会展开成三元表达式，最容易漏内建）', () => {
    const em = coerceEmitter({ enabled: true, mode: 'all', count: 8, radius: 1 });
    for (const curve of [
      { type: 'keys', keys: [[0, 0], [1000, 2]] },
      { type: 'sine', base: 1, amp: 2, periodMs: 800, phase: 0 },
      { type: 'smooth', from: 0, to: 3, ms: 500 },
      { type: 'const', v: 2 },
    ]) {
      const b = defaultBehavior('spray');
      b.params.speed = curve;
      const r = compileEmitter(em, [b]);
      expect(r.ok, JSON.stringify(curve) + ' → ' + (r.reason || '')).toBe(true);
      checkProgram('curve/' + curve.type, r.source);
    }
  });
});

describe('内置模板产出的程序', () => {
  for (const t of EFFECT_TEMPLATES) {
    it(`模板 ${t.id}`, () => {
      const textures = {};
      const fx = normalizeEffect(buildFromTemplate(t.id, {}, textures));
      for (const layer of fx.layers) layer.blend = 'normal';   // 混合方式不影响程序本体
      const { functions, issues } = compileEffectLayers(fx, { textures });
      expect(issues.filter(i => i.level === 'error')).toEqual([]);
      expect(functions.length).toBeGreaterThan(0);
      for (const f of functions) checkProgram('template/' + t.id, f.source);
    });
  }
});
