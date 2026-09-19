// 可视化验收截图：无头 Chrome 走 CDP（Node 22 自带 WebSocket，零依赖）打开 dev 应用，
// 依次截「初始界面 / 魔法阵模板 / 时间推进后」，并收集页面 console 错误。
// 用法：先 `npm run dev`，再 `node bench/capture.mjs [devUrl] [outDir]`（默认 5173 / bench）。
// 无 GPU 环境自动走 WebGL2 软件渲染回退；`--enable-unsafe-webgpu` 用于尝试 WebGPU 路径。

import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';

const DEV_URL = process.argv[2] || 'http://127.0.0.1:5173';
const OUT = process.argv[3] || 'bench';
const NO_WEBGPU = process.argv.includes('--no-webgpu');   // WebGL 回退模式：不传 enable-unsafe-webgpu
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const chromePath = existsSync(CHROME) ? CHROME : (existsSync(EDGE) ? EDGE : null);
if (!chromePath) { console.error('找不到 Chrome/Edge'); process.exit(2); }

const port = 9223;

const chromeArgs = [
  `--remote-debugging-port=${port}`,
  '--headless=new',
  `--user-data-dir=${join(tmpdir(), 'pe-capture-' + Date.now())}`,
  '--no-first-run', '--no-default-browser-check',
  '--window-size=1600,1000',
  'about:blank',
];
if (!NO_WEBGPU) chromeArgs.splice(5, 0, '--enable-unsafe-webgpu');
else chromeArgs.splice(5, 0, '--disable-features=WebGPU,WebGPUService');   // 强制 WebGL 回退
const proc = spawn(chromePath, chromeArgs, { stdio: 'ignore' });

let page = null;
for (let i = 0; i < 40 && !page; i++) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/list`);
    const targets = await r.json();
    page = targets.find((t) => t.type === 'page') || null;
  } catch { /* chrome 还没就绪 */ }
  if (!page) await sleep(500);
}
if (!page) { console.error('CDP 连不上'); proc.kill(); process.exit(2); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
const pending = new Map();
let idc = 0;
const errors = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params.exceptionDetails;
    errors.push('exception: ' + (d.exception && d.exception.description ? d.exception.description : d.text));
  } else if (m.method === 'Runtime.consoleAPICalled') {
    errors.push('console.' + m.params.type + ': ' + m.params.args.map((a) => (a.value != null ? a.value : (a.description || ''))).join(' '));
  } else if (m.method === 'Log.entryAdded') {
    errors.push('log.' + m.params.entry.level + ': ' + m.params.entry.text);
  }
};
const send = (method, params = {}) => new Promise((res) => {
  const id = ++idc;
  pending.set(id, res);
  ws.send(JSON.stringify({ id, method, params }));
});
await new Promise((res) => { ws.onopen = res; });
await send('Runtime.enable');
await send('Log.enable');
await send('Page.enable');
await send('Page.navigate', { url: DEV_URL });

async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, name), Buffer.from(r.result.data, 'base64'));
  console.log('saved', join(OUT, name));
}
async function evalJs(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  return r.result && r.result.result ? r.result.result.value : null;
}

// 等应用加载 + 渲染器初始化（WebGPU 尝试 + 回退）
await sleep(9000);
await shot('shot-initial.png');

const ins = await evalJs(`(() => {
  try {
    const r = window.__pe && window.__pe.effects.insertTemplate('magic-circle');
    return JSON.stringify({ hasBridge: !!window.__pe, ok: r && r.ok, reason: r && r.reason });
  } catch (e) { return 'threw: ' + (e && e.message); }
})()`);
console.log('insert magic-circle:', ins);
await sleep(1500);
await shot('shot-magic-circle.png');

const t2 = await evalJs(`(() => {
  try {
    const s = window.__pe && window.__pe.state;
    if (s) s.time = 2000;
    return 'ok';
  } catch (e) { return 'threw: ' + (e && e.message); }
})()`);
console.log('set time 2000:', t2);
await sleep(1200);
await shot('shot-magic-circle-t2s.png');

const fps = await evalJs(`(() => {
  try {
    const el = document.querySelector('#fps') || document.querySelector('[data-fps]');
    return el ? el.textContent : (document.body.innerText.match(/FPS[^\\n]{0,40}/) || [null])[0];
  } catch (e) { return 'threw'; }
})()`);
console.log('fps info:', fps);

const renderInfo = await evalJs(`(() => {
  try {
    const r = window.__pe && window.__pe.scene && window.__pe.scene.renderer;
    if (!r || !r.info) return 'no renderer info';
    const i = r.info;
    return JSON.stringify({
      render: { calls: i.render.calls, triangles: i.render.triangles, points: i.render.points, lines: i.render.lines },
      compute: i.compute ? i.compute.calls : 0,
      memoryTextures: i.memory.textures,
      memoryGeometries: i.memory.geometries,
    });
  } catch (e) { return 'threw: ' + (e && e.message); }
})()`);
console.log('render info:', renderInfo);

// 探测 GPU compute 是否真的在跑（帧末 info 被重置，需要在帧间计数）
const computeProbe = await evalJs(`(() => new Promise((res) => {
  try {
    const info0 = window.__pe.gpuInfo();
    const r = window.__pe.scene.renderer;
    let c = 0;
    const orig = r.compute.bind(r);
    r.compute = (...a) => { c++; return orig(...a); };
    window.__pe.state.time = 500;
    const out = window.__pe.refreshPreview();
    setTimeout(() => {
      r.compute = orig;
      res(JSON.stringify({ gpuInfo0: info0, gpuInfo1: window.__pe.gpuInfo(), computeCalls: c, refreshCount: out && out.count, errors: (out && out.errors) || [] }));
    }, 50);
  } catch (e) { res('threw: ' + (e && e.message)); }
}))()`);
console.log('compute probe:', computeProbe);

// 预览缓冲实况：GPU 预览网格的粒子存储缓冲 + CPU 预览几何的点数
const bufferProbe = await evalJs(`(() => {
  try {
    const s = window.__pe.scene;
    const gpuGroup = s.scene.getObjectByName('gpuEffectPreviews');
    const meshes = gpuGroup ? gpuGroup.children : [];
    const info = window.__pe.gpuInfo();
    const rr = window.__pe.scene.renderer;
    const cpuPreview = (s.previewPoints && s.previewPoints.geometry.getAttribute('aPosition'))
      ? s.previewPoints.geometry.getAttribute('aPosition').count : -1;
    const cpuAdditive = (s.previewAdditivePoints && s.previewAdditivePoints.geometry.getAttribute('aPosition'))
      ? s.previewAdditivePoints.geometry.getAttribute('aPosition').count : -1;
    return JSON.stringify({
      gpuInfo: info,
      rendererInitialized: !!rr.initialized,
      backendName: rr.backend ? (rr.backend.isWebGPUBackend ? 'webgpu' : 'webgl') : 'none',
      gpuMeshCount: meshes.length,
      gpuMeshCounts: meshes.map(m => m.count),
      cpuPreviewPoints: cpuPreview,
      cpuAdditivePoints: cpuAdditive,
    });
  } catch (e) { return 'threw: ' + (e && e.message); }
})()`);
console.log('buffer probe:', bufferProbe);

// 20w 基准 smoke（无头 SwiftShader，数字仅供参考，不作验收）
const benchSmoke = await evalJs(`(async () => {
  try {
    const r = await window.__benchGpu20w({ frames: 60 });
    return JSON.stringify(r);
  } catch (e) { return 'threw: ' + (e && e.message); }
})()`);
console.log('bench smoke:', benchSmoke);

// 直接驱动一个 GPU 发射器预览实例（不走模板），验证 setup/process/prune compute 在真后端上跑通
const directProbe = await evalJs(`(() => {
  try { return JSON.stringify(window.__pe.gpuProbe()); }
  catch (e) { return 'threw: ' + (e && e.message); }
})()`);
console.log('direct gpu preview probe:', directProbe);

const layerProbe = await evalJs(`(() => {
  try { return JSON.stringify(window.__pe.gpuProbeLayer()); }
  catch (e) { return 'threw: ' + (e && e.message); }
})()`);
console.log('layer probe:', layerProbe);

const scriptProbe = await evalJs(`(() => {
  try { return JSON.stringify(window.__pe.gpuProbeScript()); }
  catch (e) { return 'threw: ' + (e && e.message); }
})()`);
console.log('script gpu probe:', scriptProbe);

console.log('console errors:', JSON.stringify(errors, null, 1));
ws.close();
proc.kill();