// 用临时浏览器配置测完整编辑器。运行条件与结果见 docs/preview-performance.md。
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const server = await createServer({ server: { host: '127.0.0.1', port: 5724, hmr: false } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-webgl'] });
  const page = await browser.newPage({ viewport: { width: 1536, height: 960 }, locale: 'zh-CN' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForFunction(() => window.__pe);
  await page.locator('.welcome-new-project').click();
  await page.locator('.ui-modal-overlay input').first().press('Enter');
  await page.waitForFunction(() => window.__pe.state.hasProject && !document.querySelector('.welcome-overlay'));
  const info = await page.evaluate(() => {
    const gl = window.__pe.scene.renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return { gpu: gl.getParameter(ext?.UNMASKED_RENDERER_WEBGL || gl.RENDERER), dpr: devicePixelRatio };
  });
  console.log(browser.version(), info);
  for (let round = 1; round <= 3; round++) {
    const rows = await page.evaluate(async () => {
      const { scene, state, preview, effects } = window.__pe;
      const rows = [];
      function summary(time) {
        time.sort((a, b) => a - b);
        const mean = time.reduce((a, b) => a + b, 0) / time.length;
        return {
          mean: +mean.toFixed(3), p50: +time[time.length / 2].toFixed(2),
          p95: +time[Math.ceil(time.length * 0.95) - 1].toFixed(2),
        };
      }
      for (const [kind, layers, count] of [['shield', 1, 2000], ['shield', 12, 400], ['static', 12, 2000]]) {
        state.time = 0;
        state.effects.length = 0;
        for (let i = 0; i < layers; i++) {
          const { effect } = effects.insertTemplate('shield', { params: { count, duration: 12000, color: '#ffffff' } });
          if (kind === 'static') {
            effect.layers = [{
              kind: 'script', enabled: true, blend: i % 2 ? 'normal' : 'additive',
              source: `func setup() { for (let i = 0; i < ${count}; i++) { this.spawn({ pos: [i * 0.001, 0, 0] }) } }`,
            }];
          }
        }
        const particles = count * layers;
        for (const moving of [true, false]) {
          const samples = [];
          for (let i = 0; i < 100; i++) {
            if (moving) state.time += 16.67;
            const start = performance.now();
            const result = preview.refresh();
            const elapsed = performance.now() - start;
            if (result.count !== particles || result.errors.length) throw Error(result.errors.join(', ') || 'particle count mismatch');
            if (i >= 20) samples.push(elapsed);
          }
          rows.push({ particles, stage: moving ? 'refresh' : 'paused', ...summary(samples) });
        }
        state.time = 0;
        state.playing = true;
        let last = performance.now();
        const frames = [];
        for (let i = 0; i < 160; i++) {
          await new Promise(requestAnimationFrame);
          const now = performance.now();
          if (i >= 40) frames.push(now - last);
          last = now;
        }
        if (!state.playing || !state.time || preview.count() !== particles || preview.errors().length) {
          throw Error('playback failed');
        }
        state.playing = false;
        rows.push({ particles, stage: 'frame', ...summary(frames), calls: scene.renderer.info.render.calls,
          fps: +(1000 * frames.length / frames.reduce((a, b) => a + b, 0)).toFixed(1) });
      }
      return rows;
    });
    // 暂停时悬停视口，普通和加法两组静态粒子都应继续复用原来的几何缓冲。
    const buffers = await page.evaluateHandle(() => {
      const { scene } = window.__pe;
      return [scene.previewPoints.geometry, scene.previewAdditivePoints.geometry];
    });
    const canvas = await page.evaluate(() => {
      const box = window.__pe.scene.renderer.domElement.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    });
    await page.mouse.move(canvas.x - 80, canvas.y);
    await page.mouse.move(canvas.x + 80, canvas.y, { steps: 10 });
    const stable = await page.evaluate(([normal, additive]) => {
      const { scene, preview } = window.__pe;
      return preview.count() === 24000 && normal === scene.previewPoints.geometry &&
        additive === scene.previewAdditivePoints.geometry;
    }, buffers);
    await buffers.dispose();
    if (!stable) throw Error('hover rebuilt static geometry');
    if (errors.length) throw Error(errors.join('\n'));
    console.log('Round', round);
    console.table(rows);
  }
} finally {
  await browser?.close();
  await server.close();
}
