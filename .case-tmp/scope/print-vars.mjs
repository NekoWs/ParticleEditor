// 回读工程文件里真正存着的函数对象变量（验证烘焙结果 / 标定文档口径）。
// 用法：node .case-tmp/scope/print-vars.mjs [工程路径]
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { unpackProject } = await import(pathToFileURL(path.join(root, 'src', 'project', 'project-file.js')).href);
const FILE = process.argv[2] || path.join(root, 'cases', '示波器（示波器音乐冠军）.pdraw');
const { doc } = unpackProject(new Uint8Array(fs.readFileSync(FILE)));
console.log(path.basename(FILE));
for (const f of doc.f || []) {
  const vars = Object.fromEntries(Object.entries(f.vars || {}).map(([k, v]) => [k, (v && typeof v === 'object') ? v.b : v]));
  const keys = ['winMs', 'segMs', 'segsMax', 'ageMix', 'velPow', 'tauMs', 'cutExp', 'samples', 'sampPerSeg', 'lineW', 'bright', 'slopeRef', 'gain', 'size', 'on'];
  console.log(`  ${f.id} ${f.name}  on=${f.on ?? '-'}`);
  console.log('    ' + keys.filter((k) => k in vars).map((k) => `${k}=${vars[k]}`).join('  '));
}
for (const a of doc.audios || []) console.log(`  audio ${a.name} st=${a.st || 0} durMs=${(a.durMs / 1000).toFixed(2)}s fmt=${a.fmt}`);
