// 导出/导入/文件：.pdraw/.json 的写与读、贴图 base64、File System Access 保存/打开、新建与导出流程。

import { t, tf } from '../i18n/i18n.js';
import { hasCoarsePointer, isNarrowLayout } from '../app/device.js';
import { state, setDirty, projectEditRevision, DEFAULT_EASING, UV_MODES, isKnownTrackPr, nextId, clearObjectState, MAX_PROJECT_NAME_LEN } from '../state/constants.js';
import { pushUndo } from '../state/undo.js';
import { updateLoopIndicator } from '../ui/fx-panel.js';
import { updateTimeUI, refreshProjectPanels } from '../main.js';
import { rotToTarget } from '../objects/cam-math.js';
import { refreshLoadedTextures, refreshTexturePanel } from '../ui/texture-editor.js';
import { buildModal, modalPrompt, modalAlert } from '../ui/ui.js';
import { generateKeyPair, KEY_ALG, base64ToBytes, bytesToBase64 } from '../export/crypto.js';
import { buildPdrawc } from '../export/pdrawc.js';
import { LIB_VERSION, parseLibrary, serializeLibrary, mergeLibrary, checkRequirements, libraryIndex } from './asset-library.js';
import { exportEffectAsPdrawc, collectExportIssues } from '../effects/effect-export.js';
import { clearAllConsoles } from '../effects/script-console.js';
import { buildEffectPack, importEffectPack } from '../effects/effect-pack.js';
import { selectEffect, insertEffectFromTemplate, nextEffectId } from '../effects/effect-actions.js';
import { PROJECT_VERSION, normalizeEffect, defaultTimeline, blockingIssues } from '../effects/effect-model.js';
import { checkProjectVersion, parseProjectDoc } from './project-format.js';
import { readPointSets } from './point-sets.js';
import { sampleProjectMesh } from '../effects/point-sampling.js';
import { encodePNG } from '../export/png.js';
import { audioPropBase, normalizeAudioProps } from '../objects/audio-props.js';
import { clearAudioCache, stopAudio, decodeAsset } from '../objects/audio-playback.js';
import { parseWav } from '../objects/wav-pcm.js';
import { packProject, unpackProject } from './project-file.js';
import { validRenderOptions } from '../state/particle-render-options.js';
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
export async function ensureProjectKey(project = state) {
  if (project.key && project.key.alg === KEY_ALG && project.key.private && project.key.public) return true;
  const projectFile = project.projectFile;
  try {
    const pair = await generateKeyPair();
    if (project.projectFile !== projectFile) return false;
    if (parseProjectKey(project.key)) return true;
    project.key = { alg: KEY_ALG, private: pair.private, public: pair.public };
    return true;
  } catch (_) {
    return false; // 浏览器不支持：保持无密钥，保存仍可进行，导出时再提示
  }
}

// 应用工程密钥：有则采用；无则自动生成。返回是否生成了新密钥。
export async function applyProjectKey(obj, project = state) {
  const existing = parseProjectKey(obj.key);
  project.key = existing;
  return existing ? false : ensureProjectKey(project);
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

export async function base64ToTexture(name, b64) {
  const bytes = base64ToBytes(b64);
  const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  try {
    const { w, h, data } = bitmapPixels(bmp);
    return { name, width: w, height: h, data };
  } finally {
    bmp.close();
  }
}
// 预计算缓存：exportProject 同步读取（异步刷新；贴图新建/编辑/删除/重命名后调用）
export let _texBase64Cache = {};
export async function refreshTexBase64Cache() {
  const c = {};
  for (const [name, t] of Object.entries(state.textures)) {
    c[name] = textureToBase64(t);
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
  if (v[0] || v[1] || v[2]) o.vel = v.slice();
  if (pt.uv && pt.uv.texture) o.uv = serializeUV(pt.uv);
  if (pt.st) o.st = pt.st;
  if (pt.ent) o.ent = { p: pt.ent.p, d: pt.ent.d != null ? pt.ent.d : 5 };
  if (pt.life != null && pt.life >= 0) o.life = pt.life;   // -1=无限，省略字段
  // 广告牌默认开；自转空间默认 local（v17 新增字段）
  if (pt.billboard === false) o.bb = 0;
  if (pt.spinSpace === 'world') o.ssp = 1;
  if (pt.renderOptions != null) o.renderOptions = structuredClone(pt.renderOptions);
  return o;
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

// 导出工程（.pdraw）：独立粒子与轨道（函数对象已合并进效果线，不再有 f[] 段）
export function exportProject() {
  const p = state.particles.map(serializeParticle);
  const t = state.tracks.map(tr => {
    const velocity = tr.pr.startsWith('vel.');
    const o = { pr: tr.pr, ids: tr.ids.slice(), kf: tr.kf.map(k => [k[0], velocity ? k[1] : r3(k[1]), encodeEasing(k[2])]) };
    if (tr.m === 'op') o.m = 'op';
    return o;
  });
  // 组：粒子全部来自手动放置，没有派生粒子，成员原样写
  const g = {};
  for (const [name, members] of Object.entries(state.groups)) {
    if (members.length) g[name] = members;
  }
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
  const result = { v: PROJECT_VERSION, loop: state.loop, g, p, t, tex, guv };
  // 效果模型（v20）：一个工程 = 若干效果，一个效果 = 若干层；效果在时间轴上的位置就是 start/duration。
  // 空数组也要写：让 v20 的工程结构明确存在，读的时候不用靠「有没有这个键」猜格式。
  result.effects = (state.effects || []).map((fx, i) => normalizeEffect(fx, i));
  result.timeline = state.timeline || defaultTimeline();
  if (state.pointSets.length) result.pointSets = readPointSets(state.pointSets);
  if (state.meshes.length) result.meshes = structuredClone(state.meshes);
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

export function parseParticlesTracks(obj, project = state) {
  project.particles = (obj.p || []).map(pt => {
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
      ...(pt.renderOptions != null && { renderOptions: structuredClone(pt.renderOptions) }),
    };
  });
  project.groups = Object.fromEntries(Object.entries(obj.g || {}).map(([name, members]) => [name, members.slice()]));
  project.groupUV = Object.fromEntries(Object.entries(obj.guv || {}).map(([name, uv]) => [name, parseUV(uv)]));
  project.groupSpinSpace = Object.fromEntries(Object.entries(obj.gss || {}).map(([name, v]) => [name, v === 1 ? 'local' : 'world']));
  project.groupRotSpace = Object.fromEntries(Object.entries(obj.grs || {}).map(([name, v]) => [name, v === 1 ? 'local' : 'world']));
  project.tracks = (obj.t || []).map(tr => {
    return {
      pr: tr.pr,
      m: tr.m === 'op' ? 'op' : 'set',
      ids: (tr.ids || []).slice(),
      kf: (tr.kf || []).map(k => [k[0], k[1], Array.isArray(k[2]) ? k[2].slice() : (Number.isInteger(k[2]) ? k[2] : DEFAULT_EASING)]),
    };
  }).filter(tr => isKnownTrackPr(tr.pr));   // 属性名不认识的轨道丢掉，不改成假轨道
  project.loop = !!obj.loop;
  project.cameras = (obj.cam || []).map(c => {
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

/**
 * 旧「函数对象」（.pdraw 的 f[] 段）合并成效果脚本层。v20 起没有独立函数对象实体，
 * 打开旧工程时把每个函数对象转成「一条效果 + 一个脚本层」，轨道跟着搬家：
 * 位移和自转转成面板可编辑的轨道，其余原生轨道保留原值并指向新函数。
 */
export function migrateLegacyFunctions(fs, effects, tracks) {
  for (const o of (Array.isArray(fs) ? fs : [])) {
    if (!o || !o.id) continue;
    const legacyId = String(o.id);
    const name = String(o.name || '函数对象');
    const vars = Object.entries(o.vars || {});
    const layer = {
      kind: 'script', name, enabled: true, blend: o.blend === 'additive' ? 'additive' : 'normal',
      source: o.source != null ? String(o.source) : '',
      vars: vars.map(([k, v]) => ({ name: k, base: Number(v?.b ?? v?.base ?? v) || 0 })),
      tracks: {},
    };
    if (Number.isInteger(o.seed)) layer.seed = o.seed;
    layer.spinSpace = o.ss === 1 ? 'local' : 'world';
    if (o.uv?.texture) layer.uv = parseUV(o.uv);
    if (o.renderOptions != null) {
      if (!validRenderOptions(o.renderOptions)) throw new Error(name + ' · ' + t('eff.preview.renderOptionsInvalid'));
      layer.renderOptions = structuredClone(o.renderOptions);
    }
    for (const [k, v] of vars) {
      if (v && Array.isArray(v.kf) && v.kf.length) {
        layer.tracks['vars.' + k] = { kf: v.kf.filter(x => Array.isArray(x) && x.length >= 2)
          .map(x => [Number(x[0]) - (Number(o.st) || 0), x[1], x[2] ?? 3]) };
      }
    }
    const effect = {
      id: nextEffectId(effects), name,
      start: o.st || 0,
      duration: Number(o.duration) > 0 ? Number(o.duration) : 5000,
      center: (o.center || [0, 0, 0]).slice(0, 3).map(Number),
      tracks: {},
      layers: [layer],
    };
    const remaining = [];
    const owns = id => id === legacyId || id === 'f:' + legacyId;
    for (const tr of tracks) {
      if (!tr.ids.some(owns)) { remaining.push(tr); continue; }
      const match = /^(pos|spin)\.([xyz])$/.exec(tr.pr);
      const position = match?.[1] === 'pos';
      const owner = position ? effect : layer;
      const target = match && (position ? 'center.' : 'rot.') + match[2];
      if (!target || owner.tracks[target] || (!position && tr.m === 'op')) {
        remaining.push({ ...tr, ids: tr.ids.map(id => owns(id) ? 'f:' + effect.id + ':0' : id) });
        continue;
      }
      const offset = position && tr.m === 'op' ? effect.center['xyz'.indexOf(match[2])] : 0;
      owner.tracks[target] = { kf: tr.kf.map(([ms, v, ease]) => [ms - effect.start, v + offset, ease]) };
      const ids = tr.ids.filter(id => !owns(id));
      if (ids.length) remaining.push({ ...tr, ids });
    }
    effects.push(normalizeEffect(effect));
    tracks.splice(0, tracks.length, ...remaining);
  }
}

// 后选的文件优先。慢文件的读取、图集解码或密钥生成完成时不能覆盖后打开的工程。
let openSequence = 0;
export async function importProject(obj, audio = null, request = ++openSequence) {
  // 版本检查：旧工程直接拒绝，不做迁移；检查放在 pushUndo 之前，被拒绝的文件不留撤销痕迹。
  const parsed = parseProjectDoc(obj);
  if (!parsed.ok) {
    const err = new Error(parsed.reason);
    err.code = parsed.code;
    err.version = parsed.version;
    err.required = parsed.required;
    throw err;
  }
  for (const [index, particle] of (obj.p || []).entries()) {
    if (!validRenderOptions(particle.renderOptions)) {
      throw new Error('p[' + index + '].renderOptions · ' + t('eff.preview.renderOptionsInvalid'));
    }
  }
  const { effects, pointSets, timeline, meshes } = parsed.project;
  for (const [i, effect] of effects.entries()) {
    for (const [j, layer] of effect.layers.entries()) {
      if (!validRenderOptions(layer.renderOptions)) {
        throw new Error(`effects[${i}].layers[${j}].renderOptions · ` + t('eff.preview.renderOptionsInvalid'));
      }
    }
  }
  // 先解出内嵌图集再替换工程，保证打开完成后立即保存也有完整像素。
  const textures = await Promise.all(Object.entries(obj.texData || {}).map(async ([name, b64]) => {
    try { return await base64ToTexture(name, b64); }
    catch (error) { throw new Error('texData[' + name + '] · ' + error.message); }
  }));
  const next = { effects, pointSets, timeline, meshes: structuredClone(meshes) };
  // 将已有网格排布还原为有序点快照。缺少原资产的引用保留，供面板重新指定。
  const meshById = new Map(meshes.filter(asset => asset?.id).map(asset => [asset.id, asset]));
  for (const fx of effects) for (const layer of fx.layers) {
    if (layer.placement?.type !== 'mesh') continue;
    const { meshId, mode, count } = layer.placement.params;
    const asset = meshById.get(meshId);
    if (asset) {
      const points = sampleProjectMesh(asset, mode, count, layer.emit.seed);
      layer.placement = { type: 'pointset', params: {}, pointSet: { name: asset.name || asset.id, points } };
    }
  }
  parseParticlesTracks(obj, next);
  // 资产库：随工程走（内容直接写在工程里）。缺字段时给空库，别让旧文件把 state 弄成 undefined。
  const libParsed = obj.lib ? parseLibrary(obj.lib) : { ok: true, lib: { v: LIB_VERSION, name: '资产库', author: '', items: [] } };
  if (!libParsed.ok) throw new Error('lib · ' + libParsed.reason);
  next.assetLib = libParsed.lib;
  // 旧「函数对象」（f[] 段）合并成效果脚本层（v20 起没有独立函数对象）
  if (Array.isArray(obj.f) && obj.f.length > 0) migrateLegacyFunctions(obj.f, next.effects, next.tracks);
  next.textures = Object.fromEntries(textures.map(tex => [tex.name, tex]));
  next.texts = (obj.texts || []).map(parseText).filter(tx => tx.id);
  next.audios = (obj.audios || []).map(parseAudioAsset).filter(a => a.id);
  // 下拉时间轴启用集（v17）
  next.tlEnabled = {};
  if (obj.tlen && typeof obj.tlen === 'object') {
    for (const [key, props] of Object.entries(obj.tlen)) {
      if (!key || !Array.isArray(props) || props.length === 0) continue; // 丢弃历史空键与空属性表
      next.tlEnabled[key] = props.slice();
    }
  }
  // 原始音频字节：zip 容器里按 id 取条目（原字节），老格式从 audioData 的 base64 解回来
  if (audio) {
    for (const a of next.audios) a.data = audio.get(a.id) || null;
  } else if (obj.audioData && typeof obj.audioData === 'object') {
    for (const a of next.audios) {
      const b64 = obj.audioData[a.name];
      if (typeof b64 === 'string') a.data = base64ToBytes(b64);
    }
  }
  await applyProjectKey(obj, next);
  if (request !== openSequence) return false;
  pushUndo();
  Object.assign(state, next);
  state.projectFile = { handle: null, path: null };
  _texBase64Cache = { ...obj.texData };
  state.selectedText = null;
  state.selectedAudio = null;
  state.selectedEffectId = null;
  state.selectedLayerIndex = -1;
  state.currentTexture = null;
  clearAllConsoles();
  // 不同工程的音频 id 可能相同，先停掉旧源并清 PCM，再用新工程的原始字节注册。
  clearAudioCache();
  stopAudio();
  for (const a of state.audios) {
    if (!a.data) continue;
    if (a.fmt === 'wav') {
      const wav = parseWav(a.data);
      if (wav) setAssetWavPcm(a.id, a.data, wav);
    } else {
      void decodeAsset(a).catch(() => {});
    }
  }
  const tlLoop = document.getElementById('tl-loop');
  if (tlLoop) tlLoop.checked = state.loop;
  updateLoopIndicator();
  state.selected.clear(); state.selectedGroup = null; state.selectedCamera = null; state.time = 0;
  state.expandedParticles.clear(); state.expandedProps.clear();
  state.activeCamera = null;
  state.hasProject = true;
  updateTimeUI();
  refreshLoadedTextures();
  refreshTexturePanel();
  refreshProjectPanels();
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

// 文件读完、工程成功替换后才切换覆盖保存的位置。拖入的文件没有可写句柄。
export async function loadFile(file, { handle = null, path = null } = {}) {
  const request = ++openSequence;
  let doc, audio = null;
  try {
    const unpacked = await readProjectDocFrom(file);
    if (request !== openSequence) return false;
    doc = unpacked.doc;
    audio = unpacked.audio;
  } catch (e) {
    // 读不出内容或结构不对就是打不开，如实提示（悄悄失败会让用户以为「打开没反应」）
    if (request !== openSequence) return false;
    await modalAlert(t('filePicker.importFailedTitle'), tf('filePicker.importFailedMsg', e && e.message ? e.message : String(e)));
    return false;
  }
  const isProject = file.name.toLowerCase().endsWith('.pdraw') || doc?.f || doc?.v >= 2;
  if (!isProject) {
    // 不是工程文件（既没有 .pdraw 后缀也没有工程特征字段）：沿用笼统提示
    await modalAlert(t('filePicker.oldVersionTitle'), t('filePicker.oldVersionMsg'));
    return false;
  }
  const gate = checkProjectVersion(doc);
  if (!gate.ok) {
    // 版本号如实显示：用户需要看到「文件是 18，这版编辑器要 20」，而不是笼统的「版本过旧」。
    const tooNew = gate.code === 'version-too-new';
    await modalAlert(
      t(tooNew ? 'filePicker.versionTooNewTitle' : 'filePicker.oldVersionTitle'),
      tf(tooNew ? 'filePicker.versionTooNewMsg' : 'filePicker.versionTooOldMsg',
        gate.version == null ? '?' : gate.version, PROJECT_VERSION),
    );
    return false;
  }
  try {
    await importProject(doc, audio, request);
    if (request !== openSequence) return false;
  } catch (e) {
    if (request !== openSequence) return false;
    await modalAlert(t('filePicker.importFailedTitle'), tf('filePicker.importFailedMsg', e && e.message ? e.message : String(e)));
    return false;
  }
  state.fileHandle = handle;
  if (tauriBridge.isTauri()) tauriBridge.setLastPath(path);
  state.name = file.name.replace(/\.(json|pdraw)$/i, '').slice(0, MAX_PROJECT_NAME_LEN);
  setDirty(state.dirty); // 刷新标题（导入后无修改，标题不带未保存标记）
  return true;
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
      return await loadFile({ name: picked.name, arrayBuffer: async () => b }, { path: picked.path });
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
      return await loadFile(await h.getFile(), { handle: h });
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

async function writeHandle(handle, bytes) {
  const stream = await handle.createWritable();
  try {
    await stream.write(bytes);
    await stream.close();
  } catch (error) {
    try { await stream.abort(); } catch { /* 流可能已经关闭 */ }
    throw error;
  }
}

async function reportWriteError(error, projectFile) {
  if (isUserCancel(error)) return;
  await modalAlert(t(projectFile ? 'filePicker.saveFailed' : 'alert.exportFailed'), error?.message || String(error));
}

// 另存为和导出共用选择器。只有工程写入完成，才更新 Ctrl+S 的覆盖目标。
async function writeWithPicker(data, { suggestedName, description, mime, ext, keepHandle }) {
  const projectFile = state.projectFile;
  try {
    if (tauriBridge.isTauri()) {
      const path = await tauriBridge.saveFilePicker(suggestedName, ext, data);
      if (!path) return false;
      if (keepHandle && projectFile === state.projectFile) tauriBridge.setLastPath(path);
    } else if (window.showSaveFilePicker) {
      const handle = await window.showSaveFilePicker({
        suggestedName, types: [{ description, accept: { [mime]: [ext] } }],
      });
      await writeHandle(handle, data);
      if (keepHandle && projectFile === state.projectFile) state.fileHandle = handle;
    } else {
      downloadBlob(data, mime, suggestedName);
    }
    return true;
  } catch (error) {
    await reportWriteError(error, keepHandle);
    return false;
  }
}

function pickProjectDestination(bytes) {
  return writeWithPicker(bytes, {
    suggestedName: (state.name || 'my_animation') + '.pdraw',
    description: t('filePicker.projectFile'), mime: 'application/zip', ext: '.pdraw', keepHandle: true,
  });
}

function finishSave(projectFile, revision) {
  if (state.projectFile !== projectFile || projectEditRevision !== revision) return false;
  setDirty(false);
  return true;
}

// 旧句柄权限失效时可另存一份，原目标保留至另存成功。
export async function writeProjectBytes(handle, bytes) {
  const projectFile = state.projectFile, revision = projectEditRevision;
  try {
    await writeHandle(handle, bytes);
  } catch (error) {
    await reportWriteError(error, true);
    if (isUserCancel(error) || state.projectFile !== projectFile || !(await pickProjectDestination(bytes))) return false;
  }
  return finishSave(projectFile, revision);
}

let pendingSave = Promise.resolve();
function saveProject(chooseDestination) {
  const projectFile = state.projectFile;
  const write = async () => {
    if (projectFile !== state.projectFile) return false;
    try {
      const project = { key: state.key };
      await ensureProjectKey(project);
      if (projectFile !== state.projectFile) return false;
      state.key = project.key;
      await refreshTexBase64Cache();
      if (projectFile !== state.projectFile) return false;
      const revision = projectEditRevision;
      const bytes = projectBytes();
      if (!chooseDestination && tauriBridge.isTauri() && tauriBridge.lastPath()) {
        await tauriBridge.writeProjectBytes(tauriBridge.lastPath(), bytes);
      } else if (!chooseDestination && !tauriBridge.isTauri() && state.fileHandle?.createWritable) {
        return await writeProjectBytes(state.fileHandle, bytes);
      } else if (!(await pickProjectDestination(bytes))) {
        return false;
      }
      return finishSave(projectFile, revision);
    } catch (error) {
      await reportWriteError(error, true);
      return false;
    }
  };
  // 同一个文件的前一次写入关闭之后，才允许下一次写入覆盖它。
  pendingSave = pendingSave.then(write, write);
  return pendingSave;
}

export function saveFile() { return saveProject(false); }
export function saveFileAs() { return saveProject(true); }

// 导出供 /pdraw animation play 播放的签名文件，工程沿用自己的保存目标。
export async function exportAnimation() {
  const hasKey = await ensureProjectKey();
  if (!hasKey) {
    await modalAlert(t('alert.exportFailed'), t('alert.cryptoUnsupported'));
    return;
  }
  // 效果线经 collectExportIssues 编译成容器函数对象（v20 起没有独立函数对象实体）；
  // 有 error 级问题直接报，不产出文件。
  const project = { effects: state.effects || [], timeline: state.timeline || { blocks: [] }, textures: [], meshes: [] };
  const compiled = collectExportIssues(project, { textures: state.textures });
  const blocking = blockingIssues(compiled.issues);
  if (blocking.length) {
    const lines = blocking.map(i => '· ' + i.path + ' → ' + i.code + (i.detail ? '（' + i.detail + '）' : ''));
    await modalAlert(t('alert.exportFailed'), lines.join('\n'));
    return;
  }
  let bytes;
  try {
    await refreshTexBase64Cache();
    bytes = await buildPdrawc({ ...state, tracks: [...state.tracks, ...compiled.tracks] }, name => {
      const b64 = _texBase64Cache[name];
      return b64 ? base64ToBytes(b64) : null;
    }, compiled.functions);
  } catch (e) {
    await modalAlert(t('alert.exportFailed'), e.message || String(e));
    return;
  }
  await writeWithPicker(bytes, {
    suggestedName: (state.name || 'my_animation') + '.pdrawc',
    description: t('filePicker.playback'),
    mime: 'application/octet-stream',
    ext: '.pdrawc',
    keepHandle: false,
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
  const written = await writeWithPicker(bytes, {
    suggestedName: (fx.name || 'effect') + '.pdrawc',
    description: t('filePicker.playback'),
    mime: 'application/octet-stream',
    ext: '.pdrawc',
    keepHandle: false,
  });
  return written ? { ok: true, bytes: bytes.length, warnings: warns.length } : { ok: false, code: 'not-written' };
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
  const written = await writeWithPicker(built.bytes, {
    suggestedName: (fx.name || 'effect') + '.pdpack',
    description: t('eff.pack.fileDesc'),
    mime: 'application/octet-stream',
    ext: '.pdpack',
    keepHandle: false,
  });
  return written ? { ok: true, bytes: built.bytes.length } : { ok: false, code: 'not-written' };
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
  refreshProjectPanels();
  return r;
}

// 新建/预设新建共用的工程重置：清空对象、命名、重置句柄/循环、补密钥。
async function resetProjectState(name) {
  const request = ++openSequence;
  pushUndo();
  state.projectFile = { handle: null, path: null };
  _texBase64Cache = {};
  clearObjectState();
  clearAllConsoles();   // 控制台是会话内缓冲：换工程不带着上一条效果的输出
  state.name = (name || 'my_animation').trim().slice(0, MAX_PROJECT_NAME_LEN) || 'my_animation';
  state.loop = false;
  state.key = null;
  state.hasProject = true;
  document.getElementById('tl-loop').checked = false;
  updateLoopIndicator();
  const projectFile = state.projectFile;
  await ensureProjectKey();
  return request === openSequence && state.projectFile === projectFile;
}

// 以给定名称创建空白动画（不询问、不确认，只执行新建）。
export async function createBlankProject(name) {
  if (!(await resetProjectState(name))) return;
  updateTimeUI();
  refreshLoadedTextures();
  refreshTexturePanel();
  refreshProjectPanels();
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

// 以模板创建项目：清空后以给定名称新建，并插入一条该模板的效果（v20 起函数对象预设 = 效果模板）。
// 含内容的项目保持 dirty=true（未保存），与空白项目不同。
export async function createProjectFromPreset(presetId, name) {
  if (!(await resetProjectState(name))) return;
  const r = insertEffectFromTemplate(state.effects, presetId, { textures: state.textures });
  refreshLoadedTextures();
  refreshTexturePanel();
  if (!r.ok) throw new Error('没有这个预设：' + presetId);
  selectEffect(state, r.effect.id);
  setDirty(true);
  refreshProjectPanels();
  updateTimeUI();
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
  if (r === 'save' && !(await saveFile())) return 'cancel';
  return r;
}
