// 生成 demo\ 成品：从 converge-cast 模板构建效果，产出编辑器工程 / 播放端文件 / 效果包。
// 单一来源：模板（src/effects/effect-templates.js）改了参数或脚本后，重跑一次即可刷新 demo。
// 用法：node scripts/gen-converge-demo.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildFromTemplate } from '../src/effects/effect-templates.js';
import { normalizeEffect, PROJECT_VERSION } from '../src/effects/effect-model.js';
import { packProject } from '../src/project/project-file.js';
import { exportEffectAsPdrawc } from '../src/effects/effect-export.js';
import { buildEffectPack } from '../src/effects/effect-pack.js';
import { generateKeyPair, KEY_ALG } from '../src/export/crypto.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'demo');
fs.mkdirSync(outDir, { recursive: true });

const effect = normalizeEffect(buildFromTemplate('converge-cast'));
const key = await generateKeyPair();

// .pdraw：v19 工程，只含这一条效果；key 写进工程，编辑器打开后直接用它导出（与 pdrawc 同源）
const doc = {
  v: PROJECT_VERSION,
  loop: false,
  g: {}, p: [], t: [], f: [], tex: [], guv: {},
  effects: [effect],
  timeline: { blocks: [] },
  key: { alg: KEY_ALG, private: key.private, public: key.public },
};
const pdraw = packProject(doc, []);
fs.writeFileSync(path.join(outDir, 'converge-cast.pdraw'), pdraw);

// .pdrawc：签名二进制，模组 /pdraw play 播放
const pdrawc = await exportEffectAsPdrawc(effect, { key });
fs.writeFileSync(path.join(outDir, 'converge-cast.pdrawc'), pdrawc);

// .pdpack：可编辑定义 + 可播放资产 + 签名，编辑器「导入」菜单直接收
const pack = await buildEffectPack({ effect, textures: {}, key, author: 'particle-editor', version: '1.0.0' });
if (!pack.ok) throw new Error(pack.error);
fs.writeFileSync(path.join(outDir, 'converge-cast.pdpack'), pack.bytes);

const size = (name) => fs.statSync(path.join(outDir, name)).size;
console.log('demo 成品已生成（' + outDir + '）：');
console.log('  converge-cast.pdraw  ' + size('converge-cast.pdraw') + ' bytes  编辑器工程');
console.log('  converge-cast.pdrawc ' + size('converge-cast.pdrawc') + ' bytes  播放端文件');
console.log('  converge-cast.pdpack ' + size('converge-cast.pdpack') + ' bytes  效果包');
console.log('效果：' + effect.name + '｜' + effect.duration + 'ms｜层数 ' + effect.layers.length);