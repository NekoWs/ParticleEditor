// 小探针：脚本语言里把「资产句柄」存进变量、再按 playing 选一个来调用方法，是否可用？
// 示波器工程要靠它做「一个光束 + 多个音频段落」。
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const root = process.cwd();
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;
const { parseProgram, createObjectState, runTopLevel, runProcessFrame, audioValue } = await import(src('script/script-lang.js'));

const A = { id: 'a1', name: 'I', st: 0, durMs: 1000, hopCount: 4, channels: 2 };
const B = { ...A, id: 'a2', name: 'II' };

const code = [
  'let out = 0',
  'func process() {',
  '  let a = this.get("I")',
  '  let b = this.get("II")',
  '  let s = a',
  '  if (a.playing == false) { s = b }',
  '  out = [s.progress, s.playing, s.channels]',
  '}',
].join('\n');

const program = parseProgram(code);
const obj = createObjectState(0);
const env = {
  t: 500, duration: 5000, vars: {}, particles: [], spawn: () => null,
  get: (n) => (n === 'I' ? audioValue(A, 500, false) : audioValue(B, 500, true)),
};
runTopLevel(program, obj, env);
runProcessFrame(program, obj, env);
console.log('句柄变量 + 方法/字段读取:', JSON.stringify(obj.globals.get('out')));

// 一起再验证 sampleAt 在句柄变量上也能调用
const code2 = [
  'let out = 0',
  'func process() {',
  '  let a = this.get("I")',
  '  let s = a',
  '  out = s.sampleAt(10, 1)',
  '}',
].join('\n');
const p2 = parseProgram(code2);
const o2 = createObjectState(0);
const env2 = { ...env, get: () => audioValue(A, 0, true) };
runTopLevel(p2, o2, env2);
runProcessFrame(p2, o2, env2);
console.log('句柄变量上的 sampleAt:', JSON.stringify(o2.globals.get('out')));
