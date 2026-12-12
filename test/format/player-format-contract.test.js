/* 编辑器与播放端保持一致（跨仓库自动核对）：这是「编辑器能导、游戏里读不了」唯一能被自动抓住的地方。
 * 播放端路径从 formats.md 里读（见 player-path.js）；播放端不在本机时跳过而不是失败，绝不制造误报失败。 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { PDRAWC_MAGIC, PDRAWC_MIN_VERSION, PDRAWC_VERSION } from '../../src/export/pdrawc.js';
import { FORMULA_MATH_FUNCTIONS } from '../../src/script/lexical.js';
import { SCRIPT_FUNCTION_NAMES } from '../../src/script/script-lang.js';
import { playerRepoPath, playerFile, editorRoot } from './player-path.js';

const ROOT = editorRoot();
const PLAYER = playerRepoPath();
const READER = playerFile('src', 'main', 'kotlin', 'work', 'nekow', 'particledrawing', 'animation', 'PdrawcReader.kt');
const RUNTIME = playerFile('src', 'main', 'kotlin', 'work', 'nekow', 'particledrawing', 'animation', 'script', 'ScriptRuntime.kt');
const FORMULA_MATH = playerFile('src', 'main', 'kotlin', 'work', 'nekow', 'particledrawing', 'animation', 'script', 'FormulaMath.kt');
const LANG = path.join(ROOT, 'src', 'script', 'script-lang.js');
const havePlayer = !!(READER && fs.existsSync(READER) && RUNTIME && fs.existsSync(RUNTIME));
const lang = fs.readFileSync(LANG, 'utf8');

describe('formats.md 里记着播放端路径', () => {
  it('能解析出路径（路径以文档为准，改动它要同步测试）', () => {
    expect(PLAYER, 'formats.md 里应当写着播放端仓库路径（含 ParticleDrawing）').toBeTruthy();
  });
});

it('编辑器解析器和运行时使用相同的内建函数名单', () => {
  const entries = [...lang.matchAll(/\bbuiltin\('([^']+)'/g)].map(match => match[1]);
  expect(entries.sort()).toEqual([...SCRIPT_FUNCTION_NAMES].sort());
});

describe.skipIf(!havePlayer)('与播放端保持一致', () => {
  const reader = havePlayer ? fs.readFileSync(READER, 'utf8') : '';
  const runtime = havePlayer ? fs.readFileSync(RUNTIME, 'utf8') : '';
  // 编辑器侧按源码读，而不是从 script-lang.js import CTX_FIELD_NAMES：
  // 解析源码才能同时盯住「声明」和 ctxRead 里真正实现的读取分支，两者脱节（加了名单却没实现）也会红。

  it('魔数一致（PDC1）', () => {
    const m = reader.match(/MAGIC\s*=\s*byteArrayOf\(([^)]*)\)/);
    expect(m, '播放端应当固定魔数').toBeTruthy();
    const bytes = m[1].split(',').map(s => Number(s.trim())).filter(v => Number.isFinite(v));
    expect(bytes).toEqual([...PDRAWC_MAGIC]);
  });

  it('播放器支持当前版本及兼容旧版', () => {
    const minimum = Number((reader.match(/const val MIN_VERSION\s*=\s*(\d+)/) || [])[1]);
    expect(minimum).toBe(PDRAWC_MIN_VERSION);
    expect(reader).toMatch(/if \(version !in MIN_VERSION\.\.VERSION\)/);
  });

  it('格式版本一致（改一个必须改另一个）', () => {
    const m = reader.match(/const val VERSION\s*=\s*(\d+)/);
    expect(m, '播放端应当固定 VERSION').toBeTruthy();
    expect(Number(m[1])).toBe(PDRAWC_VERSION);
  });

  it('内建函数名单逐个相同（「只用现有内建」这条硬约束的真凭据）', () => {
    const registry = runtime.match(/object BuiltinRegistry\s*\{\s*val names:\s*Set<String>\s*=\s*setOf\(([\s\S]*?)\)\s*\+\s*FormulaMath\.names\s*\}/);
    expect(registry, '播放端应当合并 BuiltinRegistry 与 FormulaMath 两份名单').toBeTruthy();
    expect(runtime, '运行时必须消费同一份内建名单').toMatch(/BUILTINS\s*=\s*BuiltinRegistry\.names/);
    expect(fs.existsSync(FORMULA_MATH), '播放端应当有 FormulaMath.kt').toBe(true);
    const formulas = fs.readFileSync(FORMULA_MATH, 'utf8').match(/object FormulaMath\s*\{\s*val names\s*=\s*setOf\(([^)]+)\)/);
    expect(formulas, '播放端应当有 FormulaMath.names 名单').toBeTruthy();
    const readNames = list => [...list.matchAll(/"([^"]+)"/g)].map(x => x[1]);
    const formulaNames = readNames(formulas[1]);
    expect([...FORMULA_MATH_FUNCTIONS].sort()).toEqual([...formulaNames].sort());
    const names = [...readNames(registry[1]), ...formulaNames];
    const editor = [...SCRIPT_FUNCTION_NAMES];
    const missingInPlayer = editor.filter(n => !names.includes(n));
    const missingInEditor = names.filter(n => !editor.includes(n));
    expect(missingInPlayer, `编辑器有、播放端没有：${missingInPlayer.join(', ')}`).toEqual([]);
    expect(missingInEditor, `播放端有、编辑器没有：${missingInEditor.join(', ')}`).toEqual([]);
  });

  /* —— 脚本 this 上下文成员：编辑器和播放端必须逐名相同 ——
   * 这类「编辑器里合法、播放端不认」的缺口已经漏到实机三次（this.delta、this.viewScale/viewOffset、a.sampleAt 等），
   * 每次都是玩家先在游戏里撞上。下面几条从两边源码里抠成员名逐名比对：任何一边多一个少一个都红。
   * 解析失败一律当成测试失败（不静默跳过）——名单抠不出来等于这道闸门失效。 */

  const SPAWN_MARKER = '// spawn 模型（setup/tick/process）';

  // 播放端 ScriptRuntime.kt 的 ctxRead（表达式分支 + spawn 模型分支）；anchor 就是源码里的那句分支注释。
  function readPlayerCtxRead() {
    const fn = runtime.match(/private fun ctxRead\(field: String, n: Node\): Any\?? \{([\s\S]*?)\r?\n {8}\}/);
    expect(fn, '播放端应当有 ctxRead(field, n)（读 this.<字段> 的唯一入口），否则本契约失效').toBeTruthy();
    const marker = fn[1].indexOf(SPAWN_MARKER);
    expect(marker, `播放端 ctxRead 里应当有分支注释「${SPAWN_MARKER}」`).toBeGreaterThan(-1);
    const fields = (body) => [...body.matchAll(/"([A-Za-z]+)"\s*->/g)].map(x => x[1]);
    return {
      spawn: [...new Set(fields(fn[1].slice(marker)))],       // setup/tick/process 三个阶段接受的名字
      expr: [...new Set(fields(fn[1].slice(0, marker)))],     // UV 字段裸表达式（旧上下文）接受的名字
    };
  }

  // 只有 UV 字段裸表达式（旧上下文）才认的名字：spawn 模型的 setup/tick/process 里没有这些
  // （pos/color/... 在 apply{} 里读到的是接收者粒子，不算 this 上下文字段；time/delta/duration 两边都有）。
  const EXPR_ONLY_FIELDS = ['index', 'count', 'uv', 'pos', 'color', 'velocity', 'scale', 'glow', 'light', 'life', 'rotation', 'billboard', 'spinSpace'];

  // 编辑器 script-lang.js 的 ctxRead（单函数，按 phase 分叉）。
  function readEditorCtxRead() {
    const fn = lang.match(/function ctxRead\(field, rt, node\) \{([\s\S]*?)\r?\n\}/);
    expect(fn, '编辑器应当有 ctxRead(field, rt, node)').toBeTruthy();
    const body = fn[1];
    const exprMarker = body.indexOf("if (rt.phase === 'toplevel')");
    expect(exprMarker, "编辑器 ctxRead 里应当有 phase === 'toplevel' 的分界").toBeGreaterThan(-1);
    const fieldOf = (s) => [...new Set([...s.matchAll(/(?:field === |case )'([A-Za-z]+)'/g)].map(x => x[1]))];
    return { all: fieldOf(body), expr: fieldOf(body.slice(0, exprMarker)) };
  }

  const EDITOR_CTX_DECL = ['index', 'count', 'time', 'animTime', 'delta', 'duration', 'uv', 'life', 'pos', 'color', 'velocity', 'scale', 'glow', 'light', 'particles', 'rotation', 'billboard', 'spinSpace', 'viewScale', 'viewOffset', 'lightShape', 'lightIntensity'];

  const playerCtx = readPlayerCtxRead();
  const editorCtx = readEditorCtxRead();
  const editorSpawnFields = editorCtx.all.filter(n => !EXPR_ONLY_FIELDS.includes(n));

  it('脚本 this 上下文的字段名单两边逐个相同（编辑器加一个成员、播放端没跟，这里立刻红）', () => {
    const missingInPlayer = editorSpawnFields.filter(n => !playerCtx.spawn.includes(n));
    const missingInEditor = playerCtx.spawn.filter(n => !editorSpawnFields.includes(n));
    expect(
      missingInPlayer,
      `编辑器 setup/tick/process 里能用、播放端不认的 this 字段：${missingInPlayer.join(', ')}` +
      '（实机上会报 "this.X is not available here" 让整支脚本求值失败，播放端 ScriptRuntime.kt 要一起加）',
    ).toEqual([]);
    expect(
      missingInEditor,
      `播放端认、编辑器不认的 this 字段：${missingInEditor.join(', ')}（播放端多给会让作者写出编辑器里跑不通的脚本）`,
    ).toEqual([]);
    // 名单本身不能被抠空或抠错（抠空了上面两条就成了永远通过的假闸门）
    expect(playerCtx.spawn.slice().sort()).toEqual(['animTime', 'delta', 'duration', 'particles', 'time', 'viewOffset', 'viewScale']);
    expect(editorSpawnFields.slice().sort()).toEqual(['animTime', 'delta', 'duration', 'particles', 'time', 'viewOffset', 'viewScale']);
  });

  it('编辑器 ctxRead 能读的字段与 CTX_FIELD_NAMES 对得上（声明与实现不脱节）', () => {
    const declared = lang.match(/const CTX_FIELD_NAMES = \[([^\]]*)\]/);
    expect(declared, '编辑器应当有 CTX_FIELD_NAMES').toBeTruthy();
    const names = [...declared[1].matchAll(/'([^']+)'/g)].map(x => x[1]);
    expect(names).toEqual(EDITOR_CTX_DECL);
    // CTX_FIELD_NAMES = ctxRead 能读的 + particle 句柄的字段（this.x 写在 apply{} 里时读的是接收者粒子）
    const particleFields = [...lang.match(/PARTICLE_FIELDS = new Set\(\[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map(x => x[1]);
    const implemented = [...new Set([...editorCtx.all, ...particleFields])];
    expect(implemented.filter(n => !names.includes(n)), 'CTX_FIELD_NAMES 漏了 ctxRead / particleGetField 能读的字段').toEqual([]);
    expect(names.filter(n => !implemented.includes(n)), 'CTX_FIELD_NAMES 里有谁都不认的字段').toEqual([]);
  });

  it('UV 裸表达式的 this 字段：播放端不漏编辑器支持的写法', () => {
    const missing = editorCtx.expr.filter(n => !playerCtx.expr.includes(n));
    expect(missing, `编辑器 UV 表达式能用、播放端不认的 this 字段：${missing.join(', ')}`).toEqual([]);
  });

  /* —— 句柄成员（文字对象 / 字符 / 音频 / 粒子）：两边都是枚举式的 when/switch，逐个比 —— */

  function kotlinHandleFields(fnName) {
    const m = runtime.match(new RegExp(`private fun ${fnName}\\(v: \\w+, field: String, n: Node\\): Any\\?? = when \\(field\\) \\{([\\s\\S]*?)\\r?\\n {8}\\}`));
    expect(m, `播放端应当有 ${fnName}（句柄字段读取）`).toBeTruthy();
    return [...m[1].matchAll(/^\s+"([A-Za-z]+)"\s*->/gm)].map(x => x[1]);
  }

  function jsHandleFields(fnName) {
    const m = lang.match(new RegExp(`function ${fnName}\\(v, field, node\\) \\{([\\s\\S]*?)\\r?\\n\\}`));
    expect(m, `编辑器应当有 ${fnName}`).toBeTruthy();
    return [...m[1].matchAll(/case '([A-Za-z]+)':/g)].map(x => x[1]);
  }

  it('音频句柄的字段与方法逐个相同（a.loud / a.sampleAt 这类读数两端必须一样）', () => {
    const playerFields = kotlinHandleFields('audioGetField');
    const editorFields = jsHandleFields('audioGetField');
    expect(playerFields, '音频字段两边不一致').toEqual(editorFields);
    // 方法在 callMethod 里按名字分派，播放端是 when 分支里的 method 比较
    const playerMethods = [...new Set([...runtime.matchAll(/method == "(band|sampleAt|peakAt)"/g)].map(x => x[1]))].sort();
    const editorMethods = [...new Set([...lang.matchAll(/method === '(band|sampleAt|peakAt)'/g)].map(x => x[1]))].sort();
    expect(playerMethods, '音频方法两边不一致').toEqual(editorMethods);
  });

  it('文字对象 / 字符 / 粒子句柄的字段逐个相同', () => {
    expect(kotlinHandleFields('textGetField'), 'text 字段两边不一致').toEqual(jsHandleFields('textGetField'));
    expect(kotlinHandleFields('textCharGetField'), 'textChar 字段两边不一致').toEqual(jsHandleFields('textCharGetField'));

    const playerParticle = runtime.match(/private fun particleGetField\(pv: ParticleValue, field: String(?:, n: Node)?\): Any\?? \{([\s\S]*?)\r?\n {8}\}/);
    expect(playerParticle, '播放端应当有 particleGetField').toBeTruthy();
    const playerFields = [...playerParticle[1].matchAll(/^\s+"([A-Za-z]+)"\s*->/gm)].map(x => x[1]);
    const editorParticle = lang.match(/function particleGetField\(pv, field\) \{([\s\S]*?)\r?\n\}/);
    expect(editorParticle, '编辑器应当有 particleGetField').toBeTruthy();
    const editorFields = [...editorParticle[1].matchAll(/case '([A-Za-z]+)':/g)].map(x => x[1]);
    expect(playerFields, '粒子句柄字段两边不一致').toEqual(editorFields);
  });

  it('body 段顺序一致（读端按固定顺序解析，顺序错=读不了）', () => {
    const writer = fs.readFileSync(path.join(ROOT, 'src', 'export', 'pdrawc.js'), 'utf8');
    const sections = [
      ['texCount', 'MAX_TEXTURES', 'texNames', 'textures'],
      ['particleCount', 'MAX_PARTICLES', 'particles', 'particles'],
      ['groupCount', 'MAX_GROUPS', 'groupNames', 'groups'],
      ['groupUVCount', 'MAX_GROUPS', 'groupUVEntries', 'groups'],
      ['fxCount', 'MAX_FUNCTIONS', 'functions', 'functions'],
      ['camCount', 'MAX_CAMERAS', 'cameras', 'cameras'],
      ['textCount', 'MAX_TEXTS', 'texts', 'texts'],
      ['audioCount', 'MAX_AUDIO', 'audios', 'audios'],
      ['trackCount', 'MAX_TRACKS', 'outTracks', 'tracks'],
    ];
    let previousRead = -1, previousWrite = -1;
    for (const [count, limit, items, kind] of sections) {
      const read = reader.indexOf(`val ${count} = br.count(${limit})`);
      const write = writer.indexOf(`w.count(${items}.length, '${kind}')`);
      expect(read, count).toBeGreaterThan(previousRead);
      expect(write, items).toBeGreaterThan(previousWrite);
      previousRead = read;
      previousWrite = write;
    }
  });
});
