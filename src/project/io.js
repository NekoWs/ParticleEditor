// 导出/导入/文件：.pdraw/.json 的写与读、贴图 base64、File System Access 保存/打开、新建与导出流程。

import { t, tf } from '../i18n/i18n.js';
import { hasCoarsePointer, isNarrowLayout } from '../app/device.js';
import { state, setDirty, DEFAULT_EASING, UV_MODES, isKnownTrackPr, nextId, clearObjectState, MAX_PROJECT_NAME_LEN } from '../state/constants.js';
import { pushUndo, cloneVars } from '../state/undo.js';
import { rebuildPoints } from '../objects/animation.js';
import { updateLoopIndicator, refreshFunctionPanel } from '../ui/fx-panel.js';
import { updateTimeUI, refreshCameraTabs } from '../main.js';
import { rebuildFunctionObject, createFunctionObject } from '../objects/generators.js';
import { rotToTarget } from '../objects/cam-math.js';
import { refreshLoadedTextures, refreshTexturePanel } from '../ui/texture-editor.js';
import { buildModal, modalPrompt, modalAlert } from '../ui/ui.js';
import { generateKeyPair, KEY_ALG, base64ToBytes, bytesToBase64 } from '../export/crypto.js';
import { buildPdrawc } from '../export/pdrawc.js';
import { LIB_VERSION, parseLibrary, serializeLibrary, mergeLibrary, checkRequirements, libraryIndex } from './asset-library.js';
import { exportEffectAsPdrawc, collectExportIssues } from '../effects/effect-export.js';
import { buildEffectPack, importEffectPack } from '../effects/effect-pack.js';
import { selectEffect } from '../effects/effect-actions.js';
import { PROJECT_VERSION, normalizeEffect, defaultTimeline } from '../effects/effect-model.js';
import { checkProjectVersion, parseProjectDoc } from './project-format.js';
import { encodePNG } from '../export/png.js';
import { audioPropBase, normalizeAudioProps } from '../objects/audio-props.js';
import { parseWav } from '../objects/wav-pcm.js';
import { packProject, unpackProject } from './project-file.js';
import { getAssetPcm, setAssetWavPcm } from '../objects/audio-pcm.js';
import * as tauriBridge from '../app/tauri-bridge.js';

export const r3 = x => Math.round(x * 1000) / 1000;
export const roundArr = a => a.map(r3);
// 导出保底：缺字段或值非法的颜色不应让整份工程保存/导出失败
const safeColor = (c) => (Array.isArray(c) && c.length >= 4 && c.slice(0, 4).every(Number.isFinite)) ? c : [1, 1, 1, 1];
export function encodeEasing(e) { return Array.isArray(e) ? e.map(r3) : e; }

// 从 .pdraw 工程里读出密钥；无效/缺失返回 null。
export function parseProjectKey(k) {
  if (k && k.alg === KEY_ALG && typeof k.private === 'string' && typeof k.public === 'string') {
    return { alg: KEY_ALG, private: k.private, public: k.public };
  }
  return null;
}

// state.key 缺失时补一个：已有有效密钥直接返回 true；否则生成，失败返回 false。
export async function ensureProjectKey() {
  if (state.key && state.key.alg === KEY_ALG && state.key.private && state.key.public) return true;
  try {
    const pair = await generateKeyPair();
    state.key = { alg: KEY_ALG, private: pair.private, public: pair.public };
    return true;
  } catch (_) {
    return false; // 浏览器不支持：保持无密钥，保存仍可进行，导出时再提示
  }
}

// 应用工程密钥：有则采用；无则自动生成。返回是否生成了新密钥。
export async function applyProjectKey(obj) {
  const existing = parseProjectKey(obj.key);
  if (existing) { state.key = existing; return false; }
  state.key = null;
  return ensureProjectKey();
}

// 贴图 → base64 PNG（同步导出用；贴图变化时 refreshTexBase64Cache 预计算）。
// 用纯计算 encodePNG 而非 canvas toBlob：不同浏览器的 PNG 编码器输出不同，两次存盘 texData 会出现假改动；encodePNG 每次输出都一样（与 .pdrawc 内嵌同款）。
export function textureToBase64(t) {
  return bytesToBase64(encodePNG(t.data, t.width, t.height));
}
// ImageBitmap → RGBA 像素（Uint8ClampedArray）+ 尺寸；贴图上传与工程解码共用。
export function bitmapPixels(bmp) {
  const w = bmp.width, h = bmp.height;
  const cnv = document.createElement('canvas'); cnv.width = w; cnv.height = h;
  const ctx = cnv.getContext('2d'); ctx.drawImage(bmp, 0, 0);
  return { w, h, data: new Uint8ClampedArray(ctx.getImageData(0, 0, w, h).data) };
}

export function base64ToTexture(name, b64) {
  return new Promise((resolve, reject) => {
    const bytes = base64ToBytes(b64);
    const blob = new Blob([bytes], { type: 'image/png' });
    createImageBitmap(blob).then(async bmp => {
      const { w, h, data } = bitmapPixels(bmp);
      resolve({ name, width: w, height: h, data });
    }).catch(reject);
  });
}
// 预计算缓存：exportProject 同步读取（异步刷新；贴图新建/编辑/删除/重命名后调用）
export let _texBase64Cache = {};
export async function refreshTexBase64Cache() {
  const c = {};
  for (const [name, t] of Object.entries(state.textures)) {
    try { c[name] = textureToBase64(t); } catch (e) { /* skip */ }
  }
  _texBase64Cache = c;
}

// 颜色是否为默认白色（省略导出）
export function isDefaultColor(c) {
  return !!c && Math.abs(c[0] - 1) < 1e-9 && Math.abs(c[1] - 1) < 1e-9 && Math.abs(c[2] - 1) < 1e-9 && Math.abs(c[3] - 1) < 1e-9;
}

// UV 参数的写 / 读（外部 PNG 贴图只存名，像素存 textures/<name>.png）
export function serializeUV(uv) {
  if (!uv) return undefined;
  const o = {
    texture: uv.texture || null,
    mode: uv.mode || 'static',
    texSize: (uv.texSize || [16, 16]).slice(0, 2),
    uvStart: (uv.uvStart || [0, 0]).slice(0, 2),
    uvSize: (uv.uvSize || [0, 0]).slice(0, 2),
    uvStep: (uv.uvStep || [0, 0]).slice(0, 2),
    fps: uv.fps != null ? uv.fps : 1,
    maxFrame: uv.maxFrame != null ? uv.maxFrame : 1,
    loop: uv.loop != null ? !!uv.loop : true,
  };
  const expr = {};
  const startExpr = (uv.uvStartExpr || [null, null]).map(x => x || null);
  const sizeExpr = (uv.uvSizeExpr || [null, null]).map(x => x || null);
  const stepExpr = (uv.uvStepExpr || [null, null]).map(x => x || null);
  if (startExpr[0] || startExpr[1]) expr.start = startExpr;
  if (sizeExpr[0] || sizeExpr[1]) expr.size = sizeExpr;
  if (stepExpr[0] || stepExpr[1]) expr.step = stepExpr;
  if (uv.fpsExpr) expr.fps = uv.fpsExpr;
  if (uv.maxFrameExpr) expr.maxFrame = uv.maxFrameExpr;
  if (Object.keys(expr).length > 0) o.expr = expr;
  return o;
}
export function parseUV(o) {
  if (!o) return undefined;
  const w = (o.texSize && o.texSize[0]) || 16, h = (o.texSize && o.texSize[1]) || 16;
  const e = o.expr || {};
  const strOrNull = (v) => (v == null || v === '') ? null : String(v);
  const exprArr = (v) => Array.isArray(v) ? [strOrNull(v[0]), strOrNull(v[1])] : [null, null];
  return {
    texture: o.texture || null,
    mode: UV_MODES[o.mode] ? o.mode : 'static',
    texSize: (o.texSize || [w, h]).slice(0, 2),
    uvStart: (o.uvStart || [0, 0]).slice(0, 2),
    uvSize: (o.uvSize || [0, 0]).slice(0, 2),
    uvStep: (o.uvStep || [0, 0]).slice(0, 2),
    fps: o.fps != null ? o.fps : 1,
    maxFrame: o.maxFrame != null ? o.maxFrame : 1,
    loop: o.loop != null ? !!o.loop : true,
    uvStartExpr: exprArr(e.start),
    uvSizeExpr: exprArr(e.size),
    uvStepExpr: exprArr(e.step),
    fpsExpr: strOrNull(e.fps),
    maxFrameExpr: strOrNull(e.maxFrame),
  };
}

// 粒子写出：省略等于默认值的字段，减小工程文件体积（读入侧均有默认回退）
export function serializeParticle(pt) {
  const o = { id: pt.id, pos: roundArr(pt.pos || [0, 0, 0]) };
  const col = safeColor(pt.color);
  if (!isDefaultColor(col)) o.c = roundArr(col);
  const s = pt.scale || [1, 1, 1];
  if (s[0] !== 1 || s[1] !== 1 || s[2] !== 1) o.sc = roundArr([s[0], s[1], s[2]]);
  if (pt.glow) o.g = 1;
  if (pt.lightLevel) o.l = pt.lightLevel;
  const v = pt.vel || [0, 0, 0];
  if (v[0] || v[1] || v[2]) o.vel = roundArr(v);
  if (pt.uv && pt.uv.texture) o.uv = serializeUV(pt.uv);
  if (pt.st) o.st = pt.st;
  if (pt.ent) o.ent = { p: pt.ent.p, d: pt.ent.d != null ? pt.ent.d : 5 };
  if (pt.life != null && pt.life >= 0) o.life = pt.life;   // -1=无限，省略字段
  // 广告牌默认开；自转空间默认 local（v17 新增字段）
  if (pt.billboard === false) o.bb = 0;
  if (pt.spinSpace === 'world') o.ssp = 1;
  return o;
}

// 与 undo.cloneVars 结构相同：导出用 'b' 键（.pdraw 线格式），克隆用 'base' 键。
export function serializeVars(vars) {
  return cloneVars(vars, 'b');
}
export function parseVars(vars) {
  const o = {};
  for (const [name, v] of Object.entries(vars || {})) {
    if (typeof v === 'string') { o[name] = { base: Number(v) || 0, kf: [] }; continue; } // 旧格式纯字符串
    const legacy = (v.expr != null && v.expr !== '') ? Number(v.expr) : NaN;
    o[name] = {
      base: Number.isFinite(v.b) ? v.b : (Number.isFinite(v.base) ? v.base : (Number.isFinite(legacy) ? legacy : 0)),
      kf: (v.kf || []).map(k => [k[0], k[1], Array.isArray(k[2]) ? k[2].slice() : (Number.isInteger(k[2]) ? k[2] : DEFAULT_EASING)]),
    };
  }
  return o;
}
export function serializeFunction(fx) {
  const o = {
    id: fx.id, name: fx.name, center: fx.center.slice(),
    source: fx.source || '',
    seed: Number.isInteger(fx.seed) ? fx.seed : 0,
    vars: serializeVars(fx.vars),
    duration: fx.duration,
  };
  if (fx.st) o.st = fx.st;
  if (fx.ent) o.ent = { p: fx.ent.p, d: fx.ent.d != null ? fx.ent.d : 5 };
  if (fx.preset) o.preset = fx.preset;
  if (fx.params) o.params = { ...fx.params };
  if (fx.ui) o.ui = JSON.parse(JSON.stringify(fx.ui));
  if (fx.uv && fx.uv.texture) o.uv = serializeUV(fx.uv);
  if (fx.fastMath) o.fm = 1;
  if (fx.frameSync) o.fs = 1;
  if (fx.spinSpace === 'local') o.ss = 1;
  if (fx.rotSpace === 'local') o.rs = 1;
  // 由物体编译出的生成程序：导出进 functions 供播放端用；编辑器打开时按 `of` 丢弃，避免出现在函数列表并防止重复导出。
  //noinspection JSUnresolvedVariable  （标记只在本模块导出/导入的一对函数里往返，不是数据模型字段）
  if (fx._fromObject) o.of = 1;
  return o;
}
export function parseFunction(o) {
  return {
    id: o.id, name: o.name || '函数对象', center: (o.center || [0, 0, 0]).slice(0, 3),
    source: o.source != null ? String(o.source) : '',
    seed: Number.isInteger(o.seed) ? Math.max(0, o.seed) : 0,   // 容器里的 seed 是无符号 varint：负种子导出去会变 0，预览却按负值跑，两边结果对不上
    vars: parseVars(o.vars),
    duration: o.duration || 0,
    st: o.st || 0,
    ent: o.ent && o.ent.p ? { p: String(o.ent.p), d: o.ent.d != null ? o.ent.d : 5 } : null,
    preset: o.preset || null, params: o.params ? { ...o.params } : null,
    ui: o.ui || null,
    uv: parseUV(o.uv),
    fastMath: !!o.fm,
    frameSync: !!o.fs,
    spinSpace: o.ss === 1 ? 'local' : 'world',
    rotSpace: o.rs === 1 ? 'local' : 'world',
  };
}

// 文字对象写出：生成器源记录；粒子本体走 p/t，对象级轨道归 't:id'。
export function serializeText(tx) {
  const o = {
    id: tx.id, name: tx.name, text: tx.text || '', font: tx.font || '',
    size: tx.fontSize || 16, weight: tx.weight || 'normal', align: tx.align || 'left',
    lineHeight: r3(tx.lineHeight || 1), letterSpacing: r3(tx.letterSpacing || 0),
    st: tx.st || 0,
  };
  if (tx.italic) o.italic = 1;
  if (tx.life != null && tx.life >= 0) o.life = tx.life;
  if (tx.plane && tx.plane !== 'XZ') o.plane = tx.plane;
  const tcol = safeColor(tx.color);
  if (!isDefaultColor(tcol)) o.color = roundArr(tcol);
  if (tx.strokeColor && tx.strokeWidth > 0) {
    o.strokeColor = roundArr(safeColor(tx.strokeColor));
    o.strokeWidth = r3(tx.strokeWidth);
  }
  if (tx.spinSpace === 'world') o.ss = 1;
  if (tx.rotSpace === 'world') o.rs = 1;
  if (tx.billboard === false) o.bb = 0;
  o.chars = (tx.chars || []).map(c => ({
    i: c.index, c: c.code, pos: (c.pos || [0, 0, 0]).map(r3), sz: (c.size || [0, 0]).map(r3), p: (c.particles || []).slice(),
  }));
  return o;
}
export function parseText(o) {
  return {
    id: String(o.id || ''),
    name: o.name || '',
    text: o.text != null ? String(o.text) : '',
    font: o.font != null ? String(o.font) : '',
    fontSize: Number.isFinite(Number(o.size)) ? Number(o.size) : 16,
    weight: o.weight === 'bold' ? 'bold' : 'normal',
    italic: !!o.italic,
    align: ['left', 'center', 'right'].includes(o.align) ? o.align : 'left',
    lineHeight: Number.isFinite(Number(o.lineHeight)) ? Number(o.lineHeight) : 1,
    letterSpacing: Number.isFinite(Number(o.letterSpacing)) ? Number(o.letterSpacing) : 0,
    color: (o.color || [1, 1, 1, 1]).slice(0, 4),
    strokeColor: o.strokeColor ? o.strokeColor.slice(0, 4) : null,
    strokeWidth: Number.isFinite(Number(o.strokeWidth)) ? Number(o.strokeWidth) : 0,
    st: o.st || 0,
    life: (o.life != null && o.life >= 0) ? o.life : -1,
    plane: o.plane === 'XY' || o.plane === 'YZ' ? o.plane : 'XZ',
    spinSpace: o.ss === 1 ? 'world' : 'local',
    rotSpace: o.rs === 1 ? 'world' : 'local',
    billboard: o.bb !== 0,
    chars: (o.chars || []).map(c => ({
      index: c.i | 0,
      code: c.c | 0,
      pos: (c.pos || [0, 0, 0]).map(Number).slice(0, 3),
      size: (c.sz || [0, 0]).map(Number).slice(0, 2),
      particles: (c.p || []).map(String),
    })),
  };
}

// 音频资产写出：原始字节 + 取整后的特征列（base64）；播放端 .pdrawc 用同列布局。
function u16ToB64(arr) {
  if (!arr) return '';
  const b = new Uint8Array(arr.length * 2);
  const dv = new DataView(b.buffer);
  for (let i = 0; i < arr.length; i++) dv.setUint16(i * 2, arr[i], true);
  return bytesToBase64(b);
}
function b64ToU16(b64) {
  if (!b64) return new Uint16Array(0);
  const b = base64ToBytes(b64);
  return new Uint16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length - (b.length % 2)));
}
function u8ToB64(arr) { return arr ? bytesToBase64(arr) : ''; }
function b64ToU8(b64) { return b64 ? base64ToBytes(b64) : new Uint8Array(0); }

export function serializeAudioAsset(a) {
  return {
    id: a.id, name: a.name, fmt: a.fmt === 'wav' ? 'wav' : 'ogg',
    st: a.st || 0,
    durMs: a.durMs || 0,
    // 播放属性（可关键帧；轨道在 state.tracks 里按 'a:<id>' 属主存）
    vol: r3(audioPropBase(a, 'vol')),
    speed: r3(audioPropBase(a, 'speed')),
    pan: r3(audioPropBase(a, 'pan')),
    fadeIn: Math.round(audioPropBase(a, 'fadeIn')),
    fadeOut: Math.round(audioPropBase(a, 'fadeOut')),
    hopCount: a.hopCount || 0,
    bpm: r3(a.bpm || 0),
    beatOffsetMs: r3(a.beatOffsetMs || 0),
    onsetMax: r3(a.onsetMax || 1),
    beats: (a.beats || []).map(x => Math.round(Number(x) || 0)),
    rms: u16ToB64(a.rms), peak: u16ToB64(a.peak), centroid: u16ToB64(a.centroid),
    onset: u8ToB64(a.onset), rolloff: u8ToB64(a.rolloff), bands: u8ToB64(a.bands),
  };
}
export function parseAudioAsset(o) {
  return normalizeAudioProps({
    id: String(o.id || ''), name: o.name || '',
    fmt: o.fmt === 'wav' ? 'wav' : 'ogg',
    data: null,   // 原始音频字节从 audioData 读入
    st: o.st || 0,
    durMs: o.durMs || 0,
    vol: o.vol, speed: o.speed, pan: o.pan, fadeIn: o.fadeIn, fadeOut: o.fadeOut,
    hopCount: o.hopCount || 0,
    bpm: Number(o.bpm) || 0,
    beatOffsetMs: Number(o.beatOffsetMs) || 0,
    onsetMax: Number(o.onsetMax) || 1,
    beats: (o.beats || []).map(Number),
    rms: b64ToU16(o.rms), peak: b64ToU16(o.peak), centroid: b64ToU16(o.centroid),
    onset: b64ToU8(o.onset), rolloff: b64ToU8(o.rolloff), bands: b64ToU8(o.bands),
  });
}

// 导出工程（.pdraw）：独立粒子 + 函数对象以外的轨道 + 函数对象定义
export function exportProject() {
  const p = state.particles.filter(pt => !pt.fx).map(serializeParticle);
  const t = state.tracks.filter(tr => !tr.fx).map(tr => {
    const o = { pr: tr.pr, ids: tr.ids.slice(), kf: tr.kf.map(k => [k[0], r3(k[1]), encodeEasing(k[2])]) };
    if (tr.m === 'op') o.m = 'op';
    return o;
  });
  // 组：剔除函数对象生成的粒子成员（id 形如 fxId:p<i>，由客户端播放时实时生成，不写进工程文件）
  const fxPrefixes = state.functions.map(fx => fx.id + ':p');
  const isDerived = id => fxPrefixes.some(pre => id.startsWith(pre));
  const g = {};
  for (const [name, members] of Object.entries(state.groups)) {
    const kept = members.filter(id => !isDerived(id));
    if (kept.length) g[name] = kept;
  }
  const f = state.functions.map(serializeFunction);
  const tex = Object.keys(state.textures);
  // 内嵌贴图数据（base64 PNG）；使用预计算缓存（同步可用）
  const texData = {};
  for (const name of tex) {
    if (_texBase64Cache[name]) texData[name] = _texBase64Cache[name];
  }
  const guv = {};
  for (const [name, uv] of Object.entries(state.groupUV || {})) if (uv && uv.texture) guv[name] = serializeUV(uv);
  const gss = {};
  for (const [name, space] of Object.entries(state.groupSpinSpace || {})) if (space === 'local') gss[name] = 1;
  const grs = {};
  for (const [name, space] of Object.entries(state.groupRotSpace || {})) if (space === 'local') grs[name] = 1;
  const result = { v: PROJECT_VERSION, loop: state.loop, g, p, t, f, tex, guv };
  // 效果模型（v19）：一个工程 = 若干效果，一个效果 = 若干层；效果在时间轴上的位置就是 start/duration。
  // 空数组也要写：让 v19 的工程结构明确存在，读的时候不用靠「有没有这个键」猜格式。
  result.effects = (state.effects || []).map((fx, i) => normalizeEffect(fx, i));
  result.timeline = state.timeline || defaultTimeline();
  if (Object.keys(gss).length > 0) result.gss = gss;
  if (Object.keys(grs).length > 0) result.grs = grs;
  // 默认摄像机不写进文件，只存用户新建的摄像机
  // 朝向存 target 目标点 + roll 翻滚角（pitch/yaw 由 lookAt 自动算）
  if (state.cameras.length > 0) {
    result.cam = state.cameras.map(c => ({
      id: c.id, name: c.name,
      pos: c.pos.map(r3), target: (c.target || [0, 0, 0]).map(r3), roll: r3(c.roll || 0), fov: r3(c.fov),
      // 旋转（公转）空间：缺省 local；world 时明确写 1（与 fx 的 ss/rs 同款写法）
      ...(c.rotSpace === 'world' ? { rsw: 1 } : {}),
    }));
  }
  if (state.key) result.key = { alg: KEY_ALG, private: state.key.private, public: state.key.public };
  if (Object.keys(texData).length > 0) result.texData = texData;
  // 文字对象源记录（v15 新增；v17 起无组：粒子本体在 p，对象级轨道归 't:id'）
  if (state.texts.length > 0) result.texts = state.texts.map(serializeText);
  // 下拉时间轴启用集（v17）：对象键 → 启用属性列表（空键与空表不写入）
  const tlen = {};
  for (const [key, props] of Object.entries(state.tlEnabled || {})) {
    if (key && Array.isArray(props) && props.length > 0) tlen[key] = props.slice();
  }
  if (Object.keys(tlen).length > 0) result.tlen = tlen;
  // 音频资产（v16 新增）：元数据 + 取整后的特征列；原始音频字节进 audioData
  if (state.audios.length > 0) {
    result.audios = state.audios.map(serializeAudioAsset);
    result.audioData = {};
    for (const a of state.audios) {
      if (a.data && a.data.length) result.audioData[a.name] = bytesToBase64(a.data);
    }
  }
  // 资产库：条目随工程走（内容直接写在工程里）。空库不写，免得每个工程都多一段。
  if (state.assetLib && state.assetLib.items && state.assetLib.items.length) {
    result.lib = serializeLibrary(state.assetLib);
  }
  return result;
}

export function parseParticlesTracks(obj) {
  state.particles = (obj.p || []).map(pt => {
    let sc;
    if (Array.isArray(pt.sc)) sc = pt.sc.slice(0, 3);
    else { const v = pt.sc != null ? pt.sc : 1; sc = [v, v, v]; }
    return {
      id: pt.id || nextId(),
      color: (pt.c || [1, 1, 1, 1]).slice(0, 4), scale: sc,
      glow: !!pt.g, lightLevel: pt.l || 0, pos: (pt.pos || [0, 0, 0]).slice(0, 3),
      vel: (pt.vel || [0, 0, 0]).slice(0, 3),
      uv: parseUV(pt.uv),
      st: pt.st || 0,
      ent: pt.ent && pt.ent.p ? { p: String(pt.ent.p), d: pt.ent.d != null ? pt.ent.d : 5 } : null,
      life: (pt.life != null && pt.life >= 0) ? pt.life : -1,
      billboard: pt.bb !== 0,
      spinSpace: pt.ssp === 1 ? 'world' : 'local',
    };
  });
  state.groups = {};
  for (const [name, members] of Object.entries(obj.g || {})) state.groups[name] = members.slice();
  state.groupUV = {};
  for (const [name, uv] of Object.entries(obj.guv || {})) state.groupUV[name] = parseUV(uv);
  state.groupSpinSpace = {};
  for (const [name, v] of Object.entries(obj.gss || {})) state.groupSpinSpace[name] = v === 1 ? 'local' : 'world';
  state.groupRotSpace = {};
  for (const [name, v] of Object.entries(obj.grs || {})) state.groupRotSpace[name] = v === 1 ? 'local' : 'world';
  state.tracks = (obj.t || []).map(tr => {
    return {
      pr: tr.pr,
      m: tr.m === 'op' ? 'op' : 'set',
      ids: (tr.ids || []).slice(),
      kf: (tr.kf || []).map(k => [k[0], k[1], Array.isArray(k[2]) ? k[2].slice() : (Number.isInteger(k[2]) ? k[2] : DEFAULT_EASING)]),
    };
  }).filter(tr => isKnownTrackPr(tr.pr));   // 属性名不认识的轨道丢掉，不改成假轨道
  state.loop = !!obj.loop;
  state.cameras = (obj.cam || []).map(c => {
    const pos = (c.pos || [0, 0, 0]).map(Number).slice(0, 3);
    // 新格式存 target + roll；旧格式存 rot 欧拉角时反推 target（roll = 旧 rot[2]）
    let target = (c.target || null);
    let roll = Number.isFinite(Number(c.roll)) ? Number(c.roll) : 0;
    if (!target && Array.isArray(c.rot)) {
      const rot = c.rot.map(Number).slice(0, 3);
      target = rotToTarget(pos, rot);
      roll = rot[2];
    }
    return {
      id: String(c.id || ''),
      name: c.name || '',
      pos,
      target: (target || [0, 0, 0]).map(Number).slice(0, 3),
      roll,
      fov: Number.isFinite(Number(c.fov)) ? Number(c.fov) : 50,
      // 旋转（公转）空间：缺省 local；rsw=1 表示 world
      rotSpace: c.rsw === 1 ? 'world' : 'local',
    };
  }).filter(c => c.id);
}

/** @param {object} obj 工程 JSON；@param {Map<string,Uint8Array>|null} [audio] zip 容器里的音频条目（老格式为 null，音频在 obj.audioData 里） */
export async function importProject(obj, audio = null) {
  // 版本检查：旧工程直接拒绝，不做迁移；检查放在 pushUndo 之前，被拒绝的文件不留撤销痕迹。
  const parsed = parseProjectDoc(obj);
  if (!parsed.ok) {
    const err = new Error(parsed.reason);
    err.code = parsed.code;
    err.version = parsed.version;
    err.required = parsed.required;
    throw err;
  }
  pushUndo();
  parseParticlesTracks(obj);
  await applyProjectKey(obj);
  state.functions = (obj.f || []).map(parseFunction);
  // 资产库：随工程走（内容直接写在工程里）。缺字段时给空库，别让旧文件把 state 弄成 undefined。
  const libParsed = obj.lib ? parseLibrary(obj.lib) : { ok: true, lib: { v: LIB_VERSION, name: '资产库', author: '', items: [] } };
  if (libParsed.ok) state.assetLib = libParsed.lib;
  else console.warn('工程里的资产库无法解析，已置空：' + libParsed.reason);
  // 效果模型（v19）：effects 已由 parseProjectDoc 整理成标准形式；旧工程不会走到这里（开头版本检查已拒）。
  state.effects = parsed.project.effects;
  state.timeline = parsed.project.timeline;
  state.textures = {};
  state.currentTexture = null;
  state.selectedFunction = null;
  state.texts = (obj.texts || []).map(parseText).filter(tx => tx.id);
  state.selectedText = null;
  state.audios = (obj.audios || []).map(parseAudioAsset).filter(a => a.id);
  state.selectedAudio = null;
  // 下拉时间轴启用集（v17）
  state.tlEnabled = {};
  if (obj.tlen && typeof obj.tlen === 'object') {
    for (const [key, props] of Object.entries(obj.tlen)) {
      if (!key || !Array.isArray(props) || props.length === 0) continue; // 丢弃历史空键与空属性表
      state.tlEnabled[key] = props.slice();
    }
  }
  // 原始音频字节：zip 容器里按 id 取条目（原字节），老格式从 audioData 的 base64 解回来
  if (audio) {
    for (const a of state.audios) a.data = audio.get(a.id) || null;
  } else if (obj.audioData && typeof obj.audioData === 'object') {
    for (const a of state.audios) {
      const b64 = obj.audioData[a.name];
      if (typeof b64 === 'string') a.data = base64ToBytes(b64);
    }
  }
  // 采样级 PCM 不在工程文件里，载入后要「有数据」脚本 a.sampleAt()/a.peakAt() 才能画。
  // WAV 直接注册原始字节就能读（不解码、不建 Float32 数组）—— 96kHz 无损整曲上百 MB，
  // 每次打开都解码一遍会白等几秒、白占几百 MB；OGG 没有直接寻址的性质，才在后台解码一遍。
  for (const a of state.audios) {
    if (!a.data || a.fmt !== 'wav') continue;
    const wav = parseWav(a.data);
    if (wav) setAssetWavPcm(a.id, a.data, wav);
  }
  // 换工程要先清掉上一个工程留下的解码缓冲、停掉正在放的那一路：
  // 资产 id 在不同工程里会重名（都叫 aud1），不清就会命中旧工程的音频 —— 画的是新工程、听到的还是上一首。
  import('../objects/audio-playback.js')
    .then(m => {
      m.clearAudioCache();
      m.stopAudio();
      for (const a of state.audios) {   // 清缓存会连 PCM 一起清掉，WAV 重新注册一遍
        if (!a.data || a.fmt !== 'wav') continue;
        const wav = parseWav(a.data);
        if (wav) setAssetWavPcm(a.id, a.data, wav);
      }
      for (const a of state.audios) {
        if (a.data && a.fmt !== 'wav') m.decodeAsset(a).catch(() => {});
      }
    })
    .catch(() => {});
  const tlLoop = document.getElementById('tl-loop');
  if (tlLoop) tlLoop.checked = state.loop;
  updateLoopIndicator();
  state.selected.clear(); state.selectedGroup = null; state.selectedCamera = null; state.time = 0;
  state.expandedParticles.clear(); state.expandedProps.clear();
  state.activeCamera = null;
  for (const fx of state.functions) {
    try { rebuildFunctionObject(fx); } catch (e) { fx._error = e.message; console.warn('函数对象求值失败：' + fx.id + ' ' + e.message); }
  }
  // 内嵌贴图（base64 PNG）
  if (obj.texData && typeof obj.texData === 'object') {
    const pending = [];
    for (const [name, b64] of Object.entries(obj.texData)) {
      if (typeof b64 === 'string') pending.push(base64ToTexture(name, b64));
    }
    Promise.all(pending).then(results => {
      for (const t of results) state.textures[t.name] = t;
      refreshTexBase64Cache();
      refreshLoadedTextures(); refreshTexturePanel();
    });
  }
  state.hasProject = true;
  updateTimeUI(); rebuildPoints();
  refreshCameraTabs();
  refreshTreePanels();
  setDirty(false);
}

function downloadBlob(data, mime, filename) {
  const blob = new Blob([data], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

export function download(json, filename) {
  downloadBlob(json, 'application/json', filename);
}

// `.pdrawlib` 资产库文件：可只装选中的物体（导出时询问），也可整库导出。
// 文件名默认取库名，符号全部换成 `-`（避免空格等转义问题）。

/** 导出资产库：items 为空时返回 null（调用方提示「库里还没有条目」） */
export function exportLibraryFile({ items, name } = {}) {
  const lib = state.assetLib || { v: LIB_VERSION, name: '资产库', author: '', items: [] };
  const picked = Array.isArray(items) && items.length
    ? { ...lib, items: lib.items.filter(it => items.some(x => x.id === it.id && x.version === it.version)) }
    : lib;
  if (!picked.items.length) return null;
  const data = JSON.stringify(serializeLibrary(picked), null, 1);
  const base = (name || picked.name || 'library').replace(/[^\w.-]+/g, '-').slice(0, 48) || 'library';
  downloadBlob(data, 'application/json', base + '.pdrawlib');
  return { bytes: data.length, count: picked.items.length };
}

/**
 * 导入资产库文件：读入 → 检查依赖（对本工程已有的条目）→ 合并。
 * @returns {{ok:boolean, reason?:string, merged?:object, lib?:object}}
 */
export function importLibraryFile(text) {
  const parsed = parseLibrary(text);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  if (!state.assetLib || !Array.isArray(state.assetLib.items)) {
    state.assetLib = { v: LIB_VERSION, name: parsed.lib.name, author: parsed.lib.author, items: [] };
  }
  const merged = mergeLibrary(state.assetLib, parsed.lib);
  // 依赖检查放在**合并之后**：库内互相依赖（A 依赖 B）时，B 也在这一批里就不该报缺。
  const idx = libraryIndex(state.assetLib);
  const problems = [];
  for (const it of parsed.lib.items) {
    const chk = checkRequirements(it, idx);
    if (!chk.ok) {
      for (const m of chk.missing) problems.push({ id: it.id, need: m.id, range: m.version, kind: 'missing' });
      for (const m of chk.mismatched) problems.push({ id: it.id, need: m.id, range: m.version, have: m.have, kind: 'version' });
    }
  }
  return { ok: true, merged, lib: parsed.lib, problems };
}

// 从 File 对象载入（文件选择与拖拽打开）
export async function loadFile(file) {
  let doc, audio = null;
  try {
    const unpacked = await readProjectDocFrom(file);
    doc = unpacked.doc;
    audio = unpacked.audio;
  } catch (e) {
    // 读不出内容或结构不对就是打不开，如实提示（悄悄失败会让用户以为「打开没反应」）
    await modalAlert(t('filePicker.importFailedTitle'), tf('filePicker.importFailedMsg', e && e.message ? e.message : String(e)));
    return;
  }
  const isProject = file.name.toLowerCase().endsWith('.pdraw') || doc.f || doc.v >= 2;
  if (!isProject) {
    // 不是工程文件（既没有 .pdraw 后缀也没有工程特征字段）：沿用笼统提示
    await modalAlert(t('filePicker.oldVersionTitle'), t('filePicker.oldVersionMsg'));
    return;
  }
  const gate = checkProjectVersion(doc);
  if (!gate.ok) {
    // 版本号如实显示：用户需要看到「文件是 18，这版编辑器要 19」，而不是笼统的「版本过旧」。
    const tooNew = gate.code === 'version-too-new';
    await modalAlert(
      t(tooNew ? 'filePicker.versionTooNewTitle' : 'filePicker.oldVersionTitle'),
      tf(tooNew ? 'filePicker.versionTooNewMsg' : 'filePicker.versionTooOldMsg',
        gate.version == null ? '?' : gate.version, PROJECT_VERSION),
    );
    return;
  }
  try {
    await importProject(doc, audio);
  } catch (e) {
    await modalAlert(t('filePicker.importFailedTitle'), tf('filePicker.importFailedMsg', e && e.message ? e.message : String(e)));
    return;
  }
  state.name = file.name.replace(/\.(json|pdraw)$/i, '').slice(0, MAX_PROJECT_NAME_LEN);
  setDirty(state.dirty); // 刷新标题（导入后无修改，标题不带未保存标记）
}

// 读文件 → { doc, audio }：容器是 zip（音频独立条目）时走解包，老格式（纯 JSON + audioData）走 JSON.parse。
// 按二进制读再判断魔数，不依赖后缀名。
async function readProjectDocFrom(file) {
  const bytes = new Uint8Array(await (file.arrayBuffer ? file.arrayBuffer() : file.text().then(s => new TextEncoder().encode(s))));
  return unpackProject(bytes);
}

// 用户主动取消文件选择：AbortError / code 20（File System Access 与 Tauri 都以此为取消信号）
const isUserCancel = e => e && (e.name === 'AbortError' || e.code === 20);

export async function openFile() {
  if ((await confirmDiscardChanges(t('common.open'))) === 'cancel') return;
  if (tauriBridge.isTauri()) {
    try {
      const picked = await tauriBridge.openProjectPicker();
      if (!picked) return;
      const b = picked.bytes;
      await loadFile({ name: picked.name, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) });
    } catch (e) {
      if (isUserCancel(e)) return;
      await modalAlert(t('filePicker.importFailedTitle'), tf('filePicker.importFailedMsg', e && e.message ? e.message : String(e)));
    }
    return;
  }
  // 移动端 File System Access 选择器提交不可靠，统一走隐藏 <input type=file>
  // noinspection JSUnresolvedVariable
  if (window.showOpenFilePicker && !hasCoarsePointer() && !isNarrowLayout()) {
    try {
      const [h] = await window.showOpenFilePicker({
        types: [{ description: t('filePicker.project'), accept: { 'application/json': ['.pdraw'] } }],
        multiple: false,
      });
      state.fileHandle = h;
      await loadFile(await h.getFile());
    } catch (e) {
      if (isUserCancel(e)) return;
      await modalAlert(t('filePicker.importFailedTitle'), tf('filePicker.importFailedMsg', e && e.message ? e.message : String(e)));
    }
    return;
  }
  document.getElementById('file-import').click();
}

// 工程存盘字节：STORE-only zip（project.json + 音频原始字节），见 project-file.js。
// 音频不再 base64 进 JSON —— 无损整曲上百 MB 时，base64 会让打开多等几秒、多占几百 MB。
function projectBytes() {
  return packProject(exportProject(), state.audios);
}

export async function saveFile() {
  if (tauriBridge.isTauri()) {
    if (!tauriBridge.lastPath()) { await saveFileAs(); return; }
    await ensureProjectKey();
    await refreshTexBase64Cache();
    await tauriBridge.writeProjectBytes(tauriBridge.lastPath(), projectBytes());
    setDirty(false);
    return;
  }
  if (!state.fileHandle || !state.fileHandle.createWritable) {
    await saveFileAs();
    return;
  }
  await ensureProjectKey();
  await refreshTexBase64Cache();
  await writeProjectBytes(state.fileHandle, projectBytes());
}

/** 写入工程字节（File System Access 的 handle）；失败（权限/占位文件等）退回「另存为」。 */
export async function writeProjectBytes(handle, bytes) {
  try {
    const w = await handle.createWritable();
    await w.write(bytes); await w.close();
    setDirty(false);
  } catch (e) {
    await saveFileAs();
  }
}

// 通过系统保存选择器写文件，或在不支持 File System Access API 时改用下载。
// keepHandle=true 会更新 state.fileHandle（另存为）；markSaved=true 会在成功后清除 dirty。
async function writeWithPicker(data, { suggestedName, description, mime, ext, keepHandle, markSaved }) {
  if (tauriBridge.isTauri()) {
    try {
      const path = await tauriBridge.saveFilePicker(suggestedName, ext, data);
      if (!path) return;
      if (keepHandle) tauriBridge.setLastPath(path);
      if (markSaved) setDirty(false);
    } catch (e) { /* 取消则忽略 */ }
    return;
  }
  // noinspection JSUnresolvedVariable
  if (window.showSaveFilePicker) {
    try {
      const h = await window.showSaveFilePicker({
        suggestedName,
        types: [{ description, accept: { [mime]: [ext] } }],
      });
      if (keepHandle) state.fileHandle = h;
      const w = await h.createWritable();
      await w.write(data); await w.close();
      if (markSaved) setDirty(false);
    } catch (e) {
      // 用户取消选择器：不下载，也不改变当前状态
    }
    return;
  }
  downloadBlob(data, mime, suggestedName);
  if (markSaved) setDirty(false);
}

export async function saveFileAs() {
  await ensureProjectKey();
  await refreshTexBase64Cache();
  await writeWithPicker(projectBytes(), {
    suggestedName: (state.name || 'my_animation') + '.pdraw',
    description: t('filePicker.projectFile'),
    mime: 'application/zip',
    ext: '.pdraw',
    keepHandle: true,
    markSaved: true,
  });
}

// 导出动画（.pdrawc 二进制，给模组 /pdraw play 播放），不改变当前工程 fileHandle
export async function exportAnimation() {
  const hasKey = await ensureProjectKey();
  if (!hasKey) {
    await modalAlert(t('alert.exportFailed'), t('alert.cryptoUnsupported'));
    return;
  }
  await refreshTexBase64Cache();
  const bytes = await buildPdrawc(state, name => {
    const b64 = _texBase64Cache[name];
    return b64 ? base64ToBytes(b64) : null;
  });
  await writeWithPicker(bytes, {
    suggestedName: (state.name || 'my_animation') + '.pdrawc',
    description: t('filePicker.playback'),
    mime: 'application/octet-stream',
    ext: '.pdrawc',
    keepHandle: false,
    markSaved: false,
  });
}

// 单效果/效果包导出共用：密钥或效果缺失时的统一失败路径
async function requireExportTarget(effectId) {
  const hasKey = await ensureProjectKey();
  if (!hasKey) {
    await modalAlert(t('alert.exportFailed'), t('alert.cryptoUnsupported'));
    return { ok: false, code: 'no-key' };
  }
  const list = state.effects || [];
  const fx = list.find(e => e && e.id === effectId) || list[0];
  if (!fx) {
    await modalAlert(t('alert.exportFailed'), t('eff.export.noEffect'));
    return { ok: false, code: 'no-effect' };
  }
  return { ok: true, fx };
}

// 导出单条效果：一个文件一条效果，供分享；与整个工程导 .pdrawc 走同一套编译/签名流程。
// 表达不了的字段会抛带具体信息的错误（不产出文件）。
export async function exportEffectFile(effectId) {
  const target = await requireExportTarget(effectId);
  if (!target.ok) return target;
  const fx = target.fx;
  const project = { effects: [fx], timeline: { blocks: [] }, textures: [], meshes: [] };
  const warns = collectExportIssues(project, { textures: state.textures }).issues
    .filter(i => i.level === 'warn');
  let bytes;
  try {
    bytes = await exportEffectAsPdrawc(fx, { key: state.key, textures: state.textures });
  } catch (e) {
    const lines = (e.issues || []).map(i => '· ' + i.path + ' → ' + i.code + (i.detail ? '（' + i.detail + '）' : ''));
    await modalAlert(t('alert.exportFailed'), (e.message || String(e)) + (lines.length ? '\n' + lines.join('\n') : ''));
    return { ok: false, code: e.name === 'EffectExportError' ? 'issues' : 'build-failed', issues: e.issues || [] };
  }
  if (warns.length > 0) {
    const lines = warns.map(i => i.code + '：' + i.path);
    await modalAlert(t('eff.export.warnTitle'), lines.join('\n'));
  }
  await writeWithPicker(bytes, {
    suggestedName: (fx.name || 'effect') + '.pdrawc',
    description: t('filePicker.playback'),
    mime: 'application/octet-stream',
    ext: '.pdrawc',
    keepHandle: false,
    markSaved: false,
  });
  return { ok: true, bytes: bytes.length, warnings: warns.length };
}

// 导出效果包（.pdpack）：zip 内带可编辑定义 + 可播放资产 + 贴图 + 基本信息与签名。
export async function exportEffectPackFile(effectId) {
  const target = await requireExportTarget(effectId);
  if (!target.ok) return target;
  const fx = target.fx;
  let built;
  try {
    built = await buildEffectPack({ effect: fx, textures: state.textures, key: state.key });
  } catch (e) {
    await modalAlert(t('alert.exportFailed'), String(e && e.message ? e.message : e));
    return { ok: false, code: 'build-failed' };
  }
  if (!built.ok) {
    await modalAlert(t('alert.exportFailed'), built.error);
    return { ok: false, code: 'build-failed' };
  }
  await writeWithPicker(built.bytes, {
    suggestedName: (fx.name || 'effect') + '.pdpack',
    description: t('eff.pack.fileDesc'),
    mime: 'application/octet-stream',
    ext: '.pdpack',
    keepHandle: false,
    markSaved: false,
  });
  return { ok: true, bytes: built.bytes.length };
}

// 导入效果包：读入 + 核对签名 + 插入一条效果（贴图同名不同内容会自动重命名并改写引用）。
export async function importEffectPackFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const r = await importEffectPack(state, bytes);
  if (!r.ok) {
    await modalAlert(t('eff.pack.importFailed'), r.error || '');
    return r;
  }
  const sigText = r.verify === 'valid'
    ? (r.by ? t('eff.pack.signedBy') + ' ' + r.by : t('eff.pack.signed'))
    : (r.verify === 'invalid' ? t('eff.pack.invalidSig') : t('eff.pack.unsigned'));
  // 贴图因同名不同内容被重命名（引用已同步改写）后必须告知用户，否则会疑惑名称多出的「-2」。
  /** @type {Object<string, string>} */
  const renames = r.renames;
  const renameLines = Object.entries(renames).map(([from, to]) => '· ' + from + ' → ' + to);
  const renameNote = renameLines.length > 0
    ? '\n' + t('eff.pack.renamedMsg') + '\n' + renameLines.join('\n')
    : '';
  await modalAlert(t('eff.pack.importedTitle'), t('eff.pack.importedMsg') + '\n' + sigText + renameNote);
  selectEffect(state, r.effect.id);
  setDirty(true);
  if (typeof refreshFunctionPanel === 'function') refreshFunctionPanel();
  refreshTreePanels();
  return r;
}

// 新建/预设新建共用的工程重置：清空对象、命名、重置句柄/循环、补密钥。
async function resetProjectState(name) {
  pushUndo();
  clearObjectState();
  state.name = (name || 'my_animation').trim().slice(0, MAX_PROJECT_NAME_LEN) || 'my_animation';
  state.fileHandle = null;
  tauriBridge.clearLastPath();
  state.loop = false;
  state.key = null;
  try {
    const pair = await generateKeyPair();
    state.key = { alg: KEY_ALG, private: pair.private, public: pair.public };
  } catch (_) { /* 浏览器不支持：导出时再提示 */ }
  state.hasProject = true;
  document.getElementById('tl-loop').checked = false;
  updateLoopIndicator();
}

// 项目结构整体变化后刷新底部标签轨与动画总时长（用到时才加载）。
function refreshTreePanels() {
  import('../ui/timeline-tree.js').then((m) => { if (m.refreshTimelineTree) m.refreshTimelineTree(); }).catch(() => {});
  import('../main.js').then((m) => { if (m.updateAnimationDuration) m.updateAnimationDuration(); }).catch(() => {});
}

// 以给定名称创建空白动画（不询问、不确认，只执行新建）。
export async function createBlankProject(name) {
  await resetProjectState(name);
  updateTimeUI(); rebuildPoints();
  if (typeof refreshTexturePanel === 'function') refreshTexturePanel();
  if (typeof refreshFunctionPanel === 'function') refreshFunctionPanel();
  try {
    const { refreshTimelineTree } = await import('../ui/timeline-tree.js');
    if (typeof refreshTimelineTree === 'function') refreshTimelineTree();
  } catch (_) { /* 按需加载失败不影响新建流程 */ }
  refreshTreePanels();
  setDirty(false);
}

// 询问项目名：空名视为取消（红框 + 提示），返回裁剪后的名称或 null。
export async function promptProjectName(title, def) {
  const name = await modalPrompt(title, def, t('newProject.name'), {
    maxlength: MAX_PROJECT_NAME_LEN,
    validate: v => (v && v.trim()) ? { ok: true } : { ok: false, message: t('newProject.nameEmpty') },
  });
  return name ? name.trim().slice(0, MAX_PROJECT_NAME_LEN) : null;
}

// 新建空白动画（左上角「新建」入口）：先确认未保存更改，再询问项目名。
export async function newFile() {
  const r = await confirmDiscardChanges(t('common.new'));
  if (r === 'cancel') return;
  const name = await promptProjectName(t('newProject.title'), 'my_animation');
  if (!name) return;
  await createBlankProject(name);
}

// 以预设创建项目：清空后以给定名称新建，并加入一个该预设的函数对象。
// 含内容的项目保持 dirty=true（未保存），与空白项目不同。
export async function createProjectFromPreset(presetId, name) {
  await resetProjectState(name);
  if (typeof refreshTexturePanel === 'function') refreshTexturePanel();
  try {
    const { refreshTimelineTree } = await import('../ui/timeline-tree.js');
    if (typeof refreshTimelineTree === 'function') refreshTimelineTree();
  } catch (_) { /* 按需加载失败不影响新建流程 */ }
  createFunctionObject(presetId); // 内部会重建粒子并把项目标为未保存
  refreshTreePanels();
  updateTimeUI(); // 在函数对象加入后刷新时长显示（createFunctionObject 内部已重建索引）
}

// 有未保存更改时弹三键确认：取消 = 中止；不保存 = 丢弃继续；保存并<动作> = 保存后继续。
// 返回 'cancel' | 'discard' | 'save'。
export async function confirmDiscardChanges(actionLabel) {
  if (!state.dirty) return 'discard';
  const r = await buildModal({
    title: t('confirm.unsavedTitle'),
    message: t('confirm.unsavedMsg'),
    buttons: [
      { label: t('common.cancel'), value: 'cancel' },
      { label: t('confirm.discard'), value: 'discard', danger: true },
      { label: t('confirm.saveAnd') + actionLabel, value: 'save', primary: true },
    ],
    cancelValue: 'cancel',
  });
  if (r === 'save') await saveFile();
  return r;
}
