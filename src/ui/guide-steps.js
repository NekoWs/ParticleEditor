// 分步引导的步骤定义：高亮目标、文案键、实操校验与引导代劳的动作。
// 步骤数按 11 计；需要连做两个动作的步骤（8 打帧、9 回到 0 秒并播放、10 导出）拆成子步，
// 显示为「第 8 步（1/2）」。

import { state, setPropEnabled } from '../core/constants.js';
import { t } from '../core/i18n.js';
import { rebuildPoints } from '../core/animation.js';
import { refreshTimelineTree, tlTreeState } from './timeline-tree.js';
import { ensurePanelOpen } from './workspace.js';
import { refreshPropPanel } from './panels.js';
import { welcomeSelectTab } from './welcome.js';

export const TOUR_STEP_COUNT = 11;

// 引导期间的一次性状态锁存：某些「做过就算」的动作（播放、导出）只在轮询里能观察到
export const latch = { played: false, exportClicked: false, kf0: 0, baseVal: null };

function setPlayhead(ms) {
  state.time = ms;
  const el = document.getElementById('tl-time');
  if (el) {
    const s = (Math.round(ms) / 1000).toFixed(3);
    el.value = s;
    el.size = Math.max(1, s.length);
  }
  rebuildPoints(false);
  refreshTimelineTree(true);
}

// 打帧与「再播放一次」这两步要先停下播放，否则播放头一直在动
function pausePlayback() {
  if (!state.playing) return;
  state.playing = false;
  const b = document.getElementById('btn-play');
  if (b) b.textContent = t('timeline.play');
}

function firstFx() { return state.functions[0] || null; }
function fxKey() { const fx = firstFx(); return fx ? 'f:' + fx.id : null; }

function compInput(comp) {
  const k = fxKey();
  if (!k) return null;
  return document.querySelector('#tl-tree .tt-comp[data-owner="' + k + '"][data-prop="pos"] input.tt-val[data-comp="' + comp + '"]');
}

function addKfBtn() {
  const k = fxKey();
  if (!k) return null;
  return document.querySelector('#tl-tree .tt-comp[data-owner="' + k + '"][data-prop="pos"] .tt-add-kf[data-comp="x"]');
}

function posTrack() {
  const k = fxKey();
  if (!k) return null;
  return state.tracks.find(tr => tr.pr === 'pos.x' && tr.ids.includes(k)) || null;
}
function kfCount() { const tr = posTrack(); return tr ? (tr.kf || []).length : 0; }
// 播放头所在整数毫秒上的帧值；没有该帧返回 null
function kfValAt(ms) {
  const tr = posTrack();
  if (!tr) return null;
  const hit = (tr.kf || []).find(k => Math.round(k[0]) === ms);
  return hit ? hit[1] : null;
}

// 引导代劳：选中函数对象、点亮位置轨道、展开到分量行、播放头吸到 1000ms
function prepareKeyframe() {
  const fx = firstFx();
  if (!fx) return;
  pausePlayback();
  state.selectedFunction = fx.id;
  state.selectedText = null;
  state.selectedGroup = null;
  state.selected = new Set();
  setPropEnabled('f:' + fx.id, 'pos', true);
  tlTreeState.expanded.add('f:' + fx.id);
  tlTreeState.expanded.add('f:' + fx.id + '|pos');
  ensurePanelOpen('timeline');
  setPlayhead(1000);
  refreshPropPanel();
  const inp = compInput('x');
  latch.baseVal = inp ? parseFloat(inp.value) : 0;
  latch.kf0 = kfCount();
}

function welcomeCard(id) {
  // 预设卡在「模板」页里：先切过去再取目标，否则高亮会落在隐藏元素上
  welcomeSelectTab('templates');
  return document.querySelector('.welcome-card[data-guide-preset="' + id + '"]');
}
function panelEl(id) { return document.querySelector('.ws-icon[data-panel="' + id + '"]'); }
function modalOpen() { return !!document.querySelector('.ui-modal-overlay .ui-modal'); }

// 文件菜单是否展开
function fileMenuOpen() {
  const dd = document.getElementById('menu-file');
  return !!dd && getComputedStyle(dd).display !== 'none';
}

// 收起所有菜单：从 10.2 退回 10.1 时用，免得「我们又把它打开 → 又自动前进」来回踢
function closeAllMenus() {
  document.querySelectorAll('.menu.open').forEach(m => m.classList.remove('open'));
}

// 文件菜单：展开后把「按钮 + 下拉列表」作为一个整体高亮，
// 这样鼠标停在按钮上时不会被遮罩挡掉 hover、菜单也就不会自己收起。
// allowButtonFallback=true（10.1）在菜单未展开时退到按钮；false（10.2）则返回 null，
// 让引擎能识别「菜单被关掉、目标丢失」，从而退回上一步而不是只能跳过。
function fileMenuTarget(allowButtonFallback) {
  const btn = document.querySelector('.menu-btn[data-menu="file"]');
  if (!btn) return null;
  const dd = document.getElementById('menu-file');
  if (!dd || getComputedStyle(dd).display === 'none') return allowButtonFallback ? btn : null;
  const a = btn.getBoundingClientRect(), b = dd.getBoundingClientRect();
  const left = Math.min(a.left, b.left), top = Math.min(a.top, b.top);
  const right = Math.max(a.right, b.right), bottom = Math.max(a.bottom, b.bottom);
  return { el: dd, rect: { left, top, width: right - left, height: bottom - top } };
}

// 每轮轮询调用：锁存「播放过」这类一次性事实
export function tourTick() {
  if (state.playing) latch.played = true;
}

export const TOUR_STEPS = [
  {
    step: 1,
    target: () => document.querySelector('.welcome-header'),
    body: 'guide.s1.body',
  },
  {
    step: 2,
    target: () => welcomeCard('sphere'),
    body: 'guide.s2.body',
    waitKey: 'guide.s2.wait',
    check: () => modalOpen(),
    // 动手的步骤做完就自动进下一步，不必每步都点「下一步」
    autoNext: true,
  },
  {
    step: 3,
    target: () => document.querySelector('.ui-modal-overlay .ui-modal') || document.querySelector('.ui-modal input'),
    body: 'guide.s3.body',
    waitKey: 'guide.s3.wait',
    check: () => !!state.hasProject,
    autoNext: true,
  },
  {
    step: 4,
    target: () => document.getElementById('viewport'),
    body: 'guide.s4.body',
  },
  {
    step: 5,
    target: () => document.getElementById('btn-play'),
    body: 'guide.s5.body',
    prepare: () => { latch.played = false; },
    waitKey: 'guide.s5.wait',
    check: () => latch.played,
  },
  {
    step: 6,
    target: () => document.getElementById('pane-timeline') || document.getElementById('tl-tree'),
    body: 'guide.s6.body',
    // 停下播放并把播放头放到 1 秒：否则时间轴一直在跑，讲不清「播放头在哪」
    prepare: () => { pausePlayback(); ensurePanelOpen('timeline'); setPlayhead(1000); },
  },
  {
    step: 7,
    target: () => document.getElementById('pane-props') || document.getElementById('prop-panel'),
    body: 'guide.s7.body',
    prepare: () => ensurePanelOpen('props'),
  },
  {
    step: 8, sub: 1, subCount: 2,
    target: () => addKfBtn(),
    body: 'guide.s8a.body',
    prepare: prepareKeyframe,
    waitKey: 'guide.s8a.wait',
    check: () => kfCount() > latch.kf0,
    autoNext: true,
  },
  {
    step: 8, sub: 2, subCount: 2,
    target: () => compInput('x'),
    body: 'guide.s8b.body',
    waitKey: 'guide.s8b.wait',
    // 这一步不自动前进：输入即时生效，自动跳会让人刚敲第一个字符就走掉
    check: () => {
      const v = kfValAt(1000);
      return v != null && latch.baseVal != null && Math.abs(v - latch.baseVal) > 1e-6;
    },
  },
  {
    step: 9, sub: 1, subCount: 2,
    target: () => document.getElementById('tl-layers-canvas') || document.getElementById('pane-timeline'),
    body: 'guide.s9a.body',
    prepare: () => { pausePlayback(); ensurePanelOpen('timeline'); },
    waitKey: 'guide.s9a.wait',
    check: () => state.time <= 100 && !state.scrubbing,
    autoNext: true,
  },
  {
    step: 9, sub: 2, subCount: 2,
    target: () => document.getElementById('btn-play'),
    body: 'guide.s9b.body',
    prepare: () => { latch.played = false; },
    waitKey: 'guide.s5.wait',
    // 播放这一步不自动前进：留时间看粒子真的动起来
    check: () => latch.played,
  },
  {
    step: 10, sub: 1, subCount: 2,
    target: () => fileMenuTarget(true),
    body: 'guide.s10a.body',
    waitKey: 'guide.s10a.wait',
    // 只看文件菜单是否展开（不是「有任意菜单打开」），否则悬停到别的菜单也会被当成完成
    check: fileMenuOpen,
    autoNext: true,
  },
  {
    step: 10, sub: 2, subCount: 2,
    target: () => fileMenuTarget(false),
    body: 'guide.s10b.body',
    prepare: () => {
      latch.exportClicked = false;
      // 上一步点「下一步」会把菜单收起来，这里按应用自己的路径把文件菜单重新展开
      const dd = document.getElementById('menu-file');
      const menu = dd && dd.closest('.menu');
      if (menu && !menu.classList.contains('open')) menu.dispatchEvent(new MouseEvent('mouseenter'));
      const b = document.getElementById('btn-export');
      if (b && !b._guideHooked) {
        b._guideHooked = true;
        b.addEventListener('click', () => { latch.exportClicked = true; });
      }
    },
    waitKey: 'guide.s10b.wait',
    check: () => latch.exportClicked,
    autoNext: true,
    // 菜单被收起（鼠标滑出/点到别处）→ 目标消失，退回上一步重新展开
    backOnLost: true,
    onLost: closeAllMenus,
  },
  {
    step: 11,
    target: () => panelEl('guide'),
    body: 'guide.s11.body',
  },
];
