// 时序曲线编辑器：给「参数随时间变化」一个可视化入口。
// 注意：效果线改走属性关键帧轨道（core/effects/effect-kf.js）之后，这个弹层已经没人 import。
//
// 为什么必须有它：`core/script/curves.js` 已经能把曲线编译成生成程序，但在此之前**只能从 JSON 或脚本
// 角度把曲线塞进参数**——用户界面上根本没有创建曲线的路径。没有这一层，曲线等于没做。
//
// 交互照 `easing-editor.js`：参数旁一个小按钮（缩略曲线图）→ 点开弹层 → 画布上拖关键帧。
// 差别在于这里的横轴是**毫秒**（曲线的时间量纲），不是 0..1 的进度。
//
// 数据流：拖关键帧 → 立刻 `commit(曲线对象)` → 上层走命令写进物体（可撤销、可合并）。
// 弹层自己不做 undo，也不持有权威数据——它只是 `curves.js` 数据模型的一个视图。

import { t } from '../core/i18n.js';
import { palette } from '../core/palette.js';
import { CURVE_TYPES, isCurve, coerceCurve, defaultCurve, curveValueAt, curveDurationOf } from '../core/script/curves.js';

const W = 240;
const H = 120;
const PAD = 10;

// 弹层状态：null 表示没开。字段里存的是**当前编辑中的曲线**（深拷贝，取消不影响源数据）。
let editor = null;

export function curveEditorOpen() { return !!editor; }

/**
 * 参数旁的小按钮：画出当前取值的样子，点开编辑器。
 * @param {object|number} value 当前值（数字或曲线对象）
 * @param {object} opts { min, max, step, onChange(curveOrNumber), duration }
 */
export function makeCurveBtn(value, opts = {}) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'curve-btn';
  if (isCurve(value)) btn.classList.add('is-curve');
  btn.title = t('curve.editTitle');
  btn.innerHTML = curveThumbSVG(value, opts);
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    openCurveEditor(value, opts, btn);
  });
  return btn;
}

// 缩略图：与弹层同一套采样，保证「按钮上看到的」和「点开看到的」是同一个形状
export function curveThumbSVG(value, opts = {}) {
  const w = 26, h = 15;
  const span = opts.duration || curveDurationOf(value) || 2000;
  const [lo, hi] = valueRange(value, opts);
  let d = '';
  for (let i = 0; i <= 16; i++) {
    const ms = span * (i / 16);
    const v = curveValueAt(value, ms);
    const x = i / 16 * w;
    const y = h - 1 - (v - lo) / Math.max(1e-6, hi - lo) * (h - 2);
    d += (i === 0 ? 'M' : 'L') + x.toFixed(1) + ',' + Math.max(0, Math.min(h, y)).toFixed(1);
  }
  const cls = isCurve(value) ? 'curve' : 'flat';
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><path class="curve-thumb-${cls}" d="${d}" fill="none"/></svg>`;
}

// 纵轴范围：优先用参数自己的 min/max；常量参数给一点上下留白，避免线贴边
function valueRange(value, opts) {
  if (opts.min != null && opts.max != null && opts.max > opts.min) return [opts.min, opts.max];
  const span = opts.duration || curveDurationOf(value) || 2000;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i <= 24; i++) {
    const v = curveValueAt(value, span * (i / 24));
    if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  }
  if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
  const pad = Math.max(0.5, (hi - lo) * 0.25);
  return [lo - pad, hi + pad];
}

export function openCurveEditor(value, opts = {}, anchor) {
  closeCurveEditor();
  const duration = opts.duration || curveDurationOf(value) || 2000;
  editor = {
    curve: cloneCurve(isCurve(value) ? coerceCurve(value) : { type: 'const', v: Number(value) || 0 }),
    opts: { ...opts, duration },
    anchor,
    drag: -1,
    inputs: {},
  };
  const pop = document.createElement('div');
  pop.id = 'curve-editor';
  pop.className = 'curve-editor';

  // 类型切换：常量 / 关键帧 / 平滑 / 正弦（对应 curves.js 的数据模型）
  const typeRow = document.createElement('div');
  typeRow.className = 'ce-row';
  const typeSel = document.createElement('select');
  typeSel.className = 'ce-type';
  for (const ty of CURVE_TYPES) {
    const o = document.createElement('option');
    o.value = ty;
    o.textContent = t('curve.type.' + ty);
    typeSel.appendChild(o);
  }
  typeSel.value = editor.curve.type;
  typeSel.addEventListener('change', () => {
    const ty = typeSel.value;
    // 换类型时保留「当前值」作为新类型的起点，避免切换瞬间跳到 0
    const now = curveValueAt(editor.curve, 0);
    editor.curve = defaultCurve(ty);
    if (ty === 'const') editor.curve.v = round4(now);
    else if (ty === 'sine') { editor.curve.base = round4(now); editor.curve.amp = Math.max(0.1, Math.abs(now) * 0.5 || 0.5); }
    else editor.curve.keys = [[0, round4(now)], [duration, round4(now)]];
    commit();
  });
  typeRow.appendChild(typeSel);
  pop.appendChild(typeRow);

  const canvas = document.createElement('canvas');
  canvas.className = 'ce-canvas';
  canvas.width = W;
  canvas.height = H;
  pop.appendChild(canvas);

  const hint = document.createElement('div');
  hint.className = 'ce-hint';
  hint.textContent = t('curve.hint');
  pop.appendChild(hint);

  const tools = document.createElement('div');
  tools.className = 'ce-tools';
  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.textContent = t('curve.addKey');
  addBtn.addEventListener('click', () => {
    if (!Array.isArray(editor.curve.keys)) return;
    const span = duration;
    const mid = Math.round(span * 0.5);
    // 插在中点：与已有键重名时往后挪，避免同刻两键被去重掉
    let at = mid;
    const taken = new Set(editor.curve.keys.map(k => k[0]));
    while (taken.has(at) && at < span) at += 50;
    editor.curve.keys.push([at, round4(curveValueAt(editor.curve, at))]);
    editor.curve.keys.sort((a, b) => a[0] - b[0]);
    commit();
  });
  tools.appendChild(addBtn);
  pop.appendChild(tools);
  document.body.appendChild(pop);

  // 摆位：贴按钮下方，越界就翻到上方
  const r = anchor.getBoundingClientRect();
  pop.style.left = Math.max(8, Math.min(r.left - 60, window.innerWidth - (W + PAD * 2 + 20))) + 'px';
  const popH = pop.offsetHeight || 220;
  let top = r.bottom + 6;
  if (top + popH > window.innerHeight - 8) top = Math.max(8, r.top - popH - 6);
  pop.style.top = top + 'px';

  drawCurveEditor();
  canvas.addEventListener('pointerdown', onCurvePointerDown);
  canvas.addEventListener('pointermove', onCurvePointerMove);
  canvas.addEventListener('pointerup', () => { if (editor) { editor.drag = -1; } });
  canvas.addEventListener('pointercancel', () => { if (editor) editor.drag = -1; });
  canvas.addEventListener('dblclick', onCurveDblClick);
  // 延后一拍再挂全局监听：否则刚点开的这一下 pointerdown 立刻把弹层关掉
  setTimeout(() => {
    document.addEventListener('pointerdown', onCurveDocPointerDown, true);
    window.addEventListener('keydown', onCurveEsc, true);
  }, 0);
}

function cloneCurve(c) {
  if (c.type === 'sine') return { ...c };
  if (Array.isArray(c.keys)) return { type: c.type, keys: c.keys.map(k => [k[0], k[1]]) };
  return { ...c };
}

function round4(v) { return Number.isFinite(v) ? Number(v.toFixed(4)) : 0; }

// 提交：值写回上层（走命令），弹层保留自己的编辑态，面板重建不影响这里
function commit() {
  if (!editor) return;
  const snapshot = cloneCurve(editor.curve);
  drawCurveEditor();
  if (typeof editor.opts.onChange === 'function') editor.opts.onChange(snapshot);
}

function closeCurveEditor() {
  editor = null;
  document.removeEventListener('pointerdown', onCurveDocPointerDown, true);
  window.removeEventListener('keydown', onCurveEsc, true);
  const pop = document.getElementById('curve-editor');
  if (pop) pop.remove();
}

function onCurveEsc(e) {
  if (e.key !== 'Escape' || !editor) return;
  e.stopPropagation();
  closeCurveEditor();
}

function onCurveDocPointerDown(e) {
  if (!editor) return;
  const pop = document.getElementById('curve-editor');
  if (pop && pop.contains(e.target)) return;
  // 点的是发起编辑的那个按钮：交给按钮自己的 click 处理（它已经关过一次再开），别重复关
  if (editor.anchor && editor.anchor.isConnected && editor.anchor.contains(e.target)) return;
  closeCurveEditor();
}

// —— 画布坐标换算 ——
function plotBox() {
  return { x: PAD, y: PAD, w: W - PAD * 2, h: H - PAD * 2 };
}
function pxOf(ms) {
  const b = plotBox();
  const span = Math.max(1, editor.opts.duration);
  return b.x + Math.min(1, Math.max(0, ms / span)) * b.w;
}
function pyOf(v) {
  const b = plotBox();
  const [lo, hi] = valueRange(editor.curve, editor.opts);
  return b.y + (1 - (v - lo) / Math.max(1e-9, hi - lo)) * b.h;
}
function msOf(px) {
  const b = plotBox();
  return Math.max(0, Math.min(1, (px - b.x) / b.w)) * Math.max(1, editor.opts.duration);
}
function valueOf(py) {
  const b = plotBox();
  const [lo, hi] = valueRange(editor.curve, editor.opts);
  return hi - Math.max(0, Math.min(1, (py - b.y) / b.h)) * (hi - lo);
}

export function drawCurveEditor() {
  if (!editor) return;
  const pop = document.getElementById('curve-editor');
  if (!pop) return;
  const canvas = pop.querySelector('.ce-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const b = plotBox();
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = palette('eeBg');
  ctx.fillRect(0, 0, W, H);

  // 边框 + 中线
  ctx.strokeStyle = palette('eeGridMajor');
  ctx.lineWidth = 1;
  ctx.strokeRect(b.x, b.y, b.w, b.h);
  ctx.strokeStyle = palette('eeGrid');
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(b.x, b.y + b.h / 2); ctx.lineTo(b.x + b.w, b.y + b.h / 2);
  ctx.moveTo(b.x + b.w / 2, b.y); ctx.lineTo(b.x + b.w / 2, b.y + b.h);
  ctx.stroke();
  ctx.setLineDash([]);

  // 曲线本体（横轴 = 毫秒）
  const [lo, hi] = valueRange(editor.curve, editor.opts);
  ctx.strokeStyle = palette('accent');
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 0; i <= 64; i++) {
    const ms = editor.opts.duration * (i / 64);
    const v = Math.max(lo, Math.min(hi, curveValueAt(editor.curve, ms)));
    const x = pxOf(ms), y = pyOf(v);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // 关键帧点（只有 keys/smooth 有可拖的点）
  if (Array.isArray(editor.curve.keys)) {
    for (const [ms, v] of editor.curve.keys) {
      const x = pxOf(ms), y = pyOf(Math.max(lo, Math.min(hi, v)));
      ctx.fillStyle = palette('kfR');
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = palette('onAccent');
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }
}

function canvasPos(e) {
  const canvas = document.getElementById('curve-editor').querySelector('.ce-canvas');
  const rect = canvas.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) * (W / rect.width),
    y: (e.clientY - rect.top) * (H / rect.height),
  };
}

export function onCurvePointerDown(e) {
  if (!editor || !Array.isArray(editor.curve.keys)) return;
  const p = canvasPos(e);
  let best = -1, bestD = 12;
  for (let i = 0; i < editor.curve.keys.length; i++) {
    const [ms, v] = editor.curve.keys[i];
    const d = Math.hypot(pxOf(ms) - p.x, pyOf(v) - p.y);
    if (d < bestD) { bestD = d; best = i; }
  }
  if (best < 0) return;   // 点空白不新建点（误解锁的代价比少一次操作大）
  editor.drag = best;
  e.target.setPointerCapture(e.pointerId);
}

export function onCurvePointerMove(e) {
  if (!editor || editor.drag < 0) return;
  const p = canvasPos(e);
  const keys = editor.curve.keys;
  const i = editor.drag;
  let ms = msOf(p.x);
  let v = valueOf(p.y);
  if (editor.opts.step && !editor.opts.continuous) v = Math.round(v / editor.opts.step) * editor.opts.step;
  if (editor.opts.min != null) v = Math.max(editor.opts.min, v);
  if (editor.opts.max != null) v = Math.min(editor.opts.max, v);
  // 首尾键的时间不拖（曲线的定义域由参数决定），中间键夹在邻居之间
  if (i > 0 && i < keys.length - 1) {
    const lo = keys[i - 1][0] + 1;
    const hi = keys[i + 1][0] - 1;
    ms = Math.max(lo, Math.min(hi, ms));
  } else if (i === 0) {
    ms = keys.length > 1 ? Math.min(keys[1][0] - 1, ms) : 0;
  } else {
    ms = Math.max(keys[keys.length - 2][0] + 1, ms);
  }
  keys[i] = [Math.max(0, Math.round(ms)), round4(v)];
  commit();
}

// 双击关键帧 = 删掉它（首尾各留一个，删到不足两个就退化成常量，与 coerceCurve 语义一致）
export function onCurveDblClick(e) {
  if (!editor || !Array.isArray(editor.curve.keys)) return;
  const p = canvasPos(e);
  for (let i = 0; i < editor.curve.keys.length; i++) {
    const [ms, v] = editor.curve.keys[i];
    if (Math.hypot(pxOf(ms) - p.x, pyOf(v) - p.y) < 12) {
      editor.curve.keys.splice(i, 1);
      if (editor.curve.keys.length < 2) {
        editor.curve = { type: 'const', v: editor.curve.keys.length ? round4(editor.curve.keys[0][1]) : 0 };
      }
      commit();
      return;
    }
  }
}
