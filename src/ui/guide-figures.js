// 教程示意图：SVG 现场绘制，不存图片资产，随主题/行高/语言重绘。
// 只画抽象结构（行模型、菱形、播放头等），真实界面由引导高亮负责。

import { palette } from './palette.js';
import { getRowH } from './row-scale.js';

const NS = 'http://www.w3.org/2000/svg';
const FS = 11;

function svg(w, h) {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
  s.setAttribute('width', String(w));
  s.setAttribute('height', String(h));
  return s;
}
function rect(s, x, y, w, h, o = {}) {
  const r = document.createElementNS(NS, 'rect');
  r.setAttribute('x', x); r.setAttribute('y', y);
  r.setAttribute('width', Math.max(0, w)); r.setAttribute('height', Math.max(0, h));
  r.setAttribute('rx', o.rx == null ? 3 : o.rx);
  r.setAttribute('fill', o.fill || 'none');
  if (o.stroke) { r.setAttribute('stroke', o.stroke); r.setAttribute('stroke-width', o.sw || 1); }
  if (o.dash) r.setAttribute('stroke-dasharray', o.dash);
  s.appendChild(r);
  return r;
}
function line(s, x1, y1, x2, y2, o = {}) {
  const l = document.createElementNS(NS, 'line');
  l.setAttribute('x1', x1); l.setAttribute('y1', y1);
  l.setAttribute('x2', x2); l.setAttribute('y2', y2);
  l.setAttribute('stroke', o.stroke || palette('border'));
  l.setAttribute('stroke-width', o.sw || 1);
  if (o.dash) l.setAttribute('stroke-dasharray', o.dash);
  if (o.cap) l.setAttribute('stroke-linecap', o.cap);
  s.appendChild(l);
  return l;
}
function poly(s, pts, o = {}) {
  const p = document.createElementNS(NS, 'polygon');
  p.setAttribute('points', pts.map((q) => q.join(',')).join(' '));
  p.setAttribute('fill', o.fill || 'none');
  if (o.stroke) { p.setAttribute('stroke', o.stroke); p.setAttribute('stroke-width', o.sw || 1.2); }
  s.appendChild(p);
  return p;
}
function text(s, x, y, str, o = {}) {
  const b = document.createElementNS(NS, 'text');
  b.setAttribute('x', x); b.setAttribute('y', y);
  b.setAttribute('font-size', String(o.fs || FS));
  b.setAttribute('fill', o.fill || palette('muted'));
  b.setAttribute('font-family', o.mono ? 'var(--font-mono)' : 'inherit');
  if (o.anchor) b.setAttribute('text-anchor', o.anchor);
  b.textContent = str;
  s.appendChild(b);
  return b;
}
function diamond(s, cx, cy, r, on) {
  poly(s, [[cx, cy - r], [cx + r, cy], [cx, cy + r], [cx - r, cy]], {
    fill: on ? palette('accent') : 'none',
    stroke: on ? palette('accent') : palette('muted'),
    sw: 1.2,
  });
}

// 行模型：对象行 → 属性行 → 分量行，标出菱形与 ◇+
function figRows() {
  const w = 360, rowh = Math.max(18, Math.min(28, getRowH() - 6));
  const h = rowh * 3 + 34;
  const s = svg(w, h);
  const x0 = 8, indent = 16;
  const y1 = 8, y2 = y1 + rowh + 2, y3 = y2 + rowh + 2;
  // 对象行
  text(s, x0, y1 + rowh / 2 + 4, '▶', { fs: 9 });
  text(s, x0 + 12, y1 + rowh / 2 + 4, '函数对象 fx0');
  // 属性行
  text(s, x0 + indent, y2 + rowh / 2 + 4, '▶', { fs: 9 });
  diamond(s, x0 + indent + 12, y2 + rowh / 2, 5, true);
  text(s, x0 + indent + 24, y2 + rowh / 2 + 4, '位置', { fill: palette('text') });
  rect(s, x0 + indent + 60, y2 + 3, 34, rowh - 6, { fill: palette('panel3'), stroke: palette('borderSoft') });
  rect(s, x0 + indent + 98, y2 + 3, 34, rowh - 6, { fill: palette('panel3'), stroke: palette('borderSoft') });
  rect(s, x0 + indent + 136, y2 + 3, 34, rowh - 6, { fill: palette('panel3'), stroke: palette('borderSoft') });
  text(s, x0 + indent + 158, y2 + rowh / 2 + 4, '菱形 = 让这条轨道出现在时间轴', { fill: palette('accent') });
  // 分量行
  text(s, x0 + indent * 2, y3 + rowh / 2 + 4, 'X', { fill: palette('text') });
  rect(s, x0 + indent * 2 + 14, y3 + 3, 46, rowh - 6, { fill: palette('panel3'), stroke: palette('borderSoft') });
  rect(s, x0 + indent * 2 + 66, y3 + 3, 40, rowh - 6, { fill: palette('panel2'), stroke: palette('accent') });
  text(s, x0 + indent * 2 + 86, y3 + rowh / 2 + 4, '◇+', { fill: palette('accent'), anchor: 'middle' });
  text(s, x0 + indent * 2 + 116, y3 + rowh / 2 + 4, '◇+ = 在当前播放头建一个关键帧', { fill: palette('accent') });
  return s;
}

// 属性面板菱形：熄 / 亮
function figDiamond() {
  const w = 360, h = 96;
  const s = svg(w, h);
  const mk = (y, on, label) => {
    diamond(s, 18, y + 10, 6, on);
    text(s, 32, y + 14, label, { fill: palette('text') });
    rect(s, 108, y + 1, 44, 18, { fill: palette('panel3'), stroke: palette('borderSoft') });
    rect(s, 156, y + 1, 44, 18, { fill: palette('panel3'), stroke: palette('borderSoft') });
    rect(s, 204, y + 1, 44, 18, { fill: palette('panel3'), stroke: palette('borderSoft') });
  };
  mk(6, false, '位置');
  text(s, 262, 20, '轨道不出现在时间轴', { fill: palette('muted') });
  mk(52, true, '位置');
  text(s, 262, 66, '时间轴多出「位置」行，可打帧', { fill: palette('accent') });
  line(s, 8, 44, 352, 44, { stroke: palette('borderSoft'), dash: '3 3' });
  return s;
}

// 播放条与播放头
function figPlaybar() {
  const w = 360, h = 92;
  const s = svg(w, h);
  rect(s, 8, 8, 30, 22, { fill: palette('panel3'), stroke: palette('borderSoft') });
  text(s, 23, 23, '▶', { fill: palette('text'), anchor: 'middle' });
  text(s, 48, 24, '0.000 / 3.000', { mono: true });
  const x0 = 8, x1 = 352, y = 52;
  rect(s, x0, y, x1 - x0, 20, { fill: palette('laneBg'), stroke: palette('borderSoft') });
  for (let i = 0; i <= 3; i++) {
    const x = x0 + ((x1 - x0) * i) / 3;
    line(s, x, y, x, y + 6, { stroke: palette('muted') });
    text(s, x, y + 18, i + 's', { fs: 9, anchor: i === 0 ? 'start' : 'middle' });
  }
  // 0t 上也画菱形：0t 关键帧是过渡起点
  diamond(s, x0, y + 10, 5, true);
  text(s, x0 + 2, y - 4, '0t 也可建帧', { fs: 9, fill: palette('accent') });
  // 1s 处的关键帧
  diamond(s, x0 + (x1 - x0) / 3, y + 10, 5, true);
  text(s, x0 + (x1 - x0) / 3, y - 4, '关键帧', { fs: 9, fill: palette('accent'), anchor: 'middle' });
  // 播放头
  const px = x0 + (x1 - x0) * 0.5;
  line(s, px, y - 12, px, y + 20, { stroke: palette('playhead'), sw: 2 });
  text(s, px + 4, y - 14, '播放头', { fs: 9, fill: palette('playhead') });
  return s;
}

// 改值 = 一条帧都没有时改基础值 vs 已有关键帧时改播放头之前的那一帧
function figBaseVsKf() {
  const w = 360, h = 116;
  const s = svg(w, h);
  const axis = (y) => {
    line(s, 30, y, 330, y, { stroke: palette('borderSoft') });
    text(s, 12, y + 4, '0', { fs: 9 });
    text(s, 300, y + 4, '2s', { fs: 9 });
  };
  text(s, 8, 16, '这条轨道一条关键帧都没有：改的是整段动画的基础值', { fill: palette('text') });
  axis(38);
  line(s, 180, 26, 180, 46, { stroke: palette('playhead'), sw: 2 });
  text(s, 184, 34, '播放头', { fs: 9, fill: palette('playhead') });
  line(s, 30, 38, 330, 38, { stroke: palette('danger'), sw: 2, dash: '4 3' });
  text(s, 8, 74, '已有关键帧：改的是播放头之前的那一帧（1s 这一帧）', { fill: palette('text') });
  axis(96);
  diamond(s, 90, 96, 5, true);
  diamond(s, 180, 96, 5, true);
  line(s, 240, 84, 240, 104, { stroke: palette('playhead'), sw: 2 });
  text(s, 8, 112, '改值永远不新建关键帧：要打帧只能按 ◇+', { fs: 9, fill: palette('muted') });
  return s;
}

// set 与 op：输入框显示绝对值，op 存的却是增量
function figSetOp() {
  const w = 360, h = 104;
  const s = svg(w, h);
  const row = (y, m, label, shown, stored) => {
    text(s, 8, y + 14, label, { fill: palette('text') });
    rect(s, 52, y, 50, 20, { fill: palette('panel3'), stroke: palette('borderSoft') });
    text(s, 77, y + 14, shown, { mono: true, anchor: 'middle', fill: palette('text') });
    text(s, 112, y + 14, stored, { fs: 10, fill: m === 'op' ? palette('danger') : palette('muted') });
  };
  text(s, 8, 14, "m: 'set' — 关键帧就是绝对位置", { fill: palette('text') });
  row(22, 'set', 'x = 10', '10', '→ 关键帧 [10]');
  line(s, 8, 56, 352, 56, { stroke: palette('borderSoft'), dash: '3 3' });
  text(s, 8, 74, "m: 'op' — 关键帧是「相对基础值的增量」", { fill: palette('text') });
  row(82, 'op', 'x = 10', '10', '→ 基础值 4 + 关键帧 [6]，输入框仍显示 10');
  return s;
}

// 组缩放：只缩放位置，不缩放粒子大小
function figGroupScale() {
  const w = 360, h = 128;
  const s = svg(w, h);
  const draw = (cx, cy, k, label) => {
    const pts = [[-20, -12], [20, -12], [20, 12], [-20, 12], [0, 0]];
    for (const [dx, dy] of pts) {
      rect(s, cx + dx * k - 4, cy + dy * k - 4, 8, 8, { fill: palette('accentSoft'), stroke: palette('accent') });
    }
    text(s, cx, cy + 46, label, { fs: 10, anchor: 'middle' });
  };
  draw(80, 44, 1, '原始组');
  draw(250, 44, 1.7, '组缩放 1.7×');
  text(s, 8, 112, '成员位置按比例散开（相对组质心），但每个粒子的大小没变', { fill: palette('text') });
  text(s, 8, 126, '想改粒子大小要用粒子自己的「缩放」或脚本里的 p.scale', { fs: 9, fill: palette('muted') });
  return s;
}

// 粒子缩放只有 X/Y
function figSclXY() {
  const w = 360, h = 96;
  const s = svg(w, h);
  rect(s, 40, 26, 70, 44, { fill: palette('accentSoft'), stroke: palette('accent') });
  line(s, 75, 64, 105, 64, { stroke: palette('axisX'), sw: 2 });
  text(s, 108, 68, 'X', { fill: palette('axisX') });
  line(s, 75, 48, 75, 20, { stroke: palette('axisY'), sw: 2 });
  text(s, 71, 16, 'Y', { fill: palette('axisY') });
  line(s, 75, 48, 55, 32, { stroke: palette('muted'), sw: 2, dash: '3 3' });
  line(s, 62, 25, 48, 39, { stroke: palette('danger'), sw: 2 });
  text(s, 130, 40, '编辑时 Z 恒为 1（广告牌没有 Z 缩放）', { fill: palette('text') });
  text(s, 130, 58, '面板里的「缩放」只有 X / Y 两个输入框', { fs: 9, fill: palette('muted') });
  text(s, 130, 74, '组 / 函数对象 / 文字对象的缩放仍是三个分量', { fs: 9, fill: palette('muted') });
  return s;
}

const FIGURES = {
  rows: figRows,
  diamond: figDiamond,
  playbar: figPlaybar,
  basevskf: figBaseVsKf,
  setop: figSetOp,
  groupscale: figGroupScale,
  sclxy: figSclXY,
};

export function guideFigure(kind) {
  const fn = FIGURES[kind];
  const s = fn ? fn() : svg(360, 60);
  if (!fn) text(s, 8, 30, kind);
  return s;
}

export const FIGURE_KINDS = Object.keys(FIGURES);
