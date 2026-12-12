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
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => matchMedia('(max-width: 700px)').matches);
  for (const selector of ['.topbar', '#tools', '#transport', '#timeline-tools', '.eff-panel']) {
    const overflow = await page.locator(selector).evaluate(node => node.scrollWidth - node.clientWidth);
    assert.ok(overflow <= 1, selector + ' overflow ' + overflow);
  }
  assert.deepEqual(errors, []);
  console.log('Studio interactions OK');
} finally {
  await browser?.close();
  await server.close();
}
