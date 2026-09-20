// 属性面板 / 底部时间轴标尺 / 函数对象属性面板：右侧属性面板显示与写入、
// 底部播放进度标尺与 scrub 自动平移、函数对象属性面板与变量关键帧编辑。

import { t, LANG } from '../i18n/i18n.js';
import { palette, paletteRgba } from './palette.js';
import { localizeScriptError } from '../script/script-error-i18n.js';
import { state, getFunction } from '../state/constants.js';
import { modalAlert, rgbToHex, hexToRgb } from './ui.js';
import { pushUndo } from '../state/undo.js';
import { rebuildFunctionObject } from '../objects/generators.js';
import { createScriptEditor } from './script-editor.js';
import { fitCanvasDpr } from './canvas-fit.js';
import { tlNiceStep, tlSnapStepMs, snapMsToStep } from '../effects/timeline-effects.js';
// 标尺刻度档位原地维护在 effects/timeline-effects.js（纯函数、可单测），这里只转出去给 lane 用。
export { tlNiceStep };
// 动态属性面板（菱形启用轨道 / 按选中对象渲染）由 prop-panel.js 提供。
export { updatePropPanel, refreshPropPanel } from './prop-panel.js';
export { rgbToHex, hexToRgb };

// —— 时间轴（底部：仅播放进度） ——

export let TL_PX_PER_MS = 0.04;   // 每毫秒像素（可缩放，见 setTLPxPerMs）
export function setTLPxPerMs(v) { TL_PX_PER_MS = Math.max(0.001, Math.min(4, v)); }
export let timelineViewStart = 0;
// 组件时间轴左侧负轴（负毫秒）：0ms 不贴画布左缘，
// 配合钉边缘余量让播放头/关键帧能真正停在 0 上
export const COMP_TL_MIN_VIEW_START = -250;
export let compTimelineViewStart = COMP_TL_MIN_VIEW_START;
// 跨模块写入（main / tree / timeline-layers 的平移与自动追赶）。
export function setTimelineViewStart(v) { timelineViewStart = v; }
export function setCompTimelineViewStart(v) { compTimelineViewStart = v; }

export function updateLoopIndicator() {
  const el = document.getElementById('loop-indicator');
  if (el) el.style.opacity = state.loop ? '1' : '0.25';
}

export function drawTimeline() {
  const canvas = document.getElementById('timeline');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const { w, h } = fitCanvasDpr(canvas, ctx);
  ctx.clearRect(0, 0, w, h);
  const pxPerMs = TL_PX_PER_MS;
  const viewEnd = timelineViewStart + w / pxPerMs;
  ctx.fillStyle = palette('panel2'); ctx.fillRect(0, 0, w, h);

  // 缩放自适应的刻度：主刻度带数字；主刻度 ≥ 100ms 时按秒显示，更细（50ms 档）时按毫秒显示。
  const major = tlNiceStep(pxPerMs, 40);
  const unit = major >= 100 ? 's' : 'ms';
  const minor = major / 5;
  const start = Math.max(0, Math.floor(timelineViewStart / minor) * minor);
  const count = Math.ceil((viewEnd - start) / minor) + 1;
  // 主刻度用不透明文字色而非 borderSoft（对比度只有 1.03:1，等于没有标尺）
  const tickMinor = paletteRgba('muted', 0.6);
  const tickMajor = palette('muted');
  ctx.fillStyle = paletteRgba('text', 0.8);
  ctx.font = '11px sans-serif';
  ctx.textBaseline = 'top';
  for (let i = 0; i < count; i++) {
    const t = start + i * minor;
    if (t < 0 || t > viewEnd + minor) continue;
    const x = (t - timelineViewStart) * pxPerMs;
    const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
    ctx.strokeStyle = isMajor ? tickMajor : tickMinor;
    ctx.beginPath();
    ctx.moveTo(x, h - (isMajor ? 13 : 6));
    ctx.lineTo(x, h);
    ctx.stroke();
    if (isMajor) ctx.fillText(tlFormatMs(t, unit), x + 3, 2);
  }

  // 效果块画在 lane 画布（timeline-layers.js 的 drawEffectLane），标尺只画刻度与播放头
  const phx = Math.max(0, Math.min(w, (state.time - timelineViewStart) * pxPerMs));
  ctx.strokeStyle = palette('playhead'); ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(phx, 0); ctx.lineTo(phx, h); ctx.stroke();
  ctx.fillStyle = palette('playhead'); ctx.beginPath();
  ctx.moveTo(Math.max(0, phx - 5), 0); ctx.lineTo(Math.min(w, phx + 5), 0); ctx.lineTo(phx, 8);
  ctx.closePath(); ctx.fill();
}

export function tlFormatMs(v, unit) {
  const ms = Math.round(v);
  if (unit === 's') {
    const s = ms / 1000;
    return (Number.isInteger(s) ? s : Math.round(s * 100) / 100) + 's';
  }
  return ms + 'ms';
}

// 拖动播放头时的吸附步长与吸附：纯计算在 effects/timeline-effects.js（可单测），
// 这里只把当前缩放的 TL_PX_PER_MS 接进去。
export function timelineSnapMs() {
  return tlSnapStepMs(TL_PX_PER_MS);
}

/** 把时间吸附到缩放决定的步长上（拖动播放头用；输入框里手打的数值不吸附）。 */
export function snapTimelineMs(ms) {
  return snapMsToStep(ms, timelineSnapMs());
}

export function timelineXToMs(clientX) {
  const canvas = document.getElementById('timeline');
  const rect = canvas.getBoundingClientRect();
  return timelineViewStart + (clientX - rect.left) / TL_PX_PER_MS;
}

// scrub 播放头拖动：AE 式「滞后自动平移」。
// drag 是拖动状态对象（读写 drag.edge/edgeVs/peakOut，跨帧记住追赶方向与峰值）；pinMarginPx 是钉边缘时
// 播放头留在可视区内的距离。返回 { viewStart, time }。
// 指针在可视区内 1:1 跟随、视图不动；越过右/左缘后视图单向往外追赶（播放头钉在边缘内侧）；
// 指针仍在可视区外时视图不回缩，重新进入可视区才恢复跟随。
export function scrubAutoPan(drag, clientX, rect, viewStart, time, pxPerMs, minStart, pinMarginPx) {
  const W = rect.width;
  const x = clientX - rect.left;         // 相对画布左缘（可 <0 或 >W）
  const m = Math.max(0, pinMarginPx || 0); // 钉边缘的可见余量（像素）
  if (drag.edge === undefined) drag.edge = 0;

  if (drag.edge === 0) {
    if (x >= W) {                        // 越过右缘 → 进入右追赶
      drag.edge = 1;
      drag.edgeVs = viewStart;
      drag.peakOut = x - W;
      return { viewStart, time: viewStart + (W - m) / pxPerMs };  // 钉右缘内侧
    }
    if (x <= 0) {                        // 越过左缘 → 进入左追赶
      drag.edge = -1;
      drag.edgeVs = viewStart;
      drag.peakOut = -x;
      return { viewStart, time: Math.max(0, viewStart + m / pxPerMs) };   // 钉左缘内侧
    }
    return { viewStart, time: Math.max(0, viewStart + x / pxPerMs) }; // 可视区内：跟随指针
  }

  if (drag.edge === 1) {
    if (x >= W) {                        // 仍在右缘外：单调右追，反向不回缩
      drag.peakOut = Math.max(drag.peakOut, x - W);
      const vs = drag.edgeVs + drag.peakOut / pxPerMs;
      return { viewStart: vs, time: vs + (W - m) / pxPerMs };     // 钉右缘内侧
    }
    drag.edge = 0;                       // 指针回到可视区 → 恢复跟随
    return { viewStart, time: Math.max(0, viewStart + x / pxPerMs) };
  }

  // drag.edge === -1
  if (x <= 0) {                          // 仍在左缘外：单调左追，反向不回缩
    drag.peakOut = Math.max(drag.peakOut, -x);
    const vs = Math.max(minStart, drag.edgeVs - drag.peakOut / pxPerMs);
    return { viewStart: vs, time: Math.max(0, vs + m / pxPerMs) };          // 钉左缘内侧
  }
  drag.edge = 0;                         // 指针回到可视区 → 恢复跟随
  return { viewStart, time: Math.max(0, viewStart + x / pxPerMs) };
}

// —— 函数对象属性面板 ——

// 代码块的展开状态：与选中的是哪个函数对象无关，面板重建（换选中、撤回、换语言）后保持原样
let codeBlockOpen = false;

// 面板当前渲染的是哪个函数对象、哪种语言；只比这两个值就能判断「选中变了没有」
let panelFxId;
let panelLang = null;

// 面板当前渲染内容的标记：内容一样就不重建（重建会拆掉代码编辑器，光标与滚动位置全丢）
let panelSig = null;

function functionPanelSig(fx) {
  if (!fx) return 'none';
  return [fx.id, LANG, fx.center.join(','), fx.duration, fx.seed, fx.frameSync, fx.fastMath, fx.source].join('|');
}

/** 每帧一次的轻量检查（主循环调用）：选中的函数对象换了就重建面板。
 *  面板内容本身的变化（改源码、撤回、导入）由各自的调用方显式调 refreshFunctionPanel()。 */
export function syncFunctionPanel() {
  if (state.selectedFunction !== panelFxId || LANG !== panelLang) refreshFunctionPanel();
}

export function refreshFunctionPanel() {
  const box = document.getElementById('fx-panel');
  if (!box) return;
  const fx = getFunction(state.selectedFunction);
  panelFxId = state.selectedFunction;
  panelLang = LANG;
  const sig = functionPanelSig(fx);
  if (sig === panelSig) return;
  panelSig = sig;
  if (!fx) { box.innerHTML = '<p class="hint">' + t('fx.noSelection') + '</p>'; return; }
  box.innerHTML = '';
  box.appendChild(/** @type {Node} */ (buildFunctionPanel(fx)));
}

export function commitFunctionRebuild(fx, opts) {
  try {
    rebuildFunctionObject(fx);
  } catch (e) {
    fx._error = e.message;
    if (!(opts && opts.silent)) void modalAlert(t('fx.exprError'), localizeScriptError(e.message));
  }
  refreshFxTerminal(fx);
}

// 函数面板：中心点/时长/随机种子/帧级同步 + 完整源码编辑器 + 快速数学开关。

export function buildFunctionPanel(fx) {
  const wrap = document.createElement('div');
  wrap.className = 'fx-panel';

  // 「名称」不再在此编辑：函数对象重命名走底部时间轴列表的名字行双击（行内编辑框）。

  // 中心点（合并为单个紧凑组合输入框）
  const centerRow = document.createElement('div');
  centerRow.className = 'row';
  const centerLabel = document.createElement('span');
  centerLabel.textContent = t('fx.center');
  centerRow.appendChild(centerLabel);
  const centerGroup = document.createElement('div');
  centerGroup.className = 'vec3';
  ['X', 'Y', 'Z'].forEach((axis, idx) => {
    const seg = document.createElement('div');
    seg.className = 'vec3-seg';
    const axisLabel = document.createElement('span');
    axisLabel.textContent = axis;
    const inp = document.createElement('input');
    inp.type = 'number'; inp.step = '0.1'; inp.value = fx.center[idx];
    inp.title = axis;
    inp.onchange = () => { pushUndo(); fx.center[idx] = parseFloat(inp.value) || 0; commitFunctionRebuild(fx); };
    seg.appendChild(axisLabel);
    seg.appendChild(inp);
    centerGroup.appendChild(seg);
  });
  centerRow.appendChild(centerGroup);
  wrap.appendChild(centerRow);

  const durRow = document.createElement('div');
  durRow.className = 'row';
  const durLabel = document.createElement('span'); durLabel.textContent = t('fx.duration');
  durRow.appendChild(durLabel);
  const durIn = document.createElement('input');
  durIn.type = 'number'; durIn.min = '0'; durIn.step = '0.001'; durIn.id = 'fx-duration'; durIn.value = (fx.duration / 1000).toFixed(3); durIn.style.width = '52px';
  durIn.onchange = () => { pushUndo(); fx.duration = Math.max(0, Math.round((parseFloat(durIn.value) || 0) * 1000)); commitFunctionRebuild(fx); };
  durRow.appendChild(durIn);
  wrap.appendChild(durRow);

  const seedRow = document.createElement('label');
  seedRow.className = 'row';
  const seedLabel = document.createElement('span');
  seedLabel.textContent = t('fx.seed');
  seedRow.appendChild(seedLabel);
  const seedIn = document.createElement('input');
  seedIn.type = 'number'; seedIn.step = '1'; seedIn.min = '0'; seedIn.value = String(fx.seed | 0);
  seedIn.onchange = () => { pushUndo(); fx.seed = Math.max(0, parseInt(seedIn.value) || 0); commitFunctionRebuild(fx); };
  seedRow.appendChild(seedIn);
  wrap.appendChild(seedRow);

  // 帧级同步：导出后在播放器里是否每渲染帧精确同步派生粒子（默认关闭＝与普通粒子一致，带约 50ms 渲染延迟）
  const fsRow = document.createElement('label');
  fsRow.className = 'row fx-framesync-row';
  fsRow.title = t('fx.frameSyncHint');
  const fsLabel = document.createElement('span');
  fsLabel.textContent = t('fx.frameSync');
  const fsChk = document.createElement('input');
  fsChk.type = 'checkbox';
  fsChk.checked = !!fx.frameSync;
  fsChk.onchange = () => {
    pushUndo();
    fx.frameSync = fsChk.checked;
  };
  fsRow.appendChild(fsLabel);
  fsRow.appendChild(fsChk);
  wrap.appendChild(fsRow);

  // 公式代码块（默认折叠；完整源码 + 终端 + 快速数学放在折叠区内）
  const codeWrap = document.createElement('div');
  codeWrap.className = 'fx-code-wrap';
  const codeHead = document.createElement('div');
  codeHead.className = 'fx-code-head';
  const codeToggle = document.createElement('button');
  codeToggle.type = 'button';
  codeToggle.className = 'mini fx-code-toggle';
  codeToggle.textContent = t('fx.codeBlock') + (codeBlockOpen ? ' ▾' : ' ▸');
  codeHead.appendChild(codeToggle);
  codeWrap.appendChild(codeHead);

  const codeBody = document.createElement('div');
  codeBody.className = 'fx-code-body';
  codeBody.style.display = codeBlockOpen ? 'block' : 'none';
  codeToggle.onclick = () => {
    codeBlockOpen = codeBody.style.display === 'none';
    codeBody.style.display = codeBlockOpen ? 'block' : 'none';
    codeToggle.textContent = t('fx.codeBlock') + (codeBlockOpen ? ' ▾' : ' ▸');
  };
  codeWrap.appendChild(codeBody);

  // 完整源码编辑器（直接显示 func setup()/tick()/process() 与自定义函数）
  const sourceContainer = document.createElement('div');
  sourceContainer.className = 'fx-code';
  codeBody.appendChild(sourceContainer);

  const terminal = document.createElement('div');
  terminal.className = 'fx-terminal';
  codeBody.appendChild(terminal);

  let editing = false;
  createScriptEditor(sourceContainer, {
    fx,
    rows: 12,
    onChange: (value) => {
      if (!editing) { editing = true; pushUndo(); }
      fx.source = value;
      refreshFxTerminal(fx);
    },
  });

  sourceContainer.addEventListener('focusout', () => {
    if (!editing) return;
    editing = false;
    commitFunctionRebuild(fx);
    refreshFxTerminal(fx);
  });

  const fmRow = document.createElement('label');
  fmRow.className = 'row fx-fastmath-row';
  const fmLabel = document.createElement('span');
  fmLabel.textContent = t('fx.fastMath');
  const fmChk = document.createElement('input');
  fmChk.type = 'checkbox';
  fmChk.checked = !!fx.fastMath;
  fmChk.onchange = () => {
    pushUndo();
    fx.fastMath = fmChk.checked;
    commitFunctionRebuild(fx);
    refreshFxTerminal(fx);
  };
  fmRow.appendChild(fmLabel);
  fmRow.appendChild(fmChk);
  codeBody.appendChild(fmRow);

  wrap.appendChild(codeWrap);

  refreshFxTerminal(fx);

  return wrap;
}

/** 把 fx._terminal（print 输出与错误）渲染到函数面板的终端区域。
 *  用 fx._terminalRev 判断是否真的变化：播放期每帧都会调用，未产生新输出时跳过 DOM 重建。 */
export function refreshFxTerminal(fx) {
  const wrap = document.querySelector('.fx-panel');
  if (!wrap) return;
  const term = wrap.querySelector('.fx-terminal');
  if (!term) return;
  const entries = Array.isArray(fx && fx._terminal) ? fx._terminal : [];
  const rev = (fx && fx._terminalRev) || 0;
  if (term._renderedRev === rev && term._renderedCount === entries.length) return;
  term.textContent = '';
  term.style.display = entries.length ? 'block' : 'none';
  term._renderedRev = rev;
  term._renderedCount = entries.length;
  if (!entries.length) return;

  for (const e of entries) {
    const kind = e && e.kind === 'error' ? 'error' : 'info';
    const text = String(e && e.text != null ? e.text : e);
    const count = e && e.count > 1 ? ` (x${e.count})` : '';
    const line = document.createElement('div');
    line.className = kind === 'error' ? 'fx-terminal-line fx-terminal-err' : 'fx-terminal-line';
    line.textContent = (kind === 'error' ? '[error] ' : '[info] ') + text + count;
    term.appendChild(line);
  }
  // 有新输出时自动滚到底部，始终显示最新一行。
  term.scrollTop = term.scrollHeight;
}
