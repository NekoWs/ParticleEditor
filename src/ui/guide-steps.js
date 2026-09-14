// 分步引导的步骤定义：高亮目标、文案键、实操校验与引导代劳的动作。
// 步骤数按 11 计；需要连做两个动作的步骤（8 打帧、10 导出）拆成子步，显示为「第 8 步（1/2）」。

import { state, getFunction, setPropEnabled } from '../core/constants.js';
import { t } from '../core/i18n.js';
import { rebuildPoints } from '../core/animation.js';
import { refreshTimelineTree, tlTreeState } from './timeline-tree.js';
import { ensurePanelOpen } from './workspace.js';
import { refreshPropPanel } from './panels.js';

export const TOUR_STEP_COUNT = 11;

// 引导期间的一次性状态锁存：某些「做过就算」的动作（播放、导出）只在轮询里能观察到
export const latch = { played: false, exportClicked: false, kf0: 0, val0: '' };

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
  latch.val0 = inp ? inp.value : '';
  latch.kf0 = kfCount();
}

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

function kfCount() {
  const k = fxKey();
  if (!k) return 0;
  const tr = state.tracks.find(t => t.pr === 'pos.x' && t.ids.includes(k));
  return tr ? (tr.kf || []).length : 0;
}

function welcomeCard(id) { return document.querySelector('.welcome-card[data-guide-preset="' + id + '"]'); }
function panelEl(id) { return document.querySelector('.ws-icon[data-panel="' + id + '"]'); }
function modalOpen() { return !!document.querySelector('.ui-modal-overlay .ui-modal'); }

// 每轮轮询调用：锁存「播放过」「点过导出」这类一次性事实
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
  },
  {
    step: 3,
    target: () => document.querySelector('.ui-modal-overlay .ui-modal') || document.querySelector('.ui-modal input'),
    body: 'guide.s3.body',
    waitKey: 'guide.s3.wait',
    check: () => !!state.hasProject,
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
    prepare: () => ensurePanelOpen('timeline'),
  },
  {
    step: 7,
    target: () => document.getElementById('pane-props') || document.getElementById('prop-panel'),
    body: 'guide.s7.body',
    prepare: () => ensurePanelOpen('props'),
  },
  {
    step: 8, sub: 1, subCount: 2,
    target: () => compInput('x'),
    body: 'guide.s8a.body',
    prepare: prepareKeyframe,
    waitKey: 'guide.s8a.wait',
    check: () => {
      const inp = compInput('x');
      return !!inp && inp.value !== '' && inp.value !== latch.val0;
    },
  },
  {
    step: 8, sub: 2, subCount: 2,
    target: () => addKfBtn(),
    body: 'guide.s8b.body',
    waitKey: 'guide.s8b.wait',
    check: () => kfCount() > latch.kf0,
  },
  {
    step: 9,
    target: () => document.getElementById('btn-play'),
    body: 'guide.s9.body',
    prepare: () => { pausePlayback(); latch.played = false; },
    waitKey: 'guide.s5.wait',
    check: () => latch.played,
  },
  {
    step: 10, sub: 1, subCount: 2,
    target: () => document.querySelector('.menu-btn[data-menu="file"]'),
    body: 'guide.s10a.body',
    waitKey: 'guide.s10a.wait',
    check: () => !!document.querySelector('.menu.open'),
  },
  {
    step: 10, sub: 2, subCount: 2,
    // 菜单展开时高亮整个下拉列表（只高亮按钮的话，菜单项在洞外点不到）
    target: () => {
      const dd = document.getElementById('menu-file');
      if (dd && getComputedStyle(dd).display !== 'none') return dd;
      return document.getElementById('btn-export');
    },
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
    // 导出会弹系统保存框，遮罩让开
    unlockAfter: true,
  },
  {
    step: 11,
    target: () => panelEl('guide'),
    body: 'guide.s11.body',
  },
];
