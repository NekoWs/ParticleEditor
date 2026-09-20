// 示例工程两端核对：脚本用到的 this.* / 音频句柄成员 / 粒子字段逐个查播放端源码。
// 另外核对：两个脚本都编成了字节码（没回退 AST —— 回退会慢一个量级），面板变量都被脚本读到。
//
// 用法：node tools/verify-two-sided-example.mjs [工程路径] [播放端仓库路径]
// 前置：① 仓库里有 cases/示波器示例.pdraw（cases/ 在 .gitignore 里，先用
//         .case-tmp/scope/build-example.mjs 生成）；
//       ② 本机有播放端仓库（默认 D:\Backup\IDEA Projects\ParticleDrawing，见 docs/work/formats.md）。
// 缺任一项时打印一句提示并正常退出（不报错崩栈）。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

// 仓库根 = 本文件往上一级（tools/ → 根）；不用 cwd，在哪儿调都一样
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;

const PLAYER = process.argv[3] || 'D:\\Backup\\IDEA Projects\\ParticleDrawing';
const RUNTIME = path.join(PLAYER, 'src', 'main', 'kotlin', 'work', 'nekow', 'particledrawing', 'animation', 'script', 'ScriptRuntime.kt');
const PROJECT = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'cases', '示波器示例.pdraw');

if (!fs.existsSync(PROJECT)) {
  console.log(`没有找到工程文件：${PROJECT}`);
  console.log('先跑 node .case-tmp/scope/build-example.mjs 生成 cases/示波器示例.pdraw（需要 .case-tmp/scope/primer.flac 素材）。');
  process.exit(0);
}
if (!fs.existsSync(RUNTIME)) {
  console.log(`没有找到播放端仓库（找不到 ${RUNTIME}）。`);
  console.log('本机没克隆播放端时这条核对跳过：它是「编辑器能用、播放端不认」的闸门，建议在有播放端的机器上跑。');
  process.exit(0);
}

const { parseProgram, SCRIPT_FUNCTION_NAMES } = await import(src('script/script-lang.js'));
const { unpackProject } = await import(src('project/project-file.js'));

const kt = fs.readFileSync(RUNTIME, 'utf8');
const doc = unpackProject(new Uint8Array(fs.readFileSync(PROJECT))).doc;

// —— 播放端名单 ——
const fieldsOf = (fnName, kind) => {
  const re = kind === 'when'
    ? new RegExp(`private fun ${fnName}\\(v: \\w+, field: String, n: Node\\): Any\\? = when \\(field\\) \\{([\\s\\S]*?)\\r?\\n {8}\\}`)
    : new RegExp(`private fun ${fnName}\\(pv: ParticleValue, field: String, n: Node\\): Any\\? \\{([\\s\\S]*?)\\r?\\n {8}\\}`);
  const m = kt.match(re);
  if (!m) throw new Error('播放端没有 ' + fnName + '（名单抠不出来 = 这道核对失效）');
  return new Set([...m[1].matchAll(/^\s+"([A-Za-z]+)"\s*->/gm)].map((x) => x[1]));
};
const ctxFn = kt.match(/private fun ctxRead\(field: String, n: Node\): Any\? \{([\s\S]*?)\r?\n {8}}/);
if (!ctxFn) throw new Error('播放端没有 ctxRead');
const marker = ctxFn[1].indexOf('// spawn 模型（setup/tick/process）');
const playerCtx = new Set([...ctxFn[1].slice(marker).matchAll(/"([A-Za-z]+)"\s*->/g)].map((x) => x[1]));
const playerAudio = fieldsOf('audioGetField', 'when');
const playerMethods = new Set([...kt.matchAll(/method == "(band|sampleAt|peakAt)"/g)].map((x) => x[1]));
const builtins = new Set([...kt.match(/BUILTINS\s*=\s*setOf\(([\s\S]*?)\r?\n\s*\)/)[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]));
const spawnCfgBlock = kt.match(/private val SPAWN_CONFIG_FIELDS\s*=\s*setOf\(([\s\S]*?)\r?\n\s*\)/);
const spawnCfg = new Set([...(spawnCfgBlock ? spawnCfgBlock[1] : '')
  .split(/\r?\n/).map((s) => (s.match(/^\s*"([A-Za-z]+)"/) || [])[1]).filter(Boolean)]);
const playerCtxWrite = /"viewScale"\s*->[\s\S]{0,400}?"viewOffset"\s*->/.test(kt);

// —— 从脚本 AST 里抠出用到的成员 ——
function collect(source) {
  const prog = parseProgram(source);
  const thisFields = new Set(), audioFields = new Set(), audioMethods = new Set();
  const calls = new Set(), globals = new Set();
  const audioVars = new Set();
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { for (const x of n) walk(x); return; }
    if (n.type === 'var') globals.add(n.name);
    if (n.type === 'call' && n.callee && n.callee.type === 'var') calls.add(n.callee.name);
    if (n.type === 'member') {
      if (n.object && n.object.type === 'var' && n.object.name === 'this') thisFields.add(n.field);
      else if (n.object && n.object.type === 'var' && audioVars.has(n.object.name)) audioFields.add(n.field);
    }
    if (n.type === 'method' && n.object && n.object.type === 'var' && audioVars.has(n.object.name)) audioMethods.add(n.method);
    for (const v of Object.values(n)) walk(v);
  };
  // this.get(x) 在 AST 里是 method 节点：object=this、method='get'；结果绑定到哪个变量就是资产句柄
  const scanHandleVars = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { for (const x of n) scanHandleVars(x); return; }
    if (n.type === 'declare' && n.decls) {
      for (const d of n.decls) {
        const init = d.init;
        if (init && init.type === 'method' && init.method === 'get'
          && init.object && init.object.type === 'var' && init.object.name === 'this') {
          audioVars.add(d.name);
        }
      }
    }
    for (const v of Object.values(n)) scanHandleVars(v);
  };
  scanHandleVars(prog);
  walk(prog);
  return { prog, thisFields, audioFields, audioMethods, calls, globals, audioVars };
}

const used = { thisFields: new Set(), audioFields: new Set(), audioMethods: new Set(), calls: new Set() };
for (const f of doc.f) {
  const r = collect(f.source);
  for (const x of r.thisFields) used.thisFields.add(x);
  for (const x of r.audioFields) used.audioFields.add(x);
  for (const x of r.audioMethods) used.audioMethods.add(x);
  for (const x of r.calls) used.calls.add(x);
  console.log(`\n--- ${f.name}（${f.id}）${f.source.split('\n').length} 行，${r.prog._vmUnsupported ? '⚠ 回退 AST' : '字节码 VM'} ---`);
  console.log(`  this.*:      ${[...r.thisFields].sort().join(' ')}`);
  console.log(`  音频句柄:    ${[...r.audioVars].sort().join(' ')} → 字段 ${[...r.audioFields].sort().join(' ')} / 方法 ${[...r.audioMethods].sort().join(' ')}`);
  console.log(`  调用的名字:  ${[...r.calls].sort().join(' ')}`);
  const vars = Object.keys(f.vars || {});
  const unused = vars.filter((k) => !r.globals.has(k));
  console.log(`  面板变量:    ${vars.map((k) => `${k}=${f.vars[k].b}`).join(' ')}${unused.length ? '  ⚠ 没用到的：' + unused.join(',') : ''}`);
}

console.log('\n=== 与播放端 ScriptRuntime.kt 逐名核对 ===');
const check = (label, list, has) => {
  const bad = [...list].filter((x) => !has(x));
  console.log(`${label}: ${list.size} 个 → ${bad.length ? '❌ 播放端缺 ' + bad.join(', ') : '✅ 全都有'}`);
  return bad.length;
};
let bad = 0;
bad += check('this 字段', used.thisFields, (x) => playerCtx.has(x));
bad += check('音频字段', used.audioFields, (x) => playerAudio.has(x));
bad += check('音频方法', used.audioMethods, (x) => playerMethods.has(x));
const callNames = [...used.calls].filter((x) => !['get', 'push', 'sampleAt', 'spawn'].includes(x));
const myFuncs = new Set(doc.f.flatMap((f) => [...parseProgram(f.source).functions.keys()]));
const builtinCalls = callNames.filter((x) => !myFuncs.has(x));
bad += check('内建函数', new Set(builtinCalls), (x) => builtins.has(x) || SCRIPT_FUNCTION_NAMES.includes(x));
console.log(`this.viewScale/viewOffset 可写: ${playerCtxWrite ? '✅' : '❌'}`);
console.log(`this.spawn(config) 字段: ${[...spawnCfg].sort().join(' ')}`);
console.log(bad === 0 ? '\n结论：脚本用到的成员播放端全都有（不需要新 API）。' : `\n结论：有 ${bad} 处缺口，需要播放端同步。`);
