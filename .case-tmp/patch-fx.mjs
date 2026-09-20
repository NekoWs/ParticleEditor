// 把 fx.mjs 里的函数对象定义（源码 + 变量）回写进已烘焙的案例工程，不重跑音频分析（那一步几十秒）。
// 改完脚本形状后用这个同步 cases/音频调用解析案例.pdraw；要改音频本身再跑 bake.mjs。
// 运行：node .case-tmp/patch-fx.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(root, 'cases', '音频调用解析案例.pdraw');
const { FX } = await import(pathToFileURL(path.join(root, '.case-tmp/fx.mjs')).href);

const doc = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const changed = [];
for (const def of FX) {
  const f = (doc.f || []).find((x) => x.id === def.id);
  if (!f) { console.log('跳过（工程里没有）:', def.id); continue; }
  const srcChanged = f.source !== def.source;
  if (srcChanged) changed.push(def.id);
  f.name = def.name;
  f.source = def.source;
  // 变量基础值按 fx.mjs 覆盖，原有的关键帧保留（别把用户打过的帧弄丢）
  const vars = {};
  for (const [k, v] of Object.entries(def.vars || {})) {
    const old = (f.vars || {})[k];
    vars[k] = { b: (v && typeof v === 'object') ? v.b : v, kf: (old && Array.isArray(old.kf)) ? old.kf : [] };
  }
  f.vars = vars;
}
fs.writeFileSync(FILE, JSON.stringify(doc));
console.log('源码有变化的函数对象:', changed.join(', ') || '(无)');
console.log('写出:', FILE, (fs.statSync(FILE).size / 1024 / 1024).toFixed(1) + 'MB');
