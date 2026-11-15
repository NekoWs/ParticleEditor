/* spawn 配置字段的跨端检查：播放端对 spawn 配置严格、编辑器 JS 运行时宽松，这个分叉编辑器自己查不出来。
 * 播放端 A2 后未知键不再抛错而是悄悄变自定义字段，所以非标准键必须登记进 INTENTIONAL_CUSTOM。
 * 播放端允许名单从它源码里读；不在本机时用已核对过的清单并跳过比对（不制造误报失败）。 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { coerceEmitter, EMIT_MODES, PLACEMENTS, BEHAVIORS, defaultBehavior } from '../../src/script/emitters.js';
import { compileEmitter } from '../../src/script/emit-compile.js';
import { compileEffectLayers } from '../../src/effects/effect-export.js';
import { normalizeEffect } from '../../src/effects/effect-model.js';
import { buildFromTemplate, EFFECT_TEMPLATES } from '../../src/effects/effect-templates.js';

const ROOT = process.cwd();
/** 已核对过的播放端允许名单（`ScriptRuntime.kt` 的 SPAWN_CONFIG_FIELDS） */
const PLAYER_FIELDS_SNAPSHOT = ['position', 'color', 'velocity', 'scale', 'glow', 'light', 'life', 'uv', 'lightShape', 'lightIntensity'];

function playerSpawnFields() {
  const md = fs.readFileSync(path.join(ROOT, 'docs/work/formats.md'), 'utf8');
  let dir = null;
  for (const line of md.split(/\r?\n/)) {
    const m = line.match(/`([^`\r\n]*ParticleDrawing[^`\r\n]*)`/);
    if (m) { dir = m[1]; break; }
  }
  if (!dir) return null;
  const f = path.join(dir, 'src', 'main', 'kotlin', 'work', 'nekow', 'particledrawing', 'animation', 'script', 'ScriptRuntime.kt');
  if (!fs.existsSync(f)) return null;
  const src = fs.readFileSync(f, 'utf8');
  const m = src.match(/SPAWN_CONFIG_FIELDS\s*=\s*setOf\(([^)]*)\)/);
  if (!m) return null;
  return [...m[1].matchAll(/"([^"]+)"/g)].map(x => x[1]);
}

const PLAYER_FIELDS = playerSpawnFields();
const ALLOWED = new Set(PLAYER_FIELDS || PLAYER_FIELDS_SNAPSHOT);

/** **有意为之**的自定义字段名（发射器给它塞方向/序号/基础缩放/均匀揭示序） */
const INTENTIONAL_CUSTOM = new Set(['dx', 'dy', 'dz', 'ix', 'sx', 'sr']);

/** 取出对象字面量的**顶层**键（嵌套对象里的键不算 spawn 配置字段） */
function topLevelKeys(body) {
  const keys = new Set();
  const segs = [];
  let depth = 0;
  let seg = '';
  for (const ch of body) {
    if (ch === '{' || ch === '[' || ch === '(') depth++;
    else if (ch === '}' || ch === ']' || ch === ')') depth--;
    if (ch === ',' && depth === 0) { segs.push(seg); seg = ''; continue; }
    seg += ch;
  }
  segs.push(seg);
  for (const s of segs) {
    const m = s.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:/);
    if (m) keys.add(m[1]);
  }
  return keys;
}

/** 收集程序里所有 `this.spawn({ ... })` 的**顶层**键名 */
function spawnConfigKeys(source) {
  const keys = new Set();
  const text = String(source);
  const re = /this\.spawn\(\s*\{/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    let depth = 0;
    let i = m.index + m[0].length - 1;
    const start = i;
    for (; i < text.length; i++) {
      const ch = text[i];
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) break; }
    }
    for (const k of topLevelKeys(text.slice(start + 1, i))) keys.add(k);
  }
  return keys;
}

function allSources() {
  const out = [];
  const push = (label, source) => out.push({ label, source });
  // 发射器：每种发射方式 × 每种排布 × 抖动（自定义 spawn 字段就在这些程序里）
  for (const mode of EMIT_MODES) {
    for (const placement of PLACEMENTS) {
      for (const jitter of [0, 1.5]) {
        const em = coerceEmitter({ enabled: true, placement, mode, count: 16, radius: 2, jitter, cols: 4, rows: 4, n: 4, size: 2, intervalMs: 50 });
        const r = compileEmitter(em, []);
        if (r.ok) push(`emitter/${mode}/${placement}/j${jitter}`, r.source);
      }
    }
  }
  // 每种行为单独跑一遍（spray/gravity/spectrum 这些会写额外字段）
  for (const type of Object.keys(BEHAVIORS)) {
    const em = coerceEmitter({ enabled: true, placement: 'sphere', mode: 'spawn', count: 16, radius: 2, intervalMs: 50 });
    const r = compileEmitter(em, [defaultBehavior(type)]);
    if (r.ok) push(`behavior/${type}`, r.source);
  }
  // 内置模板产出的层程序（用户真正会导出的东西）
  for (const t of EFFECT_TEMPLATES) {
    const fx = normalizeEffect(buildFromTemplate(t.id));
    for (const layer of fx.layers) layer.blend = 'normal';
    for (const f of compileEffectLayers(fx).functions) push(`template/${t.id}`, f.source);
  }
  return out;
}

describe('spawn 配置字段：只用播放端认的键', () => {
  it('播放端允许名单能读到时与清单一致；读不到就用清单（不制造误报失败）', () => {
    expect(PLAYER_FIELDS_SNAPSHOT.length).toBeGreaterThan(0);
    if (PLAYER_FIELDS) expect(PLAYER_FIELDS).toEqual(PLAYER_FIELDS_SNAPSHOT);
  });

  it('spawnConfigKeys 解析器本身是对的（含嵌套花括号）', () => {
    const keys = spawnConfigKeys('this.spawn({ position: [1,2,3], color: [1,1,1], extra: { a: 1 } })');
    expect([...keys].sort()).toEqual(['color', 'extra', 'position']);
  });

  it('所有生成程序：标准键必须来自播放端允许名单，非标准键必须是有意为之的那几个', () => {
    const bad = [];
    for (const { label, source } of allSources()) {
      for (const k of spawnConfigKeys(source)) {
        if (!ALLOWED.has(k) && !INTENTIONAL_CUSTOM.has(k)) bad.push(`${label}: ${k}`);
      }
    }
    expect(bad, `这些键既不在播放端白名单、也不在有意为之的自定义字段里（是不是打错键名了？）：\n${[...new Set(bad)].join('\n')}`).toEqual([]);
  });

  it('内置模板产出的程序也守同一条规则（它们是最常被导出的东西）', () => {
    const bad = [];
    for (const { label, source } of allSources()) {
      if (!label.startsWith('template/')) continue;
      for (const k of spawnConfigKeys(source)) {
        if (!ALLOWED.has(k) && !INTENTIONAL_CUSTOM.has(k)) bad.push(`${label}: ${k}`);
      }
    }
    expect(bad, `模板程序用了未登记的键：\n${[...new Set(bad)].join('\n')}`).toEqual([]);
  });

  it('有意为之的自定义字段清单不能过期：登记的每个字段都真的还在被用到', () => {
    const used = new Set();
    for (const { source } of allSources()) for (const k of spawnConfigKeys(source)) used.add(k);
    const unused = [...INTENTIONAL_CUSTOM].filter(k => !used.has(k));
    expect(unused, `这些自定义字段已经没人用了，从清单里删掉：${unused.join(', ')}`).toEqual([]);
  });

  it('确实扫到了程序（防止上面几条因为「一个程序都没有」而白跑）', () => {
    const all = allSources();
    expect(all.length).toBeGreaterThan(20);
    const withSpawn = all.filter(x => spawnConfigKeys(x.source).size > 0);
    expect(withSpawn.length).toBeGreaterThan(0);
  });
});
