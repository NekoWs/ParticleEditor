// 底部时间轴 lane 画布（与左侧 HTML 标签轨共用 tlTreeFlatRows）。行怎么排完全由 timeline-tree.js 的 tlTreeFlatRows() 决定；
// 顶层对象行保留 st/life 拖拽条，属性/分量/变量行画关键帧菱形；与 #timeline 标尺共享 timelineViewStart / TL_PX_PER_MS，垂直滚动跟着 #tl-tree 走。

import { t } from '../i18n/i18n.js';
import { palette, paletteRgba } from './palette.js';
import { addLongPress, hasTouch } from '../app/device.js';
import { state, propComps, compPr, getParticle } from '../state/constants.js';
import { TL_PX_PER_MS, timelineViewStart, setTimelineViewStart, setTLPxPerMs, drawTimeline, scrubAutoPan, snapTimelineMs, tlNiceStep, commitFunctionRebuild } from './fx-panel.js';
import { rebuildPoints, maxMs, invalidateMaxMsCache } from '../objects/animation.js';
import { findTrackByPr } from '../objects/animation-eval.js';
import { removeKeyframe } from '../objects/edit.js';
import { markScrubTimeDirty, updateTimeUI } from '../main.js';
import { pushUndo } from '../state/undo.js';
import { refreshTimelineTree, tlTreeFlatRows, TL_TREE_ROW_H, showEffectRowMenu } from './timeline-tree.js';
import { openKeyframeEditor, openVarKeyframeEditor, openEffKeyframeEditor, removeVarKeyframe, showContextMenu, drawDiamond } from './object-tree.js';
import { fitCanvasDpr } from './canvas-fit.js';
import { selectEffect } from '../effects/effect-actions.js';
import { clampEffectStart, clampEffectDuration, hitEffectLane } from '../effects/timeline-effects.js';
import { effTrackSetKf, effTrackDelKf, effTrackValueAt } from '../effects/effect-kf.js';
import { quantizePreviewTime } from '../script/emitter-preview.js';
import { audioPropBase } from '../objects/audio-props.js';

export const tlLayerState = { scroll: 0, drag: null, hit: [], selectedKf: null };
const TL_KF_HIT_PX = 6;
let laneKfHits = [];

// 效果块拖动时回调（main.js 设进来：刷新效果预览）。拖动是连续事件，不用每帧重建整棵面板。
let onEffectDrag = null;
export function setEffectDragHandler(fn) { onEffectDrag = fn; }

/** 效果行的块点到检测：返回 { fx, mode: 'effmove'|'effdur' } 或 null（AE 式：点块拖动、右缘拉长）。 */
function effectLaneHitAt(clientX, clientY) {
  const canvas = document.getElementById('tl-layers-canvas');
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  const rowH = TL_TREE_ROW_H;
  let y = -tlLayerState.scroll;
  for (const row of tlTreeFlatRows()) {
    if (row.kind === 'effect') {
      const mode = hitEffectLane(row.fx, px, py, timelineViewStart, TL_PX_PER_MS, y, rowH);
      if (mode) return { fx: row.fx, mode: mode === 'stretch' ? 'effdur' : 'effmove' };
    }
    y += rowH;
  }
  return null;
}

// 条两端的手柄 + 「播放头还没到起点」时把整条压暗：效果块与对象条共用一套视觉。
// endX 为 null 表示这一端没有手柄（无限条：终点不固定）。
function drawBarHandles(ctx, { bx, endX, y, w, rowH, bh, s }) {
  ctx.fillStyle = palette('text');
  if (endX != null) ctx.fillRect(endX - 1.5, y + 2, 3, rowH - 4);
  ctx.fillRect(bx - 1.5, y + 2, 3, rowH - 4);
  if (state.time < s) {
    ctx.fillStyle = paletteRgba('laneBg', 0.55);
    ctx.fillRect(bx, y + 3, Math.max(0, w - bx), bh);
  }
}

/** 效果块：与对象条同款视觉；右缘 6px 是点击区域（FX_EDGE_PX），手柄画成 3px 竖条 */
function drawEffectLane(ctx, row, y, w, rowH, X) {
  const fx = row.fx;
  const s = Number(fx.start) || 0;
  const e = s + (Number(fx.duration) || 0);
  const x0 = X(s);
  const x1 = X(e);
  if (x1 < 0 || x0 > w) return;
  const bx = Math.max(0, x0);
  const bw = Math.max(4, Math.min(w, x1) - bx);
  const bh = rowH - 6;
  ctx.fillStyle = palette('barFx');   // 与函数对象条同色
  ctx.fillRect(bx, y + 3, bw, bh);
  drawBarHandles(ctx, { bx, endX: Math.min(w, x1), y, w, rowH, bh, s });   // 两端手柄（右缘那根是拉长度用的）
}

// —— 效果属性关键帧轨道：菱形 + 拖拽 + 点空处建帧 ——
let effKfHits = [];   // 每次 drawTimelineLayers 重建的菱形位置表

function drawEffKfLane(ctx, row, y, w, rowH, X) {
  const fx = row.fx;
  const track = row.obj.tracks[row.target];
  const kf = track && Array.isArray(track.kf) ? track.kf : [];
  const cy = y + rowH / 2;
  const sel = tlLayerState.selectedKf;
  const isSel = sel && sel.kind === 'effkf' && sel.rowKey === row.key;
  for (const k of kf) {
    const x = X((Number(fx.start) || 0) + k[0]);
    if (x < -8 || x > w + 8) continue;
    effKfHits.push({ row, ms: k[0], x, y, rowH });
    ctx.fillStyle = palette(isSel && sel.ms === k[0] ? 'accent' : 'kfDefault');
    ctx.beginPath();
    ctx.moveTo(x, cy - 6);
    ctx.lineTo(x + 6, cy);
    ctx.lineTo(x, cy + 6);
    ctx.lineTo(x - 6, cy);
    ctx.closePath();
    ctx.fill();
  }
}

/** 菱形点到检测（画布 CSS 坐标）：上下放宽到整行高都能点中 */
function effKfHitAt(clientX, clientY) {
  const canvas = document.getElementById('tl-layers-canvas');
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  for (const h of effKfHits) {
    if (Math.abs(px - h.x) <= 8 && Math.abs(py - (h.y + h.rowH / 2)) <= h.rowH / 2 + 1) return h;
  }
  return null;
}

/** 某 effkf 行（不含菱形）的点到检测：返回 { row }；只在该行的效果时间范围内点到。 */
function effKfRowHitAt(clientX, clientY) {
  const canvas = document.getElementById('tl-layers-canvas');
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  const py = clientY - rect.top;
  const rowH = TL_TREE_ROW_H;
  let y = -tlLayerState.scroll;
  for (const row of tlTreeFlatRows()) {
    if (row.kind === 'effkf') {
      if (py >= y && py <= y + rowH) {
        const ms = timelineXToMsL(clientX);
        const fx = row.fx;
        const local = ms - (Number(fx.start) || 0);
        if (local >= 0 && local <= (Number(fx.duration) || 0)) return { row, localMs: local };
      }
    }
    y += rowH;
  }
  return null;
}

// 分量关键帧菱形配色（与左侧标签轨的 CSS class 同名一致）
const LANE_KF_KEYS = { x: 'kfX', y: 'kfY', z: 'kfZ', r: 'kfR', g: 'kfG', b: 'kfB', a: 'kfA' };
function laneKfColor(comp) {
  return palette(LANE_KF_KEYS[comp] || 'kfDefault');
}

export function particleLifeEnd(p) {
  const life = typeof p.life === 'number' ? p.life : -1;
  const s = p.st || 0;
  return life < 0 ? Infinity : s + life;
}

/** 函数对象所有变量关键帧的最大毫秒（对象时长至少这么大）。 */
export function fxVarMaxMs(fx) {
  let max = 0;
  for (const v of Object.values(fx.vars || {})) {
    for (const k of (v.kf || [])) if (k[0] > max) max = k[0];
  }
  return max;
}

/** 顶层对象行的可见性跨度 [start, end]；end 可为 Infinity（无限寿命）。 */
export function rowSpan(r) {
  if (r.kind === 'group') {
    let lo = Infinity, hi = -Infinity, anyInf = false;
    for (const id of r.members) {
      const p = getParticle(id);
      if (!p) continue;
      const e = particleLifeEnd(p), s = p.st || 0;
      lo = Math.min(lo, s);
      if (e === Infinity) anyInf = true; else hi = Math.max(hi, e);
    }
    if (lo === Infinity) { lo = 0; }
    return [lo, anyInf ? Infinity : Math.max(hi, lo)];
  }
  if (r.kind === 'fx') {
    const fx = r.fx;
    const st = fx.st || 0;
    // duration<=0 = 无时长上限（不是"零长度"）：画成无限条，而不是宽度 0 的一小段
    const dur = Number(fx.duration) || 0;
    if (!(dur > 0)) return [st, Infinity];
    return [st, st + Math.max(dur, fxVarMaxMs(fx))];
  }
  if (r.kind === 'text') {
    const txt = r.txt;
    const s = txt.st || 0;
    const life = txt.life != null && txt.life >= 0 ? txt.life : -1;
    return [s, life < 0 ? Infinity : s + life];
  }
  if (r.kind === 'audio') {
    const a = r.a;
    const s = a.st || 0;
    // 条长 = 内容长度 ÷ 倍速（基础值近似；倍速打了关键帧时条长不跟着抖，实际结束时间以播放为准）
    const speed = audioPropBase(a, 'speed');
    return [s, s + Math.max(1, (a.durMs || 0) / speed)];
  }
  const s = r.p.st || 0, e = particleLifeEnd(r.p);
  return [s, e];
}

function barRowFor(row) {
  if (row.kind === 'group') return { kind: 'group', name: row.name, members: row.members };
  if (row.kind === 'particle') return { kind: 'particle', p: row.p };
  if (row.kind === 'text') return { kind: 'text', txt: row.txt };
  if (row.kind === 'audio') return { kind: 'audio', a: row.a };
  return { kind: 'fx', fx: row.fx };
}

function drawKfsForTrack(ctx, tr, id, prop, comp, w, cy, color, X) {
  for (const kf of tr.kf) {
    const x = X(kf[0]);
    if (x < -6 || x > w + 6) continue;
    const pr = compPr(prop, comp);
    const sel = tlLayerState.selectedKf && tlLayerState.selectedKf.kind === 'track' &&
      tlLayerState.selectedKf.id === id && tlLayerState.selectedKf.pr === pr && tlLayerState.selectedKf.ms === kf[0];
    drawDiamond(ctx, x, cy, 4, sel ? palette('accent') : color);
    laneKfHits.push({ kind: 'track', x, y: cy, id, pr, ms: kf[0], kf, tr });
  }
}

function drawPropLane(ctx, row, y, w, rowH, X) {
  const cy = y + rowH / 2;
  const comps = propComps(row.id, row.prop);
  if (comps.length === 0) {
    // 标量属性（fov、音频的音量/倍速/声像/淡入淡出）：pr 就是属性名本身
    const tr = findTrackByPr(row.prop, row.id);
    if (tr) drawKfsForTrack(ctx, tr, row.id, row.prop, '', w, cy, palette('kfDefault'), X);
    return;
  }
  for (const comp of comps) {
    const tr = findTrackByPr(compPr(row.prop, comp), row.id);
    if (!tr) continue;
    drawKfsForTrack(ctx, tr, row.id, row.prop, comp, w, cy, laneKfColor(comp), X);
  }
}

function drawCompLane(ctx, row, y, w, rowH, X) {
  const tr = findTrackByPr(compPr(row.prop, row.comp), row.id);
  if (!tr) return;
  drawKfsForTrack(ctx, tr, row.id, row.prop, row.comp, w, y + rowH / 2, laneKfColor(row.comp), X);
}

function drawVarLane(ctx, row, y, w, rowH, X) {
  const v = row.fx.vars && row.fx.vars[row.name];
  const kfs = v && v.kf ? v.kf : [];
  const cy = y + rowH / 2;
  for (const kf of kfs) {
    const x = X(kf[0]);
    if (x < -6 || x > w + 6) continue;
    const sel = tlLayerState.selectedKf && tlLayerState.selectedKf.kind === 'var' &&
      tlLayerState.selectedKf.fxId === row.fx.id && tlLayerState.selectedKf.name === row.name && tlLayerState.selectedKf.ms === kf[0];
    drawDiamond(ctx, x, cy, 4, sel ? palette('accent') : palette('kfDefault'));
    laneKfHits.push({ kind: 'var', x, y: cy, fxId: row.fx.id, name: row.name, ms: kf[0], kf, v, fx: row.fx });
  }
}

// 对象条底色：与左侧同名轨保持一致（组/函数对象/粒子/文字/音频/摄像机）
const BAR_KEYS = { group: 'barGroup', fx: 'barFx', particle: 'barParticle', text: 'barText', audio: 'barAudio', camera: 'barCamera' };

function drawBarLane(ctx, row, y, w, rowH, X) {
  const r = barRowFor(row);
  const [s, e] = rowSpan(r);
  const bx = X(s);
  const inf = e === Infinity;
  const bw = inf ? Math.max(4, w - bx) : Math.max(4, X(e) - X(s));
  const bh = rowH - 6;

  ctx.fillStyle = palette(BAR_KEYS[row.kind] || 'barDefault');
  ctx.fillRect(bx, y + 3, bw, bh);

  // 音频行：用响度列画波形轮廓（逐像素取点，列缺失时跳过）；横轴按倍速映射到内容位置
  if (row.kind === 'audio' && r.a.rms && r.a.rms.length > 0) {
    const pxPerMs = TL_PX_PER_MS;
    const hopCount = r.a.rms.length;
    const durMs = Math.max(1, r.a.durMs || 0);
    const st = r.a.st || 0;
    const speed = audioPropBase(r.a, 'speed');
    const x0 = Math.max(bx, 0), x1 = Math.min(bx + bw, w);
    ctx.strokeStyle = paletteRgba('onAccent', 0.55);
    ctx.beginPath();
    for (let px = Math.floor(x0); px <= x1; px++) {
      const t = timelineViewStart + px / pxPerMs;
      const localMs = Math.min(Math.max((t - st) * speed, 0), durMs);
      const idx = Math.min(hopCount - 1, Math.floor(localMs / durMs * hopCount));
      const v = (r.a.rms[idx] / 65535) * (bh / 2);
      const cy = y + 3 + bh / 2;
      ctx.moveTo(px + 0.5, cy - v);
      ctx.lineTo(px + 0.5, cy + v);
    }
    ctx.stroke();
  }

  if (inf) {
    const grad = ctx.createLinearGradient(w - 60, 0, w, 0);
    grad.addColorStop(0, paletteRgba('laneBg', 0));
    grad.addColorStop(1, palette('laneBg'));
    ctx.fillStyle = grad;
    ctx.fillRect(Math.max(bx, w - 60), y + 3, w - Math.max(bx, w - 60), bh);
    if (bw > 26) {
      ctx.fillStyle = palette('muted');
      ctx.font = '10px sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText('∞', Math.min(w - 14, bx + bw - 12), y + rowH / 2);
    }
  }
  // 起点手柄 + 终点寿命手柄（无限条没有终点手柄）
  drawBarHandles(ctx, { bx, endX: inf ? null : X(e), y, w, rowH, bh, s });

  tlLayerState.hit.push({ y, rowH, r, s, e, inf, bx, bw });
}

function drawLaneRow(ctx, row, y, w, rowH, X) {
  // 行分隔线（HTML 侧行高一致，这里画一条淡线增强对齐感）
  ctx.strokeStyle = palette('laneLine');
  ctx.beginPath();
  ctx.moveTo(0, y + rowH - 0.5);
  ctx.lineTo(w, y + rowH - 0.5);
  ctx.stroke();

  if (row.kind === 'effect') {
    drawEffectLane(ctx, row, y, w, rowH, X);
  } else if (row.kind === 'effkf') {
    drawEffKfLane(ctx, row, y, w, rowH, X);
  } else if (row.kind === 'group' || row.kind === 'particle' || row.kind === 'fx' || row.kind === 'text' || row.kind === 'audio') {
    drawBarLane(ctx, row, y, w, rowH, X);
  } else if (row.kind === 'prop') {
    drawPropLane(ctx, row, y, w, rowH, X);
  } else if (row.kind === 'comp') {
    drawCompLane(ctx, row, y, w, rowH, X);
  } else if (row.kind === 'var') {
    drawVarLane(ctx, row, y, w, rowH, X);
  }
}

export function drawTimelineLayers() {
  const canvas = document.getElementById('tl-layers-canvas');
  if (typeof refreshTimelineTree === 'function') refreshTimelineTree();
  if (!canvas) return;

  // 与 HTML 标签轨共享滚动偏移
  const tree = document.getElementById('tl-tree');
  if (tree) tlLayerState.scroll = tree.scrollTop || 0;

  const ctx = canvas.getContext('2d');
  const { w, h } = fitCanvasDpr(canvas, ctx);
  ctx.fillStyle = palette('laneBg');
  ctx.fillRect(0, 0, w, h);

  const pxPerMs = TL_PX_PER_MS;
  const X = t => (t - timelineViewStart) * pxPerMs;
  const viewEnd = timelineViewStart + w / pxPerMs;

  // 与上方标尺同一缩放：主/次刻度随 TL_PX_PER_MS 自适应（数字只在上方标尺显示）
  const major = tlNiceStep(pxPerMs, 40);
  const minor = major / 5;
  const start = Math.max(0, Math.floor(timelineViewStart / minor) * minor);
  const count = Math.ceil((viewEnd - start) / minor) + 1;
  // 竖网格线只作对位参考，必须弱于上方标尺（0.14/0.36 透明度）
  const gridMinor = paletteRgba('muted', 0.14);
  const gridMajor = paletteRgba('muted', 0.36);
  const isMajorTick = ms => Math.abs(ms / major - Math.round(ms / major)) < 1e-6;
  // 同色竖线合成一条路径再 stroke，每帧每种颜色只画一次
  for (let pass = 0; pass < 2; pass++) {
    const wantMajor = pass === 1;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const t = start + i * minor;
      if (t < 0 || t > viewEnd + minor) continue;
      if (isMajorTick(t) !== wantMajor) continue;
      ctx.moveTo(X(t), 0);
      ctx.lineTo(X(t), h);
    }
    ctx.strokeStyle = wantMajor ? gridMajor : gridMinor;
    ctx.stroke();
  }

  const rowH = TL_TREE_ROW_H;
  const rows = tlTreeFlatRows();
  tlLayerState.hit = [];
  laneKfHits = [];
  effKfHits = [];
  let y = -tlLayerState.scroll;
  for (const row of rows) {
    if (y + rowH < 0) { y += rowH; continue; }
    if (y > h) break;
    drawLaneRow(ctx, row, y, w, rowH, X);
    y += rowH;
  }

  // 播放头（贯穿全部 lane）
  const phx = X(state.time);
  ctx.strokeStyle = paletteRgba('playhead', 0.5);
  ctx.beginPath();
  ctx.moveTo(phx, 0);
  ctx.lineTo(phx, h);
  ctx.stroke();
}

/** 顶层对象条的点到检测：返回 {hit, zone}；zone ∈ 'start'|'life'|'body'。 */
export function tlLayerHitAt(clientX, clientY) {
  const canvas = document.getElementById('tl-layers-canvas');
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  const lx = clientX - rect.left;
  const ly = clientY - rect.top;   // 点到坐标与绘制坐标同为画布视觉坐标（不再加 scroll）
  for (const hsp of tlLayerState.hit) {
    if (ly < hsp.y || ly >= hsp.y + hsp.rowH) continue;
    if (lx < hsp.bx - 5 || lx > hsp.bx + hsp.bw + 5) continue;
    let zone = 'body';
    if (lx <= hsp.bx + 4) zone = 'start';
    else if (!hsp.inf && lx >= hsp.bx + hsp.bw - 4) zone = 'life';
    return { hit: hsp, zone };
  }
  return null;
}

export function setRowStart(r, v) {
  if (r.kind === 'particle' || r.kind === 'member') r.p.st = v;
  else if (r.kind === 'fx') r.fx.st = v;
  else if (r.kind === 'text') r.txt.st = v;
  else if (r.kind === 'audio') r.a.st = v;
}

export function setParticleLife(p, v) {
  p.life = Math.max(50, v);   // 拖拽调整的最小寿命 50ms
}

export function shiftGroup(r, delta, lifeDelta) {
  let members = r.members;
  if (r.kind === 'text') {
    members = [];
    for (const c of r.txt.chars || []) for (const id of c.particles || []) members.push(id);
  }
  for (const id of members) {
    const p = getParticle(id);
    if (!p) continue;
    if (delta) p.st = Math.max(0, (p.st || 0) + delta);
    if (lifeDelta && p.life != null && p.life >= 0) p.life = Math.max(1, p.life + lifeDelta);
  }
}

export function timelineXToMsL(clientX) {
  const canvas = document.getElementById('tl-layers-canvas');
  const rect = canvas.getBoundingClientRect();
  return timelineViewStart + (clientX - rect.left) / TL_PX_PER_MS;
}

function hitKeyframeAt(clientX, clientY) {
  const canvas = document.getElementById('tl-layers-canvas');
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  const lx = clientX - rect.left;
  const ly = clientY - rect.top;   // 点到坐标与绘制坐标同为画布视觉坐标（不再加 scroll）
  for (const h of laneKfHits) {
    if (Math.abs(lx - h.x) <= TL_KF_HIT_PX && Math.abs(ly - h.y) <= TL_KF_HIT_PX) return h;
  }
  return null;
}

/** 轻刷新：st/life 改动后同步时长显示、标尺、lane 区与预览。 */
export function refreshAllPanelsLight() {
  // 先把 maxMs 缓存作废：st/life/duration 改动会改变时间轴总长，必须在读取前作废，
  // 否则 #tl-max 与循环播放边界仍取到上一次的缓存值（rebuildPoints 内部的失效发生在读值之后）。
  invalidateMaxMsCache();
  const maxEl = document.getElementById('tl-max');
  if (maxEl) maxEl.textContent = (maxMs() / 1000).toFixed(3);
  if (typeof drawTimeline === 'function') drawTimeline();
  drawTimelineLayers();
  rebuildPoints(false);
}

export function tlInitLayerEvents() {
  const canvas = document.getElementById('tl-layers-canvas');
  if (!canvas) return;

  // 粒子列表（标签轨）与时间轴 lane 之间的左右宽度分隔条。
  const treeResize = document.getElementById('tl-tree-resize');
  const tlTreeEl = document.getElementById('tl-tree');
  if (tlTreeEl) {
    try {
      const w = parseInt(localStorage.getItem('pdraw-tl-tree-width'), 10);
      if (w >= 140 && w <= 900) tlTreeEl.style.setProperty('--tl-tree-w', w + 'px');
    } catch (e) { /* 忽略 */ }
  }
  if (treeResize && tlTreeEl) {
    let resizing = false, startX = 0, startW = 0;
    treeResize.addEventListener('pointerdown', (e) => {
      resizing = true; startX = e.clientX;
      startW = tlTreeEl.getBoundingClientRect().width;
      treeResize.setPointerCapture(e.pointerId);
      treeResize.classList.add('dragging');
      e.preventDefault();
    });
    treeResize.addEventListener('pointermove', (e) => {
      if (!resizing) return;
      const w = Math.max(140, Math.min(900, startW + (e.clientX - startX)));
      tlTreeEl.style.setProperty('--tl-tree-w', w + 'px');
      drawTimelineLayers();
    });
    const stopResize = () => {
      if (!resizing) return;
      resizing = false;
      treeResize.classList.remove('dragging');
      try { localStorage.setItem('pdraw-tl-tree-width', String(tlTreeEl.getBoundingClientRect().width)); } catch (err) { /* 忽略 */ }
      drawTimelineLayers();
    };
    treeResize.addEventListener('pointerup', stopResize);
    treeResize.addEventListener('pointercancel', stopResize);
  }

  // 触屏手势（移动端优化）：单指在空白处拖动 = 平移时间轴视图（与 #timeline 中键拖动一致，
  // 不再 scrub）；双指捏合 = 以两指中点为锚点缩放每毫秒像素，双指中点移动同步平移。
  // 关键帧/寿命条拖拽与鼠标左键 scrub 行为不变。
  const touchGest = { pointers: new Map(), mode: null, panStart: null, pinch: null };

  const beginTouchPinch = () => {
    const pts = [...touchGest.pointers.values()];
    if (pts.length < 2) return;
    const a = pts[0], b = pts[1];
    const midX = (a.x + b.x) / 2 - canvas.getBoundingClientRect().left;
    const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    touchGest.mode = 'pinch';
    touchGest.panStart = null;
    touchGest.pinch = {
      startDist: dist,
      startPx: TL_PX_PER_MS,
      // 捏合锚点：手势开始时两指中点正对的毫秒位置，缩放过程中保持该位置跟随中点
      anchorMs: timelineViewStart + midX / TL_PX_PER_MS,
    };
  };

  const updateTouchPinch = () => {
    const pinch = touchGest.pinch;
    const pts = [...touchGest.pointers.values()];
    if (!pinch || pts.length < 2) return;
    const a = pts[0], b = pts[1];
    const midX = (a.x + b.x) / 2 - canvas.getBoundingClientRect().left;
    const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const newPx = Math.max(0.25, Math.min(128, pinch.startPx * dist / pinch.startDist));
    setTLPxPerMs(newPx);
    // 中点移动会自然带动平移：锚点毫秒始终落在当前中点处
    setTimelineViewStart(Math.max(0, pinch.anchorMs - midX / newPx));
    drawTimeline();
    drawTimelineLayers();
  };

  // HTML 标签轨滚动 → 同步 lane 画布
  const tree = document.getElementById('tl-tree');
  if (tree) {
    tree.addEventListener('scroll', () => {
      tlLayerState.scroll = tree.scrollTop || 0;
      drawTimelineLayers();
    });
  }

  canvas.addEventListener('pointerdown', ev => {
    // 触屏手势登记：任何触屏按下都先记录，第二根手指落下即切换为捏合缩放。
    if (ev.pointerType === 'touch') {
      touchGest.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (touchGest.pointers.size >= 2) {
        // 结束当前单指拖拽（关键帧/寿命条/平移），进入双指缩放
        tlLayerState.drag = null;
        state.scrubbing = false;
        touchGest.mode = null;
        touchGest.panStart = null;
        try { canvas.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
        beginTouchPinch();
        drawTimeline();
        drawTimelineLayers();
        return;
      }
    }
    if (ev.button !== 0) return;
    // 拖动时间轴时，之前聚焦的输入框应取消焦点而非保持/重新聚焦
    if (document.activeElement && document.activeElement !== document.body && document.activeElement.blur) {
      document.activeElement.blur();
    }
    const kfHit = hitKeyframeAt(ev.clientX, ev.clientY);
    if (kfHit) {
      // 点击即选中；拖动时才 pushUndo（见 pointermove）
      if (kfHit.kind === 'var') {
        tlLayerState.selectedKf = { kind: 'var', fxId: kfHit.fxId, name: kfHit.name, ms: kfHit.ms };
        canvas.setPointerCapture(ev.pointerId);
        tlLayerState.drag = { kind: 'varkf', ...kfHit, startX: ev.clientX, undoPushed: false };
      } else {
        tlLayerState.selectedKf = { kind: 'track', id: kfHit.id, pr: kfHit.pr, ms: kfHit.ms };
        canvas.setPointerCapture(ev.pointerId);
        tlLayerState.drag = { kind: 'kf', ...kfHit, startX: ev.clientX, undoPushed: false };
      }
      drawTimelineLayers();
      return;
    }
    tlLayerState.selectedKf = null;
    // 效果属性轨道：菱形拖动改时间；行内空白点击 = 在播放头处建帧（值为当前插值）
    const ekHit = effKfHitAt(ev.clientX, ev.clientY);
    if (ekHit) {
      tlLayerState.selectedKf = { kind: 'effkf', rowKey: ekHit.row.key, ms: ekHit.ms };
      try { canvas.setPointerCapture(ev.pointerId); } catch (_) { /* 合成事件忽略 */ }
      tlLayerState.drag = { kind: 'effkf', row: ekHit.row, ms: ekHit.ms, undoPushed: false };
      drawTimelineLayers();
      return;
    }
    const ekRow = effKfRowHitAt(ev.clientX, ev.clientY);
    if (ekRow) {
      // 与面板/轨道写入同一套 50ms 取整（round 会在拖动与打帧之间造出相差 1–49ms 的两个帧）
      const ms = quantizePreviewTime(ekRow.localMs);
      const val = effTrackValueAt(ekRow.row.obj, ekRow.row.target, ms);
      pushUndo();
      effTrackSetKf(ekRow.row.obj, ekRow.row.target, ms, val);
      try { canvas.setPointerCapture(ev.pointerId); } catch (_) { /* 合成事件忽略 */ }
      tlLayerState.selectedKf = { kind: 'effkf', rowKey: ekRow.row.key, ms };
      tlLayerState.drag = { kind: 'effkf', row: ekRow.row, ms, undoPushed: true };
      if (typeof onEffectDrag === 'function') onEffectDrag();
      drawTimelineLayers();
      return;
    }
    // 效果行优先：点块=拖动整块（改 start）、点右缘=拉长（改 duration）——AE 式轨道操作
    const eHit = effectLaneHitAt(ev.clientX, ev.clientY);
    if (eHit) {
      pushUndo();
      try { canvas.setPointerCapture(ev.pointerId); } catch (_) { /* 合成事件没有活动指针，忽略 */ }
      const ptrMs = Math.round(timelineXToMsL(ev.clientX));
      tlLayerState.drag = {
        kind: eHit.mode,
        fx: eHit.fx,
        grabOff: eHit.mode === 'effmove' ? ptrMs - (eHit.fx.start || 0) : 0,
      };
      selectEffect(state, eHit.fx.id);
      if (typeof onEffectDrag === 'function') onEffectDrag();
      drawTimelineLayers();
      return;
    }
    const res = tlLayerHitAt(ev.clientX, ev.clientY);
    if (!res) {
      if (ev.pointerType === 'touch') {
        // 空白处触屏单指拖动：平移时间轴视图（与 #timeline 中键拖动一致）
        canvas.setPointerCapture(ev.pointerId);
        touchGest.mode = 'pan';
        touchGest.panStart = { x: ev.clientX, y: ev.clientY, viewStart: timelineViewStart };
        return;
      }
      // 空白区域鼠标拖动：scrub 播放头（无关键帧/对象时也能拖动标尺）
      // 播放中拖动**不打断播放**：位置按缩放吸附跳格，音源跟着跳（仿 FL Studio 拖动跳播）。
      canvas.setPointerCapture(ev.pointerId);
      state.scrubbing = true;
      state.time = Math.max(0, snapTimelineMs(timelineXToMsL(ev.clientX)));
      updateTimeUI();
      markScrubTimeDirty();   // 重活交给主循环按帧做（预算渲染），拖动时不再每事件重建一遍场景
      tlLayerState.drag = { kind: 'scrub' };
      drawTimeline();
      drawTimelineLayers();
      return;
    }
    const { hit, zone } = res;
    pushUndo();
    canvas.setPointerCapture(ev.pointerId);
    const ptrMs = Math.round(timelineXToMsL(ev.clientX));
    if (hit.r.kind === 'group') {
      if (zone === 'life') {
        // 组寿命终点手柄：整体拉长/缩短成员寿命
        tlLayerState.drag = { kind: 'grouplife', r: hit.r, lastMs: ptrMs };
      } else {
        tlLayerState.drag = { kind: 'shift', r: hit.r, lastMs: ptrMs };
      }
      return;
    }
    // 点击瞬间不跳位：记录「指针-当前值」的差距，拖动后按差距平移
    if (zone === 'life') {
      if (hit.r.kind === 'fx') {
        const fx = hit.r.fx;
        const [s, e] = rowSpan(hit.r);
        tlLayerState.drag = { kind: 'fxdur', fx, grabOff: ptrMs - Math.max(1, e - s) };
      } else if (hit.r.kind === 'text') {
        // 文字行寿命终点手柄：同步拉长/缩短记录与成员粒子寿命
        tlLayerState.drag = { kind: 'textlife', r: hit.r, lastMs: ptrMs };
      } else if (hit.r.kind === 'audio') {
        // 音频行终点手柄：调整时长（起点不变）
        const [s, e] = rowSpan(hit.r);
        tlLayerState.drag = { kind: 'audiodur', a: hit.r.a, grabOff: ptrMs - Math.max(1, e - s) };
      } else {
        const p = hit.r.p;
        const end = particleLifeEnd(p);
        const curLife = end === Infinity ? -1 : Math.max(1, end - (p.st || 0));
        tlLayerState.drag = { kind: 'life', p, grabOff: ptrMs - curLife };
      }
    } else {
      const cur = hit.r.kind === 'fx' ? (hit.r.fx.st || 0) : hit.r.kind === 'text' ? (hit.r.txt.st || 0) : hit.r.kind === 'audio' ? (hit.r.a.st || 0) : (hit.r.p.st || 0);
      tlLayerState.drag = hit.r.kind === 'text'
        ? { kind: 'textshift', r: hit.r, lastMs: ptrMs }
        : { kind: 'start', r: hit.r, grabOff: ptrMs - cur };
    }
    drawTimelineLayers();
  });

  canvas.addEventListener('pointermove', ev => {
    // 触屏手势优先：捏合缩放 / 单指平移处理，不进入关键帧/寿命条/scrub 逻辑。
    if (ev.pointerType === 'touch' && touchGest.pointers.has(ev.pointerId)) {
      touchGest.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (touchGest.mode === 'pinch') { updateTouchPinch(); return; }
      if (touchGest.mode === 'pan') {
        const dx = ev.clientX - touchGest.panStart.x;
        setTimelineViewStart(Math.max(0, touchGest.panStart.viewStart - dx / TL_PX_PER_MS));
        drawTimeline();
        drawTimelineLayers();
        return;
      }
    }
    const d = tlLayerState.drag;
    if (d && (d.kind === 'effmove' || d.kind === 'effdur')) {
      const ptrMs = Math.round(timelineXToMsL(ev.clientX));
      if (d.kind === 'effmove') d.fx.start = clampEffectStart(ptrMs - d.grabOff);
      else d.fx.duration = clampEffectDuration(ptrMs - (d.fx.start || 0));
      if (typeof onEffectDrag === 'function') onEffectDrag();
      drawTimelineLayers();
      return;
    }
    if (d && d.kind === 'effkf') {
      const fx = d.row.fx;
      const local = quantizePreviewTime(timelineXToMsL(ev.clientX) - (Number(fx.start) || 0));
      const ms = Math.max(0, Math.min(Number(fx.duration) || 0, local));
      if (ms !== d.ms) {
        if (!d.undoPushed) { pushUndo(); d.undoPushed = true; }
        // 换时刻：删旧帧加新帧（值不变）
        const tr = d.row.obj.tracks[d.row.target];
        const old = (tr.kf || []).find(k => k[0] === d.ms);
        const val = old ? old[1] : effTrackValueAt(d.row.obj, d.row.target, d.ms);
        effTrackSetKf(d.row.obj, d.row.target, ms, val);
        if (old) effTrackDelKf(d.row.obj, d.row.target, d.ms);
        d.ms = ms;
        tlLayerState.selectedKf = { kind: 'effkf', rowKey: d.row.key, ms };
        if (typeof onEffectDrag === 'function') onEffectDrag();
      }
      drawTimelineLayers();
      return;
    }
    if (!d) {
      // 光标：默认 default；关键帧上 pointer；粒子寿命条主体上 grab；两端手柄 ew-resize
      const kf = hitKeyframeAt(ev.clientX, ev.clientY);
      if (kf) { canvas.style.cursor = 'pointer'; return; }
      if (effKfHitAt(ev.clientX, ev.clientY)) { canvas.style.cursor = 'pointer'; return; }
      const eh = effectLaneHitAt(ev.clientX, ev.clientY);
      if (eh) { canvas.style.cursor = eh.mode === 'effdur' ? 'ew-resize' : 'grab'; return; }
      const res = tlLayerHitAt(ev.clientX, ev.clientY);
      if (!res) { canvas.style.cursor = 'default'; return; }
      if (res.zone !== 'body') { canvas.style.cursor = 'ew-resize'; return; }
      const kind = res.hit.r.kind;
      canvas.style.cursor = (kind === 'particle' || kind === 'member') ? 'grab' : 'default';
      return;
    }
    if (d.kind === 'kf') {
      const t = Math.max(0, Math.round(timelineXToMsL(ev.clientX)));
      if (t !== d.kf[0]) {
        if (!d.undoPushed) { pushUndo(); d.undoPushed = true; }
        d.kf[0] = t;
        if (d.tr) d.tr.kf.sort((a, b) => a[0] - b[0]);
        tlLayerState.selectedKf = { kind: 'track', id: d.id, pr: d.pr, ms: t };
        refreshAllPanelsLight();
      }
      return;
    }
    if (d.kind === 'varkf') {
      const t = Math.max(0, Math.round(timelineXToMsL(ev.clientX)));
      if (t !== d.kf[0]) {
        if (!d.undoPushed) { pushUndo(); d.undoPushed = true; }
        d.kf[0] = t;
        if (d.v) d.v.kf.sort((a, b) => a[0] - b[0]);
        tlLayerState.selectedKf = { kind: 'var', fxId: d.fxId, name: d.name, ms: t };
        commitFunctionRebuild(d.fx);
        refreshAllPanelsLight();
      }
      return;
    }
    if (d.kind === 'scrub') {
      const rect = canvas.getBoundingClientRect();
      const r = scrubAutoPan(d, ev.clientX, rect, timelineViewStart, state.time, TL_PX_PER_MS, 0, 0);
      setTimelineViewStart(r.viewStart);
      state.time = Math.max(0, snapTimelineMs(r.time));   // 按缩放吸附跳格
      updateTimeUI();
      markScrubTimeDirty();   // 场景重建与渲染由主循环按帧做（预算渲染）
      drawTimeline();
      drawTimelineLayers();
      return;
    }
    const ptrMs = timelineXToMsL(ev.clientX);
    if (d.kind === 'start') {
      // 对象入场点吸附到当前缩放的网格（与拖动播放头同一套步长）
      setRowStart(d.r, Math.max(0, snapTimelineMs(ptrMs - d.grabOff)));
    } else if (d.kind === 'life') {
      setParticleLife(d.p, Math.max(1, Math.round(ptrMs - d.grabOff)));
    } else if (d.kind === 'textshift') {
      const t = Math.round(ptrMs);
      const delta = t - d.lastMs;
      if (delta) {
        const txt = d.r.txt;
        txt.st = Math.max(0, (txt.st || 0) + delta);
        shiftGroup(d.r, delta);
        d.lastMs += delta;
      }
    } else if (d.kind === 'textlife') {
      const t = Math.round(ptrMs);
      const delta = t - d.lastMs;
      if (delta) {
        const txt = d.r.txt;
        if (txt.life != null && txt.life >= 0) txt.life = Math.max(1, txt.life + delta);
        shiftGroup(d.r, 0, delta);
        d.lastMs += delta;
      }
    } else if (d.kind === 'fxdur') {
      const minDur = Math.max(1, fxVarMaxMs(d.fx));
      d.fx.duration = Math.max(minDur, Math.round(ptrMs - d.grabOff));
      const durEl = document.getElementById('fx-duration');
      if (durEl && document.activeElement !== durEl) durEl.value = (d.fx.duration / 1000).toFixed(3);
      // duration 改变会 (1) 作废脚本/life 求值缓存 (2) 重建派生轨道采样范围；
      // 否则缩短时长后 state.tracks 残留毫秒 > duration 的旧派生关键帧，maxMs() 仍取旧长度，
      // 编辑器预览会「设置 50 却播放到 100」。与 varkf 分支一样重建。
      commitFunctionRebuild(d.fx);
    } else if (d.kind === 'audiodur') {
      // 条长按倍速折算：拖到哪儿，内容长度就乘回倍速
      const speed = audioPropBase(d.a, 'speed');
      d.a.durMs = Math.max(1, Math.round((ptrMs - d.grabOff) * speed));
    } else if (d.kind === 'grouplife') {
      const t = Math.round(ptrMs);
      const delta = t - d.lastMs;
      if (delta) {
        for (const id of d.r.members) {
          const p = getParticle(id);
          if (p && p.life != null && p.life >= 0) {
            setParticleLife(p, Math.max(1, p.life + delta));
          }
        }
        d.lastMs += delta;
      }
    } else {
      const t = Math.round(ptrMs);
      const delta = t - d.lastMs;
      if (delta) { shiftGroup(d.r, delta); d.lastMs += delta; }
    }
    refreshAllPanelsLight();
  });

  const endDrag = () => { tlLayerState.drag = null; state.scrubbing = false; };

  // 效果块拖动结束后刷新面板字段（起始/时长在面板上有数值行，拖完不刷就是旧值）
  const refreshEffectPanelAfterDrag = (d) => {
    if (!d || (d.kind !== 'effmove' && d.kind !== 'effdur')) return;
    import('./effect-panel.js').then(m => { if (m.refreshEffectPanel) m.refreshEffectPanel(); }).catch(() => {});
  };

  const endTouchPointer = (ev) => {
    if (ev.pointerType !== 'touch' || !touchGest.pointers.has(ev.pointerId)) return;
    touchGest.pointers.delete(ev.pointerId);
    if (touchGest.mode === 'pinch') {
      if (touchGest.pointers.size < 2) {
        touchGest.pinch = null;
        if (touchGest.pointers.size === 1) {
          // 双指缩放中抬起一指：剩余那指继续平移，手势体验连续
          const [last] = [...touchGest.pointers.values()];
          touchGest.mode = 'pan';
          touchGest.panStart = { x: last.x, y: last.y, viewStart: timelineViewStart };
        } else {
          touchGest.mode = null;
          touchGest.panStart = null;
        }
      }
    } else if (touchGest.mode === 'pan') {
      if (touchGest.pointers.size === 0) {
        touchGest.mode = null;
        touchGest.panStart = null;
      }
    }
  };
  canvas.addEventListener('pointerup', (ev) => { endTouchPointer(ev); const d = tlLayerState.drag; refreshEffectPanelAfterDrag(d); endDrag(); });
  canvas.addEventListener('pointercancel', (ev) => { endTouchPointer(ev); refreshEffectPanelAfterDrag(tlLayerState.drag); endDrag(); });

  const handleLaneDblClick = (ev) => {
    const res = tlLayerHitAt(ev.clientX, ev.clientY);
    if (!res || res.hit.r.kind === 'group' || res.hit.r.kind === 'fx' || res.hit.r.kind === 'text' || res.hit.r.kind === 'audio') return;
    if (res.zone !== 'life' && !(res.hit.inf && res.zone === 'body')) return;
    const p = res.hit.r.p;
    pushUndo();
    if (particleLifeEnd(p) === Infinity) {
      setParticleLife(p, Math.max(1, Math.round(timelineXToMsL(ev.clientX)) - (p.st || 0)));
    } else {
      p.life = -1; // 无限
    }
    refreshAllPanelsLight();
  };
  canvas.addEventListener('dblclick', handleLaneDblClick);

  const openLaneContextMenu = (clientX, clientY) => {
    const ek = effKfHitAt(clientX, clientY);
    if (ek) {
      tlLayerState.selectedKf = { kind: 'effkf', rowKey: ek.row.key, ms: ek.ms };
      drawTimelineLayers();
      showContextMenu(clientX, clientY, [
        {
          label: t('tree.edit'),
          action: () => openEffKeyframeEditor(canvas, ek.row, ek.ms, clientX, clientY, () => {
            if (typeof onEffectDrag === 'function') onEffectDrag();
            refreshTimelineTree();
            drawTimelineLayers();
          }),
        },
        {
          label: t('common.delete'),
          danger: true,
          action: () => {
            pushUndo();
            effTrackDelKf(ek.row.obj, ek.row.target, ek.ms);
            tlLayerState.selectedKf = null;
            if (typeof onEffectDrag === 'function') onEffectDrag();
            refreshTimelineTree();
            drawTimelineLayers();
          },
        },
      ]);
      return;
    }
    const kfHit = hitKeyframeAt(clientX, clientY);
    if (!kfHit) {
      // 效果块右键 → 与左侧标签轨同一套行菜单（重命名/复制/删除/导出）
      const eHit = effectLaneHitAt(clientX, clientY);
      if (eHit) {
        selectEffect(state, eHit.fx.id);
        refreshTimelineTree(true);
        showEffectRowMenu(eHit.fx.id, clientX, clientY);
        return;
      }
      // 空白处右键：新建摄像机/文字对象
      showContextMenu(clientX, clientY, [
        {
          label: t('common.new'),
          submenu: [
            { label: t('add.camera'), action: () => { void import('../viewport/interaction.js').then(m => m.addCameraAtViewCenter()); } },
            { label: t('add.text'), action: () => { void import('../viewport/interaction.js').then(m => m.addTextAtViewCenter()); } },
          ],
        },
      ]);
      return;
    }
    if (kfHit.kind === 'var') {
      tlLayerState.selectedKf = { kind: 'var', fxId: kfHit.fxId, name: kfHit.name, ms: kfHit.ms };
      drawTimelineLayers();
      showContextMenu(clientX, clientY, [
        {
          label: t('tree.edit'),
          action: () => openVarKeyframeEditor(canvas, kfHit.fx, kfHit.name, kfHit.ms, clientX, clientY),
        },
        {
          label: t('common.delete'),
          danger: true,
          action: () => {
            removeVarKeyframe(kfHit.fx, kfHit.name, kfHit.ms);
            tlLayerState.selectedKf = null;
            refreshAllPanelsLight();
          },
        },
      ]);
      return;
    }
    tlLayerState.selectedKf = { kind: 'track', id: kfHit.id, pr: kfHit.pr, ms: kfHit.ms };
    drawTimelineLayers();
    showContextMenu(clientX, clientY, [
      {
        label: t('tree.edit'),
        action: () => openKeyframeEditor(canvas, kfHit.id, kfHit.pr, kfHit.ms, clientX, clientY),
      },
      {
        label: t('common.delete'),
        danger: true,
        action: () => {
          removeKeyframe(kfHit.id, kfHit.pr, kfHit.ms);
          tlLayerState.selectedKf = null;
          refreshAllPanelsLight();
        },
      },
    ]);
  };

  let lastLongPressAt = 0;
  // 右键关键帧菱形 → 「编辑 / 删除」菜单（桌面）
  canvas.addEventListener('contextmenu', ev => {
    ev.preventDefault();
    // 触屏长按已经弹出菜单时，忽略随后可能跟来的 contextmenu，避免重复。
    if (Date.now() - lastLongPressAt < 900) return;
    openLaneContextMenu(ev.clientX, ev.clientY);
  });

  if (hasTouch()) {
    // 触屏长按关键帧菱形 = 右键菜单
    addLongPress(canvas, (ev) => {
      if (hitKeyframeAt(ev.clientX, ev.clientY)) {
        lastLongPressAt = Date.now();
        openLaneContextMenu(ev.clientX, ev.clientY);
      }
    }, { delay: 480, tolerance: 12 });

    // 触屏双击寿命终点手柄 = 无限 ⇄ 有限
    let lastTap = null;
    canvas.addEventListener('pointerup', (ev) => {
      if (ev.pointerType !== 'touch') return;
      const now = Date.now();
      if (lastTap && now - lastTap.t <= 360 && Math.hypot(ev.clientX - lastTap.x, ev.clientY - lastTap.y) <= 14) {
        lastTap = null;
        handleLaneDblClick(ev);
      } else {
        lastTap = { t: now, x: ev.clientX, y: ev.clientY };
      }
    });
  }

  // canvas 滚轮 → 滚动左侧 HTML 标签轨（其 scroll 事件会触发本画布重绘）
  canvas.addEventListener('wheel', ev => {
    ev.preventDefault();
    if (!tree) return;
    const delta = ev.deltaY > 0 ? TL_TREE_ROW_H * 2 : -TL_TREE_ROW_H * 2;
    tree.scrollTop = Math.max(0, tree.scrollTop + delta);
  }, { passive: false });

  }