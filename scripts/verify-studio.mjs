// 本地交互回归。安装 playwright-core 后运行 node scripts/verify-studio.mjs。
// 只使用临时浏览器上下文；需要已安装 Chrome 或 Edge。
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const server = await createServer({ server: { host: '127.0.0.1', port: 5724, hmr: false } });
let browser;

try {
  await server.listen();
  browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch({ channel: 'msedge' }));
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, locale: 'zh-CN' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const press = key => page.keyboard.press(key);
  const click = selector => page.locator(selector).click();
  const read = () => page.evaluate(() => {
    const { effects, selectedLayerIndex } = window.__pe.state;
    return { names: effects[0].layers.map(layer => layer.name), index: selectedLayerIndex };
  });
  await page.goto(server.resolvedUrls.local[0]);
  await click('[data-guide-preset="magic-circle"]');
  await page.locator('.ui-modal-overlay input').first().press('Enter');
  await page.waitForSelector('.welcome-overlay', { state: 'detached' });

  // 菜单、键盘和时间轴按钮应该作用于相同的图层。
  await page.locator('.tt-layer .tt-label').nth(1).click();
  await press('F2');
  await page.locator('#tl-tree .rename-input').fill('内侧');
  await press('Enter');
  await press('Control+d');
  const copy = await read();
  assert.equal(copy.index, 2);
  assert.equal(copy.names.length, 3);
  assert.equal(copy.names[1], '内侧');
  await click('#studio-move-up');
  assert.equal((await read()).index, 1);
  await click('#studio-undo');
  assert.deepEqual(await read(), copy);
  await click('#studio-redo');
  await press('Delete');
  await click('.ui-modal-overlay .ui-modal-btn.primary');
  await page.waitForFunction(() => window.__pe.state.effects[0].layers.length === 2);
  assert.equal((await read()).names[1], '内侧');

  // 选中另一层后验证打帧、播放头回显、单帧删除和撤销。
  await page.locator('.tt-layer .tt-label').first().click();
  const row = page.locator('#pane-effects [data-param="radius"]');
  const value = row.locator('input[type=number]');
  const diamond = row.locator('.eff-kf-btn');
  const keys = () => page.evaluate(() => window.__pe.state.effects[0].layers[0].tracks['placement.radius'].kf);
  await diamond.click();
  await press('ArrowRight');
  await row.locator('[aria-pressed="false"]').waitFor();
  await value.fill('5');
  await press('Tab');
  assert.deepEqual(await keys(), [[0, 2], [50, 5]]);
  await diamond.click();
  assert.deepEqual(await keys(), [[0, 2]]);
  await press('Control+z');
  assert.deepEqual(await keys(), [[0, 2], [50, 5]]);
  await press('ArrowLeft');
  await page.waitForFunction(() => document.querySelector('[data-param="radius"] input[type=number]').value === '2');

  // 专注预览切换后画布尺寸、工作区布局均需恢复。
  const width = () => page.locator('#viewport').evaluate(node => node.clientWidth);
  const original = await width();
  await press('Shift+Space');
  await page.waitForFunction(w => document.getElementById('viewport').clientWidth > w, original);
  await press('Escape');
  await page.waitForFunction(w => document.getElementById('viewport').clientWidth === w, original);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await click('#studio-focus');
  assert.ok(await width() > original);
  await click('#studio-focus');
  assert.equal(await width(), original);
  // 直接拖分隔条，再压窄窗口，桌面上选定的尺寸应能在还原窗口后恢复。
  async function drag(selector, dx, dy) {
    const { x, y, width, height } = await page.locator(selector).boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + dx, y + height / 2 + dy, { steps: 4 });
    await page.mouse.up();
  }
  async function checkLayout(target, width, height, minPreview) {
    await target.setViewportSize({ width, height });
    await target.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    const metrics = await target.evaluate(() => {
      const get = selector => document.querySelector(selector);
      const rect = selector => get(selector).getBoundingClientRect();
      const scroll = get('#tl-tree').scrollTop;
      const bars = ['.topbar', '.menubar', '#tools', '#transport', '#timeline-tools', '.eff-panel', '.layout'];
      return {
        overflow: bars.filter(s => get(s).scrollWidth > get(s).clientWidth + 1),
        offset: rect('.tt-row').top + scroll - rect('#tl-layers-canvas').top,
        preview: rect('#viewport').height,
        axisClear: rect('#axis-gizmo').bottom <= rect('#fps-counter').top || rect('#axis-gizmo').left >= rect('#fps-counter').right,
        slider: rect('.eff-range input[type="range"]').width,
        lane: rect('#timeline').width,
        inspector: rect('#area-right').width,
        dock: rect('#dock-bottom').height,
      };
    });
    const message = width + '×' + height + ' ' + JSON.stringify(metrics);
    assert.deepEqual(metrics.overflow, [], message);
    assert.ok(Math.abs(metrics.offset) < 1 && metrics.lane >= 150, message);
    assert.ok(metrics.preview >= minPreview && metrics.axisClear && metrics.slider >= 40, message);
    return metrics;
  }
  const initial = await checkLayout(page, 1366, 768, 380);
  await drag('#resize-handle-r', -145, 0);
  await drag('#tl-module-resize', 0, -140);
  await drag('#tl-tree-resize', 180, 0);
  const custom = await checkLayout(page, 1366, 768, 220);
  assert.ok(custom.inspector > initial.inspector + 120 && custom.dock > initial.dock + 120);
  assert.ok(custom.lane < initial.lane - 180);
  await checkLayout(page, 844, 390, 110);
  await checkLayout(page, 390, 844, 140);
  assert.deepEqual(await checkLayout(page, 1366, 768, 220), custom);
  await click('#dock-bottom [data-act="float"]');
  await page.setViewportSize({ width: 680, height: 420 });
  const floating = await page.locator('.ws-float').boundingBox();
  assert.ok(floating.x >= 0 && floating.y >= 0 && floating.x + floating.width <= 680 && floating.y + floating.height <= 420);
  await click('.ws-float-dock');
  await click('#dock-bottom [data-act="min"]');
  await click('.ws-icon[data-panel="timeline"]');
  assert.deepEqual(await checkLayout(page, 1366, 768, 220), custom);

  // 触屏的按钮更大，用英文检查真实的可用宽度和横屏菜单。
  const touch = await browser.newPage({
    viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce',
  });
  touch.on('pageerror', error => errors.push(error.message));
  await touch.addInitScript(() => localStorage.setItem('pdraw-lang', 'en'));
  await touch.goto(server.resolvedUrls.local[0]);
  await touch.locator('[data-guide-preset="magic-circle"]').tap();
  await touch.locator('.ui-modal-overlay input').first().press('Enter');
  await touch.waitForSelector('.welcome-overlay', { state: 'detached' });
  for (const size of [[390, 844, 200], [360, 740, 155], [320, 568, 100], [844, 390, 110], [568, 320, 60], [640, 360, 85]]) {
    await checkLayout(touch, ...size);
  }
  await touch.locator('.menubar .menu-btn').first().tap();
  const menu = await touch.locator('#menu-file').boundingBox();
  assert.ok(menu.y + menu.height <= 360);
  await touch.locator('[data-menu="window"]').tap();
  await touch.locator('#ws-custom-sub').tap();
  await touch.locator('#ws-manage').scrollIntoViewIfNeeded();
  await touch.locator('#ws-manage').tap({ trial: true });
  assert.deepEqual(errors, []);
  console.log('Studio interactions OK');
} finally {
  await browser?.close();
  await server.close();
}
