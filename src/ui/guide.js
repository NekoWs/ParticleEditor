// 新手指引：顶栏「帮助」菜单 + 分步引导（tour）+ 「教程」面板。
// tour 全程锁 UI：遮罩由四块拼成，中间留出当前高亮目标可点；引导自己的按钮始终可点。
// 进度存在 localStorage('pdraw-guide')：{ tour:'done'|'skipped', steps:{id:'done'|'skipped'}, chapters:[...] }。

import { t, tf, applyI18nDom } from '../core/i18n.js';
import { state } from '../core/constants.js';
import { onRowScaleChange } from './row-scale.js';
import { modalAlert, modalConfirm } from './ui.js';
import { ensurePanelOpen } from './workspace.js';
import { TOUR_STEPS, tourTick } from './guide-steps.js';
import { GUIDE_CHAPTERS, GUIDE_VIDEO_URLS } from './guide-content.js';
import { GUIDE_KINDS, GUIDE_PROP_DEFS, GUIDE_EXTRA_DEFS } from '../core/guide-prop-defs.js';
import { guideFigure } from './guide-figures.js';
import { GUIDE_ENABLED } from '../core/features.js';

const LS_KEY = 'pdraw-guide';

/* —— 进度 —— */

function readProgress() {
  try {
    const o = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    return o && typeof o === 'object' ? o : {};
  } catch (e) { return {}; }
}
function writeProgress(p) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(p)); } catch (e) { /* 隐私模式等：忽略 */ }
}
export function guideTourDone() {
  const p = readProgress();
  return p.tour === 'done' || p.tour === 'skipped';
}
export function resetGuideProgress() {
  writeProgress({});
  readMark = null;
  renderPanel();
}

/* —— 帮助菜单 —— */

function injectHelpMenu() {
  const menubar = document.querySelector('.menubar');
  if (!menubar || document.getElementById('menu-help')) return;
  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.innerHTML = `
    <button class="menu-btn" data-menu="help" data-i18n="menu.help">帮助</button>
    <div class="dropdown" id="menu-help">
      <button class="dd-item guide-only" id="help-tour"><span data-i18n="guide.menuTour">开始引导</span></button>
      <button class="dd-item guide-only" id="help-panel"><span data-i18n="guide.menuPanel">打开教程</span></button>
      <div class="dd-sep guide-only"></div>
      <button class="dd-item" id="help-example"><span data-i18n="guide.menuExample">打开示例工程…</span></button>
      <div class="dd-sep guide-only"></div>
      <button class="dd-item guide-only" id="help-reset"><span data-i18n="guide.menuReset">重置引导进度</span></button>
    </div>`;
  menubar.appendChild(menu);
  applyI18nDom(menu);

  document.getElementById('help-example').addEventListener('click', () => {
    closeAllMenus();
    import('./examples.js').then((m) => m.openExampleWindow()).catch(() => {});
  });

  // 引导停用：菜单项留在代码里（恢复只需改 core/features.js），界面上先藏起来，
  // 帮助菜单只保留与引导无关的「打开示例工程」。
  if (!GUIDE_ENABLED) {
    menu.querySelectorAll('.guide-only').forEach((n) => { n.hidden = true; });
    return;
  }

  document.getElementById('help-tour').addEventListener('click', () => { closeAllMenus(); startTour(); });
  document.getElementById('help-panel').addEventListener('click', () => { closeAllMenus(); openGuidePanel(); });
  document.getElementById('help-reset').addEventListener('click', () => {
    closeAllMenus();
    modalConfirm(t('guide.menuReset'), t('guide.resetMsg')).then((ok) => {
      if (!ok) return;
      resetGuideProgress();
      void modalAlert(t('guide.menuReset'), t('guide.resetDone'));
    });
  });
}

function closeAllMenus() {
  document.querySelectorAll('.menu.open').forEach((m) => m.classList.remove('open'));
}

// 打开「教程」面板（停靠区没有就按默认停靠位打开）
export function openGuidePanel() {
  if (!GUIDE_ENABLED) return;
  ensurePanelOpen('guide');
  holdWelcomeForReading();
  renderPanel();
}

// 欢迎页是不透明的全屏层，盖在停靠面板之上：在欢迎页读教程时先把它让开，
// 教程面板一收起（或已经建了工程）就还回来。
let welcomeHeld = false;
let welcomeTimer = 0;

function holdWelcomeForReading() {
  if (!document.querySelector('.welcome-overlay')) return;
  // 教程面板没开着就别动欢迎页，否则会闪一下
  const pane = document.getElementById('pane-guide');
  if (!pane || !pane.closest('.ws-group, .ws-float')) return;
  document.body.classList.add('guide-reading');
  welcomeHeld = true;
  if (welcomeTimer) return;
  welcomeTimer = setInterval(() => {
    if (!welcomeHeld) { clearInterval(welcomeTimer); welcomeTimer = 0; return; }
    const p = document.getElementById('pane-guide');
    const mounted = !!(p && p.closest('.ws-group, .ws-float'));
    if (state.hasProject || !mounted) {
      document.body.classList.remove('guide-reading');
      welcomeHeld = false;
      clearInterval(welcomeTimer);
      welcomeTimer = 0;
    }
  }, 400);
}

// 仅供 workspace 的面板刷新钩子调用：只重画内容，绝不能再回头调 ensurePanelOpen，
// 否则 refreshPanelHook → openGuidePanel → ensurePanelOpen → refreshPanelHook 会无限循环、把工作区刷爆。
export function refreshGuidePanel() {
  renderPanel();
}

/* —— 分步引导 —— */

let root = null;
const masks = [];
let holeEl = null;
let bubbleEl = null;
let tour = null;
let pollTimer = 0;

export function guideTourActive() { return !!tour; }

const el = (tag, cls) => { const n = document.createElement(tag); if (cls) n.className = cls; return n; };

function buildTourDom() {
  root = el('div', 'guide-root');
  for (let i = 0; i < 4; i++) { const m = el('div', 'guide-mask'); masks.push(m); root.appendChild(m); }
  holeEl = el('div', 'guide-hole');
  root.appendChild(holeEl);
  bubbleEl = el('div', 'guide-bubble');
  root.appendChild(bubbleEl);
  document.body.appendChild(root);
}

function setRect(node, x, y, w, h) {
  if (w <= 0 || h <= 0) { node.style.display = 'none'; return; }
  if (node.style.display === 'none') node.style.display = '';
  const v = [Math.round(x), Math.round(y), Math.round(w), Math.round(h)].join(',');
  if (node._rect === v) return;
  node._rect = v;
  node.style.left = Math.round(x) + 'px';
  node.style.top = Math.round(y) + 'px';
  node.style.width = Math.round(w) + 'px';
  node.style.height = Math.round(h) + 'px';
}

// 步骤目标：可以是元素，也可以是 { el, rect } —— 后者用于「洞要同时罩住两块 UI」的场合
// （例如展开的菜单：只罩按钮的话，鼠标停在按钮上会因为按钮被遮罩盖住而触发 mouseleave，菜单又被收起）
function currentTarget() {
  const st = TOUR_STEPS[tour.i];
  let v = null;
  try { v = st.target(); } catch (e) { v = null; }
  if (!v) return null;
  if (v.rect) {
    const r = v.rect;
    if (!r || r.width <= 0 || r.height <= 0) return null;
    return { node: v.el || null, r };
  }
  if (!v.isConnected) return null;
  const r = v.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return { node: v, r };
}

// 目标在可视区外时先滚进来：时间轴左轨是可滚动的，展开到分量行后目标常常在视野之外
function revealTarget() {
  const hit = currentTarget();
  if (!hit || !hit.node) return;
  const r = hit.node.getBoundingClientRect();
  const vh = window.innerHeight, vw = window.innerWidth;
  if (r.top >= 0 && r.bottom <= vh && r.left >= 0 && r.right <= vw) return;
  try { hit.node.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { /* 忽略 */ }
}

const PAD = 6;

function layout() {
  if (!tour || !root) return;
  const vw = window.innerWidth, vh = window.innerHeight;
  const hit = currentTarget();
  if (!hit) {
    // 目标找不到：整屏遮罩，气泡居中，避免静默卡住
    setRect(masks[0], 0, 0, vw, vh);
    setRect(masks[1], 0, 0, 0, 0);
    setRect(masks[2], 0, 0, 0, 0);
    setRect(masks[3], 0, 0, 0, 0);
    setRect(holeEl, 0, 0, 0, 0);
    placeBubble(null);
    return;
  }
  const x = Math.max(0, hit.r.left - PAD), y = Math.max(0, hit.r.top - PAD);
  const w = Math.min(vw - x, hit.r.width + PAD * 2), h = Math.min(vh - y, hit.r.height + PAD * 2);
  setRect(masks[0], 0, 0, vw, y);
  setRect(masks[1], 0, y + h, vw, Math.max(0, vh - y - h));
  setRect(masks[2], 0, y, x, h);
  setRect(masks[3], x + w, y, Math.max(0, vw - x - w), h);
  setRect(holeEl, x, y, w, h);
  placeBubble({ x, y, w, h });
}

function placeBubble(box) {
  if (!bubbleEl) return;
  const vw = window.innerWidth, vh = window.innerHeight;
  const narrow = vw <= 1024;
  const bw = bubbleEl.offsetWidth || 300;
  const bh = bubbleEl.offsetHeight || 160;
  bubbleEl.style.left = '';
  bubbleEl.style.right = '';
  bubbleEl.style.top = '';
  bubbleEl.style.bottom = '';
  bubbleEl.style.width = '';
  if (narrow) {
    bubbleEl.style.left = '8px';
    bubbleEl.style.right = '8px';
    bubbleEl.style.width = 'auto';
    // 目标在上半屏就贴底，否则贴顶，避免遮住目标
    if (!box || box.y + box.h / 2 < vh / 2) bubbleEl.style.bottom = '8px';
    else bubbleEl.style.top = '8px';
    return;
  }
  if (!box) {
    bubbleEl.style.left = Math.round((vw - bw) / 2) + 'px';
    bubbleEl.style.top = Math.round((vh - bh) / 2) + 'px';
    return;
  }
  // 优先放目标下方，放不下放上方，再放不下就放右侧
  let left = Math.min(Math.max(8, box.x + box.w / 2 - bw / 2), vw - bw - 8);
  let top = box.y + box.h + 10;
  if (top + bh > vh - 8) {
    const above = box.y - bh - 10;
    if (above >= 8) top = above;
    else { top = Math.min(Math.max(8, box.y), vh - bh - 8); left = Math.min(box.x + box.w + 10, vw - bw - 8); }
  }
  bubbleEl.style.left = Math.round(left) + 'px';
  bubbleEl.style.top = Math.round(top) + 'px';
}

function renderBubble() {
  if (!bubbleEl || !tour) return;
  const st = TOUR_STEPS[tour.i];
  const label = st.sub ? tf('guide.subStep', st.step, st.sub, st.subCount) : tf('guide.step', st.step);
  bubbleEl.innerHTML = '';
  const title = el('div', 'guide-bubble-title');
  title.textContent = label;
  bubbleEl.appendChild(title);
  const body = el('div', 'guide-bubble-body');
  body.textContent = t(st.body);
  bubbleEl.appendChild(body);

  const wait = el('div', 'guide-bubble-wait');
  bubbleEl.appendChild(wait);

  const row = el('div', 'guide-bubble-row');
  const skip = el('button', 'guide-btn ghost tiny');
  skip.type = 'button';
  skip.textContent = t('guide.skipStep');
  skip.addEventListener('click', () => { recordStep('skipped'); nextStep(); });
  const quit = el('button', 'guide-btn ghost tiny quit');
  quit.type = 'button';
  quit.textContent = t('guide.exit');
  quit.addEventListener('click', () => endTour('skipped'));
  const prev = el('button', 'guide-btn ghost');
  prev.type = 'button';
  prev.textContent = t('guide.prev');
  prev.disabled = tour.i === 0;
  prev.addEventListener('click', prevStep);
  const next = el('button', 'guide-btn next');
  next.type = 'button';
  next.textContent = tour.i === TOUR_STEPS.length - 1 ? t('guide.finish') : t('guide.next');
  next.addEventListener('click', nextStep);
  const spacer = el('div', 'spacer');
  row.appendChild(skip);
  row.appendChild(quit);
  row.appendChild(spacer);
  row.appendChild(prev);
  row.appendChild(next);
  bubbleEl.appendChild(row);

  const keys = el('div', 'guide-keys');
  keys.textContent = t('guide.keysHint');
  bubbleEl.appendChild(keys);
}

function updateBubbleState() {
  if (!bubbleEl || !tour) return;
  const st = TOUR_STEPS[tour.i];
  let ok = true;
  if (st.check) { try { ok = !!st.check(); } catch (e) { ok = false; } }
  const next = bubbleEl.querySelector('.guide-btn.next');
  if (next) next.disabled = !ok;
  const wait = bubbleEl.querySelector('.guide-bubble-wait');
  if (wait) {
    // 需要动手的步骤完成后明确提示「还要点下一步」，避免看起来像卡住或自动跳走
    const text = ok
      ? (st.check && !st.autoNext ? t('guide.doneHint') : '')
      : (st.waitKey ? t(st.waitKey) : t('guide.waitAction'));
    if (wait.textContent !== text) wait.textContent = text;
    wait.hidden = !text;
  }
  return ok;
}

function poll() {
  if (!tour) return;
  tourTick();
  const st = TOUR_STEPS[tour.i];
  const wasOk = tour.lastOk !== false;
  const ok = updateBubbleState();
  // 从「未完成」变为「完成」时把整体重排一次（有些完成动作会改变布局）
  if (ok && !wasOk) layout();
  tour.lastOk = ok;

  // 目标消失（例如鼠标滑出菜单区域让菜单收起）：先做收尾、再退回上一步重来，
  // 而不是只剩「跳过」。收尾（onLost）很重要：退回上一步后如果目标又立刻满足，
  // 就会和 autoNext 来回踢皮球。
  const hasTarget = !!currentTarget();
  if (!ok && st.backOnLost && !hasTarget) {
    if (typeof st.onLost === 'function') { try { st.onLost(); } catch (e) { /* 忽略 */ } }
    enterStep(tour.i - 1);
    return;
  }

  // 菜单类步骤一满足就自动前进：用户移向「下一步」时鼠标会离开菜单、让它又收起
  if (st.autoNext && ok) { recordStep('done'); enterStep(tour.i + 1); return; }

  if (!ok && !currentTarget()) {
    const wait = bubbleEl && bubbleEl.querySelector('.guide-bubble-wait');
    if (wait) wait.textContent = t('guide.missing');
  }
  layout();
}

function recordStep(status) {
  if (!tour) return;
  const st = TOUR_STEPS[tour.i];
  const id = st.sub ? st.step + '.' + st.sub : String(st.step);
  tour.record[id] = status;
}

function enterStep(i) {
  if (!tour) return;
  if (i >= TOUR_STEPS.length) { endTour('done'); return; }
  if (i < 0) i = 0;
  tour.i = i;
  tour.lastOk = null;
  const st = TOUR_STEPS[tour.i];
  if (st.prepare) { try { st.prepare(); } catch (e) { /* 准备失败按目标缺失处理 */ } }
  revealTarget();
  renderBubble();
  layout();
  // 面板/弹窗布局稳定后再定位一次
  const at = i;
  setTimeout(() => {
    if (!tour || tour.i !== at) return;
    revealTarget();
    renderBubble();
    layout();
    updateBubbleState();
  }, 260);
}

function nextStep() {
  if (!tour) return;
  // 用轮询到的最新状态判定「完成 / 跳过」：点「下一步」这个动作本身可能让目标状态失效
  // （例如点它会关闭上一个步骤要求打开的菜单），当场重算会误判为跳过。
  const ok = tour.lastOk == null ? updateBubbleState() : tour.lastOk;
  recordStep(ok ? 'done' : 'skipped');
  enterStep(tour.i + 1);
}
function prevStep() {
  if (!tour) return;
  enterStep(tour.i - 1);
}

function startIndex() {
  if (!state.hasProject) return 0;
  const i = TOUR_STEPS.findIndex((s) => s.step === 4);
  return i < 0 ? 0 : i;
}

export function startTour() {
  if (!GUIDE_ENABLED) return;
  if (tour) return;
  buildTourDom();
  tour = { i: 0, record: {}, lastOk: null };
  document.body.classList.add('guide-lock');
  window.addEventListener('keydown', onTourKey, true);
  enterStep(startIndex());
  pollTimer = setInterval(poll, 120);
}

function onTourKey(ev) {
  if (!tour) return;
  if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); endTour('skipped'); return; }
  if (ev.key === 'ArrowRight') { ev.preventDefault(); ev.stopPropagation(); nextStep(); return; }
  if (ev.key === 'ArrowLeft') { ev.preventDefault(); ev.stopPropagation(); prevStep(); return; }
  // 锁键盘：但弹窗与输入框里要能打字（第 3 步命名、第 8.1 步输值）
  const ae = document.activeElement;
  const typing = !!document.querySelector('.ui-modal-overlay .ui-modal') ||
    (ae && (/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) || ae.isContentEditable));
  if (!typing) ev.stopPropagation();
}

function endTour(status) {
  if (!tour) return;
  const p = readProgress();
  const ids = Object.keys(tour.record);
  p.tour = ids.some((id) => tour.record[id] === 'skipped') ? 'skipped' : (status === 'skipped' ? 'skipped' : 'done');
  p.steps = Object.assign({}, p.steps || {}, tour.record);
  writeProgress(p);
  cleanupTour();
}

function cleanupTour() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = 0; }
  window.removeEventListener('keydown', onTourKey, true);
  document.body.classList.remove('guide-lock');
  if (root) { root.remove(); root = null; }
  masks.length = 0;
  holeEl = null;
  bubbleEl = null;
  tour = null;
}

// 首次启动（还没有工程、也没完成过引导）自动开始
export function maybeAutoStartTour() {
  if (!GUIDE_ENABLED) return;
  // 教程面板如果是工作区恢复出来的，欢迎页同样要让位（否则它盖在面板上，目录点不动）
  holdWelcomeForReading();
  if (guideTourDone()) return;
  startTour();
}

/* —— 教程面板 —— */

let readMark = null;
let activeChapter = null;

function readChapters() {
  const p = readProgress();
  return Array.isArray(p.chapters) ? p.chapters : [];
}
function markChapterRead(id) {
  const p = readProgress();
  const list = Array.isArray(p.chapters) ? p.chapters.slice() : [];
  if (!list.includes(id)) { list.push(id); p.chapters = list; writeProgress(p); }
  readMark = list;
}

function blockEl(b) {
  if (b.k) { const p = el('p', ''); p.textContent = t(b.k); return p; }
  if (b.h) { const h = el('h3', ''); h.textContent = t(b.h); return h; }
  if (b.h4) { const h = el('h4', ''); h.textContent = t(b.h4); return h; }
  if (b.note) { const d = el('div', 'guide-note'); d.textContent = t(b.note); return d; }
  if (b.ul) {
    const ul = el('ul', '');
    for (const k of b.ul) { const li = el('li', ''); li.textContent = t(k); ul.appendChild(li); }
    return ul;
  }
  if (b.pair) {
    const wrap = el('div', '');
    const s = el('p', 'guide-symptom');
    s.textContent = '「' + t(b.pair[0]) + '」';
    const r = el('p', '');
    r.textContent = t(b.pair[1]);
    wrap.appendChild(s); wrap.appendChild(r);
    return wrap;
  }
  if (b.fig) {
    const fig = el('div', 'guide-fig');
    fig.appendChild(guideFigure(b.fig));
    const cap = el('div', 'guide-fig-cap');
    cap.textContent = t(b.cap || ('guide.fig.' + b.fig));
    fig.appendChild(cap);
    return fig;
  }
  return null;
}

function renderPropsTable() {
  const wrap = el('div', '');
  for (const kind of GUIDE_KINDS) {
    const h = el('h3', '');
    h.textContent = t(kind.label);
    wrap.appendChild(h);
    const table = el('table', 'guide-table');
    const thead = el('thead', '');
    const hr = el('tr', '');
    for (const k of ['guide.tbl.prop', 'guide.tbl.comps', 'guide.tbl.range', 'guide.tbl.desc']) {
      const th = el('th', ''); th.textContent = t(k); hr.appendChild(th);
    }
    thead.appendChild(hr); table.appendChild(thead);
    const tb = el('tbody', '');
    const rows = [...kind.props.map((p) => [p, GUIDE_PROP_DEFS[p]]), ...kind.extra.map((p) => [p, GUIDE_EXTRA_DEFS[p]])];
    for (const [key, def] of rows) {
      if (!def) continue;
      const tr = el('tr', '');
      const c1 = el('td', 'mono'); c1.textContent = def.label ? t(def.label) : key;
      const c2 = el('td', 'mono'); c2.textContent = def.comps && def.comps.length ? def.comps.join(' / ') : '—';
      const c3 = el('td', 'mono'); c3.textContent = def.def != null ? def.def : '—';
      const c4 = el('td', ''); c4.textContent = def.desc ? t(def.desc) : '';
      tr.appendChild(c1); tr.appendChild(c2); tr.appendChild(c3); tr.appendChild(c4);
      tb.appendChild(tr);
    }
    table.appendChild(tb);
    wrap.appendChild(table);
  }
  return wrap;
}

function renderChapter(ch) {
  const box = el('div', 'guide-body-inner');
  const title = el('h2', 'guide-ch-title');
  title.textContent = t(ch.title);
  box.appendChild(title);
  if (ch.props) {
    box.appendChild(renderPropsTable());
  } else if (ch.pending) {
    const p = el('p', 'guide-note');
    p.textContent = t('guide.pending');
    box.appendChild(p);
  } else {
    for (const b of ch.blocks || []) {
      const node = blockEl(b);
      if (node) box.appendChild(node);
    }
  }
  const foot = el('div', 'guide-ch-foot');
  const video = el('div', 'guide-video');
  const url = GUIDE_VIDEO_URLS[ch.id];
  if (url) {
    const a = document.createElement('a');
    a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.textContent = t('guide.videoWatch');
    video.appendChild(a);
  } else {
    video.textContent = t('guide.videoSlot');
  }
  foot.appendChild(video);
  box.appendChild(foot);
  return box;
}

function renderPanel() {
  const host = document.getElementById('pane-guide');
  if (!host) return;
  if (!activeChapter) activeChapter = GUIDE_CHAPTERS[0].id;
  if (!readMark) readMark = readChapters();
  host.innerHTML = '';
  const wrap = el('div', 'guide-panel');

  const toc = el('div', 'guide-toc');
  for (const ch of GUIDE_CHAPTERS) {
    const b = el('button', 'guide-toc-item' + (ch.id === activeChapter ? ' active' : ''));
    b.type = 'button';
    const label = el('span', '');
    label.textContent = t(ch.title);
    b.appendChild(label);
    if (readMark.includes(ch.id)) {
      const ok = el('span', 'guide-toc-read');
      ok.textContent = '✓';
      b.appendChild(ok);
    }
    b.addEventListener('click', () => {
      activeChapter = ch.id;
      markChapterRead(ch.id);
      renderPanel();
    });
    toc.appendChild(b);
  }
  wrap.appendChild(toc);

  const body = el('div', 'guide-body');
  const ch = GUIDE_CHAPTERS.find((c) => c.id === activeChapter) || GUIDE_CHAPTERS[0];
  body.appendChild(renderChapter(ch));
  wrap.appendChild(body);

  host.appendChild(wrap);
}

/* —— 初始化 —— */

let themeHooked = false;

export function initGuide() {
  injectHelpMenu();
  // 引导停用时只保留帮助菜单（示例工程入口），不再画面板、也不挂主题/行高重绘
  if (!GUIDE_ENABLED) return;
  renderPanel();
  if (!themeHooked) {
    themeHooked = true;
    // 示意图用调色板取色、跟表格行高走，切主题/改行高要重画
    import('../core/palette.js').then((m) => m.onPaletteChange(() => renderPanel())).catch(() => {});
    onRowScaleChange(() => renderPanel());
  }
}
