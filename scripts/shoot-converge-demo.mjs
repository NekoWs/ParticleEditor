// 汇聚施法分阶段预览截图（开发工具）：dev 服务器 + 本机 Edge 无头渲染。
// 用法（先跑一个 dev 服务器）：npx vite --port 5173 && node scripts/shoot-converge-demo.mjs
// 依赖：npm i --no-save --no-package-lock playwright-core（不写进工程依赖，纯本地工具）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'demo', 'preview');
fs.mkdirSync(outDir, { recursive: true });

const URL = 'http://localhost:5173/';
// 每个时刻：截图文件名 → 播放头毫秒
const SHOTS = [
  ['01-spawn.png', 500],
  ['02-converge.png', 1900],
  ['03-gulp.png', 2700],
  ['04-fire.png', 2865],
  ['05-beam.png', 3150],
  ['06-beam-far.png', 4000],
  ['07-calm.png', 5200],
];

const launch = async () => {
  for (const opts of [{ channel: 'msedge' }, { channel: 'chrome' }]) {
    try { return await chromium.launch({ ...opts, headless: true }); }
    catch (_) { /* 换下一个 */ }
  }
  throw new Error('找不到可用的 Edge/Chrome（playwright-core 需要本机已装其一）');
};

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto(URL, { waitUntil: 'load' });
// 等 dev 调试桥挂载（模块加载完才写 window.__pe）
await page.waitForFunction(() => window.__pe && window.__pe.effects && window.__pe.preview, null, { timeout: 30000 });

// 无工程时欢迎遮罩盖住视口：截图前摘掉（只动 DOM，不影响应用状态）
await page.evaluate(() => {
  const el = document.querySelector('.welcome-overlay');
  if (el) el.remove();
});

// 插入模板（默认参数）并选中
const r = await page.evaluate(() => window.__pe.effects.insertTemplate('converge-cast'));
if (!r || !r.ok) throw new Error('模板插入失败：' + JSON.stringify(r));

// 每个时刻：设播放头 → 刷新预览 → 等渲染循环画完 → 截视口
for (const [file, t] of SHOTS) {
  await page.evaluate((ms) => {
    window.__pe.state.time = ms;
    window.__pe.preview.refresh();
  }, t);
  await page.waitForTimeout(600);   // rAF 主循环 + 预览重算（万级粒子约几十毫秒）
  await page.evaluate(() => window.__pe.preview.refresh());
  await page.waitForTimeout(250);
  const shot = await page.locator('#viewport').screenshot({ path: path.join(outDir, file) });
  console.log(file + '  ' + (shot.length / 1024).toFixed(0) + ' KB  t=' + t + 'ms');
}

await browser.close();
console.log('预览截图已写入 ' + outDir);