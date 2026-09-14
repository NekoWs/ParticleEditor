// 文字对象（生成器模式）：把文本按样式光栅化成像素网格，再生成普通粒子。
// 文字对象不建组：粒子直接挂在 texts[i].chars[].particles，对象级轨道属主为 't:' + id。
// 保留「文字源」记录（文本 + 样式 + 字符→粒子映射），改样式时删除旧粒子重新生成。
// 导出时文字粒子作为普通粒子烘焙；文字源记录进 .pdraw 顶层 texts 与 .pdrawc texts section，
// 供脚本 this.get(id) 只读访问字符列表与每字符粒子列表。播放器不需要光栅化逻辑。

import { t } from './i18n.js';
import { state, PARTICLE_SIZE_FACTOR, PLANES } from './constants.js';
import { resampleRGBA } from './resample.js';
import { addParticle } from './edit.js';

const ALPHA_THRESHOLD_N = 10 / 255;   // 与图片导入一致：alpha < 10/255 视为透明
const MAX_TEXT_PARTICLES = 100000;

// 字体预设：像素字体为内置资源（styles.css @font-face），其余为常见系统字体栈。
// 自定义字体名由用户输入，光栅化时按 CSS font-family 解析。
export const FONT_STACKS = [
  { key: 'textObj.fontPixel', family: '"Press Start 2P", "Pixel Font", monospace' },
  { key: 'textObj.fontSans', family: '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans SC", "Segoe UI", sans-serif' },
  { key: 'textObj.fontMono', family: '"Consolas", "Menlo", "Courier New", monospace' },
  { key: 'textObj.fontSerif', family: 'Georgia, "Times New Roman", "Songti SC", "SimSun", serif' },
];

export const ALIGNS = ['left', 'center', 'right'];
export const WEIGHTS = ['normal', 'bold'];

// 平面常量分量下标（PLANES.toWorld(u, v, o) 的 o）
const PLANE_CONST_IDX = { XZ: 1, XY: 2, YZ: 0 };

export function nextTextId() {
  let n = 1;
  while (state.texts.some(tx => tx.id === 'txt' + n)) n++;
  return 'txt' + n;
}
export function nextTextName() {
  let n = 1;
  const pre = t('default.textName');
  while (state.texts.some(tx => tx.name === pre + n)) n++;
  return pre + n;
}
export function getTextObject(id) { return state.texts.find(tx => tx.id === id) || null; }
export function findTextObjectByName(name) { return state.texts.find(tx => tx.name === name) || null; }
// 文字对象属主键（与轨道 ids 一致）
export function textOwnerId(tx) { return 't:' + (tx && tx.id); }
// 文字对象全部成员粒子 id（各字符粒子并集）
export function textMemberIds(tx) {
  const ids = [];
  for (const c of tx.chars || []) for (const id of c.particles || []) ids.push(id);
  return ids;
}

// 新建文字对象记录（未生成粒子）。默认时长 3s；默认广告牌开。
export function buildTextObject(style) {
  const tx = {
    id: nextTextId(),
    name: nextTextName(),
    text: style.text != null && String(style.text).trim() !== '' ? String(style.text) : t('textObj.defaultText'),
    font: String(style.font || FONT_STACKS[0].family),
    fontSize: Math.max(1, Math.min(256, Math.round(style.fontSize || 24))),
    weight: WEIGHTS.includes(style.weight) ? style.weight : 'normal',
    italic: !!style.italic,
    color: (style.color || [1, 1, 1, 1]).slice(0, 4),
    strokeColor: style.strokeColor ? style.strokeColor.slice(0, 4) : null,
    strokeWidth: Math.max(0, Math.min(32, style.strokeWidth || 0)),
    align: ALIGNS.includes(style.align) ? style.align : 'left',
    lineHeight: Math.max(0.5, Math.min(4, style.lineHeight || 1)),
    letterSpacing: Math.max(-8, Math.min(64, style.letterSpacing || 0)),
    st: Math.max(0, Math.round(style.st || 0)),
    life: Number.isFinite(style.life) ? Math.max(1, style.life) : 3000, // 默认 3s
    plane: 'XZ',
    spinSpace: style.spinSpace === 'world' ? 'world' : 'local',
    rotSpace: style.rotSpace === 'world' ? 'world' : 'local',
    billboard: style.billboard == null ? true : !!style.billboard,
    chars: [],
  };
  state.texts.push(tx);
  return tx;
}

// 等内置字体就绪（首次光栅化前调用；失败时回退系统字体，不阻塞）
export async function ensureTextFonts() {
  try {
    if (document.fonts && document.fonts.load) {
      await Promise.all([
        document.fonts.load('12px "Press Start 2P"'),
      ]);
    }
  } catch (e) { /* 字体加载失败时由 canvas 回退到字体栈 */ }
}

function fontString(tx) {
  const parts = [tx.weight, tx.fontSize + 'px'];
  if (tx.italic) parts.unshift('italic');
  return parts.join(' ') + ' ' + tx.font;
}

// 逐字符排版：返回 { cols, rows, chars: [{ charIndex, ch, code, x, y, w, h }] }（网格像素坐标）。
// 每字符宽度 = measureText(ch) + 字间距（行末字符不加间距）；行高 = 字号 × 行距。
function layoutText(tx, ctx) {
  const size = tx.fontSize;
  const lh = Math.max(1, Math.round(size * tx.lineHeight));
  const spacing = tx.letterSpacing;
  const lines = String(tx.text).split('\n');
  const lineChars = lines.map(l => Array.from(l));
  ctx.font = fontString(tx);

  const lineInfos = lineChars.map((chars) => {
    const widths = chars.map(ch => ctx.measureText(ch).width + spacing);
    if (widths.length > 0) widths[widths.length - 1] -= spacing; // 行末不加间距
    return { chars, widths, width: widths.reduce((a, b) => a + b, 0) };
  });
  let cols = 1;
  for (const li of lineInfos) cols = Math.max(cols, Math.ceil(Number(li.width)));
  const rows = Math.max(1, lines.length) * lh;

  const chars = [];
  let charIndex = 0;
  for (let i = 0; i < lineInfos.length; i++) {
    const li = lineInfos[i];
    let xOff = 0;
    if (tx.align === 'center') xOff = (cols - li.width) / 2;
    else if (tx.align === 'right') xOff = cols - li.width;
    let x = xOff;
    const y = i * lh;
    for (let k = 0; k < li.chars.length; k++) {
      const ch = li.chars[k];
      const w = Math.max(1, Math.ceil(Number(li.widths[k])));
      chars.push({ charIndex: charIndex++, ch, code: ch.codePointAt(0), x, y, w, h: lh });
      x += li.widths[k];
    }
  }
  return { cols, rows, chars };
}

// 光栅化整段文本（含逐字符描边），返回网格 RGBA 与字符盒列表（网格坐标）。
function rasterizeText(tx) {
  const probe = document.createElement('canvas');
  const pctx = probe.getContext('2d');
  const { cols, rows, chars } = layoutText(tx, pctx);

  const cnv = document.createElement('canvas');
  cnv.width = cols; cnv.height = rows;
  const ctx = cnv.getContext('2d', { willReadFrequently: true });
  ctx.font = fontString(tx);
  ctx.textBaseline = 'top';
  ctx.fillStyle = rgbaCss(tx.color);
  const stroke = !!(tx.strokeColor && tx.strokeWidth > 0);
  if (stroke) {
    ctx.lineWidth = tx.strokeWidth;
    ctx.strokeStyle = rgbaCss(tx.strokeColor);
    ctx.lineJoin = 'round';
  }
  for (const c of chars) {
    ctx.fillText(c.ch, c.x, c.y);
    if (stroke) ctx.strokeText(c.ch, c.x, c.y);
  }
  const data = ctx.getImageData(0, 0, cols, rows).data;
  const rgba = resampleRGBA(data, cols, rows, cols, rows);
  return { cols, rows, rgba, chars };
}

function rgbaCss(c) {
  const f = v => Math.round(Math.min(1, Math.max(0, v)) * 255);
  return 'rgba(' + f(c[0]) + ',' + f(c[1]) + ',' + f(c[2]) + ',' + (c[3] == null ? 1 : c[3]) + ')';
}

/**
 * 按当前样式生成粒子（调用方负责 pushUndo 与 rebuildPoints）。
 * opts.pos = 文字中心世界坐标；opts.plane = 摆放平面（'XZ'|'XY'|'YZ'，默认取 state.drawPlane）。
 * 每光栅像素一个粒子，间距/尺寸 0.2 blocks，整体居中于 pos。
 */
export function generateTextParticles(tx, opts = {}) {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    throw new Error('text rasterization requires a browser canvas');
  }
  const plane = PLANES[opts.plane || state.drawPlane] ? (opts.plane || state.drawPlane) : 'XZ';
  const plan = PLANES[plane];
  // opts.pos 允许数组 / {x,y,z} / THREE.Vector3（planePointAt 返回 Vector3）
  const pin = opts.pos || [0, 0, 0];
  const pos = Array.isArray(pin) ? pin.slice(0, 3)
    : typeof pin.toArray === 'function' ? pin.toArray().slice(0, 3)
      : [pin.x ?? 0, pin.y ?? 0, pin.z ?? 0];
  const { cols, rows, rgba, chars } = rasterizeText(tx);
  if (cols * rows > MAX_TEXT_PARTICLES) {
    throw new Error('text too large: ' + cols + 'x' + rows + ' cells');
  }

  const cellW = PARTICLE_SIZE_FACTOR, cellH = PARTICLE_SIZE_FACTOR;
  const offU = (cols - 1) / 2 * cellW;
  const offV = (rows - 1) / 2 * cellH;
  const o = pos[PLANE_CONST_IDX[plane]];
  const toWorld = plan.toWorld;

  const charParts = chars.map(c => ({ ...c, particles: [] }));
  const ids = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const o4 = (r * cols + c) * 4;
      if (rgba[o4 + 3] < ALPHA_THRESHOLD_N) continue;
      const [x, y, z] = toWorld(c * cellW - offU, r * cellH - offV, o);
      const p = addParticle({
        pos: [x, y, z],
        color: [rgba[o4], rgba[o4 + 1], rgba[o4 + 2], rgba[o4 + 3]],
        scale: [1, 1, 1],
        glow: false,
        lightLevel: 0,
        st: tx.st || 0,
        life: tx.life == null || tx.life < 0 ? -1 : tx.life,
        billboard: tx.billboard == null ? true : !!tx.billboard,
        spinSpace: tx.spinSpace || 'local',
      });
      ids.push(p.id);
      const cu = c + 0.5, cr = r + 0.5;
      for (const cb of charParts) {
        if (cu >= cb.x && cu < cb.x + cb.w && cr >= cb.y && cr < cb.y + cb.h) {
          cb.particles.push(p.id);
          break;
        }
      }
    }
  }
  if (ids.length === 0) throw new Error('no visible pixels');

  tx.chars = charParts.map(cb => ({
    index: cb.charIndex,
    code: cb.code,
    // 字符盒中心的世界坐标与尺寸（粒子网格 0.2 blocks/格）
    pos: toWorld((cb.x + cb.w / 2) * cellW - offU, (cb.y + cb.h / 2) * cellH - offV, o),
    size: [cb.w * cellW, cb.h * cellH],
    particles: cb.particles,
  }));
  return tx;
}

// 成员粒子上是否存在关键帧（t>0）。改样式会删掉成员粒子的轨道，调用方据此决定要不要先确认；
// 只有 0t 那条基础值记录的轨道不算，删掉不丢东西。
export function textMembersHaveKeyframes(tx) {
  const ids = new Set();
  for (const c of tx.chars || []) for (const id of c.particles || []) ids.add(id);
  if (ids.size === 0) return false;
  return state.tracks.some(tr => tr.ids.some(id => ids.has(id)) && (tr.kf || []).some(k => k[0] > 0));
}

// 删除文字对象生成的粒子与它们自身的轨道（对象级 't:' 轨道保留；调用方负责 pushUndo/rebuildPoints）
export function removeTextParticles(tx) {
  const ids = new Set();
  for (const c of tx.chars || []) for (const id of c.particles || []) ids.add(id);
  state.particles = state.particles.filter(p => !ids.has(p.id));
  state.tracks = state.tracks.filter(tr => !tr.ids.some(id => ids.has(id)));
  tx.chars = [];
}

// 删除文字对象（记录 + 粒子 + 对象级轨道）。调用方负责 pushUndo/rebuildPoints/界面刷新。
export function deleteTextObject(tx) {
  const idx = state.texts.indexOf(tx);
  if (idx >= 0) state.texts.splice(idx, 1);
  if (state.selectedText === tx.id) state.selectedText = null;
  removeTextParticles(tx);
  const oid = textOwnerId(tx);
  state.tracks = state.tracks.filter(tr => !tr.ids.some(id => id === oid));
  delete state.tlEnabled[oid];
}