import { TRAIL_GEOMETRY_LIMITS, DEFAULT_RENDER_OPTIONS, DEFAULT_TRAIL_STYLE, enabledRenderOptions, SCENE_MATERIAL_KEYS } from '../state/particle-render-options.js';
// .pdrawc 二进制播放格式：编码/解码/签名/验签（纯逻辑）。规范见 docs/pdrawc-format.md。
// body 用 raw DEFLATE 压缩，签名覆盖压缩后的完整字节。
// noinspection JSBitwiseOperatorUsage  （二进制位标志解析，按位运算是有意为之）

import { base64ToBytes, bytesToBase64, signData, verifyData } from './crypto.js';
import { EASINGS, EASING_NONE } from '../script/easing-constants.js';
import { audioPropBase } from '../objects/audio-props.js';
import { tf } from '../i18n/i18n.js';

export const PDRAWC_MAGIC = new Uint8Array([0x50, 0x44, 0x43, 0x31]); // "PDC1"
export const PDRAWC_VERSION = 24;

// v18 起共用主体布局；v19 起按版本读取条目末尾的运动外观。
export const PDRAWC_MIN_VERSION = 18;
export const PDRAWC_SIG_LEN = 64;
export const PDRAWC_PUB_LEN = 32;

// 与播放端 PdrawcReader 的 count 上限一致。
const COUNT_LIMIT = {
  textures: 4096, particles: 131072, groups: 65536, functions: 16384, cameras: 4096,
  texts: 16384, audios: 256, tracks: 65536, keyframes: 262144, ids: 262144, chars: 262144, beats: 262144,
};
const BODY_LIMIT = 64 * 1024 * 1024;

// pr → 枚举（编号和播放端解码一致）
export const PR_ENUM = {
  'pos.x': 0, 'pos.y': 1, 'pos.z': 2,
  'vel.x': 3, 'vel.y': 4, 'vel.z': 5,
  'col.r': 6, 'col.g': 7, 'col.b': 8, 'col.a': 9,
  'scl.x': 10, 'scl.y': 11, 'scl.z': 12,
  'rot.x': 13, 'rot.y': 14, 'rot.z': 15,
  'spin.x': 16, 'spin.y': 17, 'spin.z': 18,
  'center.x': 19, 'center.y': 20, 'center.z': 21,
  'fov': 22,
  'target.x': 23, 'target.y': 24, 'target.z': 25,
  // v18：音频对象的播放属性（标量，属主是音频对象）
  'vol': 26, 'speed': 27, 'pan': 28, 'fadeIn': 29, 'fadeOut': 30,
};
export const PR_BY_ENUM = Object.fromEntries(Object.entries(PR_ENUM).map(([k, v]) => [v, k]));

const UV_MODE = { static: 0, fill: 1, animated: 2 };
const UV_MODE_BY = ['static', 'fill', 'animated'];

// —— raw DEFLATE ——

async function deflateRaw(bytes) {
  if (typeof CompressionStream === 'undefined') throw new Error('CompressionStream unavailable');
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new Error('DecompressionStream unavailable');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// —— 字节写入 / 读取 ——

class ByteWriter {
  constructor() { this.parts = []; this.len = 0; }
  u8(v) { this.parts.push(new Uint8Array([v & 0xff])); this.len += 1; }
  bytes(u8) { this.parts.push(u8); this.len += u8.length; }
  f32(v) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setFloat32(0, v, true);
    this.bytes(b);
  }
  varint(n) {
    n = Math.max(0, Math.floor(n));
    if (!Number.isFinite(n) || n > 2147483647) throw new Error(tf('pdrawc.intRange', n));
    while (n >= 0x80) {
      this.u8((n & 0x7f) | 0x80);
      n = Math.floor(n / 128);
    }
    this.u8(n);
  }
  count(n, kind, owner = kind) {
    if (n > COUNT_LIMIT[kind]) throw new Error(tf('pdrawc.countRange', owner, n, COUNT_LIMIT[kind]));
    this.varint(n);
  }
  str(s) {
    const b = new TextEncoder().encode(s == null ? '' : String(s));
    this.varint(b.length);
    this.bytes(b);
  }
  toUint8Array() {
    const out = new Uint8Array(this.len);
    let off = 0;
    for (const p of this.parts) { out.set(p, off); off += p.length; }
    return out;
  }
}

class ByteReader {
  constructor(bytes) { this.b = bytes; this.pos = 0; }
  get remaining() { return this.b.length - this.pos; }
  u8() {
    if (this.remaining < 1) throw new Error('pdrawc: truncated byte');
    return this.b[this.pos++];
  }
  bytes(n) {
    if (n < 0 || this.remaining < n) throw new Error('pdrawc: truncated bytes');
    const out = this.b.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  f32() {
    const b = this.bytes(4);
    return new DataView(b.buffer, b.byteOffset, 4).getFloat32(0, true);
  }
  varint() {
    let result = 0;
    let shift = 0;
    while (true) {
      const b = this.u8();
      result += (b & 0x7f) * (2 ** shift);
      if ((b & 0x80) === 0) {
        if (result > 2147483647) throw new Error('pdrawc: varint out of range');
        return result;
      }
      shift += 7;
      if (shift > 35) throw new Error('pdrawc: varint overflow');
    }
  }
  str() {
    const n = this.varint();
    const b = this.bytes(n);
    return new TextDecoder().decode(b);
  }
}

// —— 子结构编码 ——

function uvExprString(v) { return (v == null || v === '') ? null : String(v); }
function uvExprArray(v) { return Array.isArray(v) ? [uvExprString(v[0]), uvExprString(v[1])] : [null, null]; }

function writeUV(w, uv, texIndex) {
  w.varint(texIndex);
  w.u8(UV_MODE[uv.mode] != null ? UV_MODE[uv.mode] : 0);
  const texSize = (uv.texSize || [16, 16]).slice(0, 2);
  const uvStart = (uv.uvStart || [0, 0]).slice(0, 2);
  const uvSize = (uv.uvSize || [0, 0]).slice(0, 2);
  const uvStep = (uv.uvStep || [0, 0]).slice(0, 2);
  w.varint(texSize[0] | 0); w.varint(texSize[1] | 0);
  w.varint(uvStart[0] | 0); w.varint(uvStart[1] | 0);
  w.varint(uvSize[0] | 0); w.varint(uvSize[1] | 0);
  w.varint(uvStep[0] | 0); w.varint(uvStep[1] | 0);
  w.f32(uv.fps != null ? uv.fps : 1);
  w.varint(uv.maxFrame != null ? uv.maxFrame : 1);
  w.u8(uv.loop != null && uv.loop === false ? 0 : 1);
  // UV 字段表达式（v10 起）
  const startExpr = uvExprArray(uv.uvStartExpr);
  const sizeExpr = uvExprArray(uv.uvSizeExpr);
  const stepExpr = uvExprArray(uv.uvStepExpr);
  const fpsExpr = uvExprString(uv.fpsExpr);
  const maxFrameExpr = uvExprString(uv.maxFrameExpr);
  let flags = 0;
  if (startExpr[0]) flags |= 1;
  if (startExpr[1]) flags |= 2;
  if (sizeExpr[0]) flags |= 4;
  if (sizeExpr[1]) flags |= 8;
  if (stepExpr[0]) flags |= 16;
  if (stepExpr[1]) flags |= 32;
  if (fpsExpr) flags |= 64;
  if (maxFrameExpr) flags |= 128;
  w.u8(flags);
  if (startExpr[0]) w.str(startExpr[0]);
  if (startExpr[1]) w.str(startExpr[1]);
  if (sizeExpr[0]) w.str(sizeExpr[0]);
  if (sizeExpr[1]) w.str(sizeExpr[1]);
  if (stepExpr[0]) w.str(stepExpr[0]);
  if (stepExpr[1]) w.str(stepExpr[1]);
  if (fpsExpr) w.str(fpsExpr);
  if (maxFrameExpr) w.str(maxFrameExpr);
}

function writeEnt(w, ent) {
  w.str(ent.p);
  w.varint(ent.d != null ? ent.d : 5);
}

function writeEasing(w, e, owner, index) {
  if (e === EASING_NONE) {
    w.u8(2); // 无缓动（阶跃）
  } else if (Number.isInteger(e) && e >= 0 && e < EASINGS.length) {
    w.u8(0);
    w.varint(e);
  } else if (Array.isArray(e) && e.length === 4 && [0, 1, 2, 3].every(i => finiteF32(e[i]))
      && e[0] >= 0 && e[0] <= 1 && e[2] >= 0 && e[2] <= 1) {
    w.u8(1);
    for (const v of e) w.f32(v);
  } else {
    throw new Error(tf('pdrawc.keyEasing', owner, index));
  }
}

function finiteF32(v) {
  return Number.isFinite(v) && Number.isFinite(Math.fround(v));
}

function writeKf(w, kf, owner, defaultEasing) {
  w.count(kf.length, 'keyframes', owner);
  let previous = 0;
  for (let i = 0; i < kf.length; i++) {
    const k = kf[i];
    if (!Array.isArray(k) || !finiteF32(k[1])) throw new Error(tf('pdrawc.keyValue', owner, i + 1));
    const ms = Math.round(k[0]);
    if (!Number.isFinite(k[0]) || k[0] < 0 || ms > 2147483647 || ms < previous) {
      throw new Error(tf('pdrawc.keyTime', owner, i + 1));
    }
    previous = ms;
    w.varint(ms);
    w.f32(k[1]);
    writeEasing(w, k[2] ?? defaultEasing, owner, i + 1);
  }
}

function writeRef(w, kind, index) {
  w.u8(kind);
  w.varint(index);
}

function writeRenderOptions(w, raw) {
  const options = enabledRenderOptions(raw);
  if (!options) { w.u8(0); return; }
  const style = options.trailStyle;
  const geometry = style?.geometry;
  const styleBits = style && options.trailTicks > 0
    ? (style.lingerTicks !== DEFAULT_TRAIL_STYLE.lingerTicks ? 1 : 0)
      | (style.tailWidth !== DEFAULT_TRAIL_STYLE.tailWidth ? 2 : 0)
      | (style.headWidth !== DEFAULT_TRAIL_STYLE.headWidth ? 4 : 0)
      | (style.tailColor != null ? 8 : 0) | (style.headColor != null ? 16 : 0)
    : 0;
  const bits = (options.alignVelocity ? 1 : 0) | (options.softFade > 0 ? 2 : 0) | (options.trailTicks > 0 ? 4 : 0)
    | (options.trailSides > 0 ? 8 : 0) | (styleBits ? 16 : 0) | (options.sceneMaterial ? 32 : 0) | (options.model ? 64 : 0)
    | (geometry ? 128 : 0);
  w.u8(bits);
  if (bits & 1) w.f32(options.stretch);
  if (bits & 2) w.f32(options.softFade);
  if (bits & 4) w.u8(options.trailTicks);
  if (bits & 8) w.u8(options.trailSides);
  if (styleBits) {
    w.u8(styleBits);
    if (styleBits & 1) w.varint(style.lingerTicks);
    if (styleBits & 2) w.f32(style.tailWidth);
    if (styleBits & 4) w.f32(style.headWidth);
    if (styleBits & 8) for (const v of style.tailColor) w.f32(v);
    if (styleBits & 16) for (const v of style.headColor) w.f32(v);
  }
  if (bits & 32) for (const key of SCENE_MATERIAL_KEYS) w.f32(options.sceneMaterial[key]);
  if (bits & 64) w.str(options.model);
  if (geometry) {
    const { hideHead, profile, twistDegrees, maxLength } = geometry;
    w.u8((hideHead ? 1 : 0) | (profile ? 2 : 0) | (profile?.closed ? 4 : 0));
    w.f32(twistDegrees);
    w.f32(maxLength);
    if (profile) {
      w.u8(profile.points.length);
      for (const [x, y] of profile.points) { w.f32(x); w.f32(y); }
    }
  }
}

function readRenderOptions(r, version) {
  const bits = r.u8();
  if (bits > (version >= 24 ? 255 : version >= 23 ? 127 : version >= 21 ? 31 : version >= 20 ? 15 : 7)) throw new Error('pdrawc: invalid particle render option flags');
  if (bits === 0) return undefined;
  const options = {
    alignVelocity: !!(bits & 1),
    stretch: bits & 1 ? r.f32() : DEFAULT_RENDER_OPTIONS.stretch,
    softFade: bits & 2 ? r.f32() : 0,
    trailTicks: bits & 4 ? r.u8() : 0,
    trailSides: bits & 8 ? r.u8() : 0,
  };
  if (bits & 16) {
    const fields = r.u8();
    if (fields > 31) throw new Error('pdrawc: invalid trail style flags');
    const style = { ...DEFAULT_TRAIL_STYLE };
    if (fields & 1) style.lingerTicks = r.varint();
    if (fields & 2) style.tailWidth = r.f32();
    if (fields & 4) style.headWidth = r.f32();
    if (fields & 8) style.tailColor = Array.from({ length: 4 }, () => r.f32());
    if (fields & 16) style.headColor = Array.from({ length: 4 }, () => r.f32());
    options.trailStyle = style;
  }
  if (bits & 32) options.sceneMaterial = Object.fromEntries(SCENE_MATERIAL_KEYS.map(key => [key, r.f32()]));
  if (bits & 64) options.model = r.str();
  if (bits & 128) {
    const flags = r.u8();
    if (!options.trailTicks || flags > 7 || ((flags & 4) && !(flags & 2))) throw new Error('pdrawc: invalid trail geometry flags');
    const geometry = { hideHead: !!(flags & 1), twistDegrees: r.f32(), maxLength: r.f32(), profile: null };
    if (flags & 2) {
      const closed = !!(flags & 4), length = r.u8();
      if (length < (closed ? 3 : 2) || length > TRAIL_GEOMETRY_LIMITS.maxPoints) throw new Error('pdrawc: invalid profile size');
      geometry.profile = { closed, points: Array.from({ length }, () => [r.f32(), r.f32()]) };
    }
    (options.trailStyle ??= {}).geometry = geometry;
  }
  return enabledRenderOptions(options);
}

// —— body 编码 ——

function encodeBody(state, texPngOf, functionsArg) {
  const w = new ByteWriter();
  w.u8(state.loop ? 1 : 0);

  // 贴图表：保留全部贴图名（缺 PNG 时写空），UV 索引稳定。
  const texNames = Object.keys(state.textures);
  w.count(texNames.length, 'textures');
  for (const name of texNames) {
    w.str(name);
    const png = texPngOf ? texPngOf(name) : null;
    if (png && png.length) { w.varint(png.length); w.bytes(png); }
    else w.varint(0);
  }
  const texIndex = new Map(texNames.map((n, i) => [n, i]));

  // 独立粒子（不含派生粒子）；id → 索引
  const particles = state.particles.filter(p => !p.fx);
  const particleIndex = new Map(particles.map((p, i) => [p.id, i]));
  w.count(particles.length, 'particles');
  for (const p of particles) {
    const c = p.color || [1, 1, 1, 1];
    w.u8(Math.round(c[0] * 255)); w.u8(Math.round(c[1] * 255));
    w.u8(Math.round(c[2] * 255)); w.u8(Math.round(c[3] * 255));
    const s = p.scale || [1, 1, 1];
    w.f32(s[0]); w.f32(s[1]); w.f32(s[2]);
    const hasUV = !!(p.uv && p.uv.texture && texIndex.has(p.uv.texture));
    const hasEnt = !!(p.ent && p.ent.p);
    const hasLife = (p.life != null && p.life >= 0);
    let flags = 0;
    if (p.glow) flags |= 1;
    if (hasUV) flags |= 2;
    if (hasEnt) flags |= 4;
    if (hasLife) flags |= 8;
    if (p.billboard === false) flags |= 16;   // v17：非广告牌
    if (p.spinSpace === 'world') flags |= 32; // v17：自转空间 world
    w.u8(flags);
    w.u8(p.lightLevel || 0);
    w.f32(p.pos[0]); w.f32(p.pos[1]); w.f32(p.pos[2]);
    const v = p.vel || [0, 0, 0];
    w.f32(v[0]); w.f32(v[1]); w.f32(v[2]);
    w.varint(p.st || 0);
    if (hasLife) w.varint(p.life);
    if (hasEnt) writeEnt(w, p.ent);
    if (hasUV) writeUV(w, p.uv, texIndex.get(p.uv.texture));
    writeRenderOptions(w, p.renderOptions);
  }

  // 组：只保留含非派生成员的组；成员用粒子索引。
  const groupNames = [];
  for (const [name, members] of Object.entries(state.groups)) {
    const idxs = [];
    for (const id of members) {
      if (particleIndex.has(id)) idxs.push(particleIndex.get(id));
    }
    if (idxs.length) groupNames.push([name, idxs]);
  }
  const groupIndex = new Map(groupNames.map(([n], i) => [n, i]));
  w.count(groupNames.length, 'groups');
  for (const [name, idxs] of groupNames) {
    // v5：组级自转/公转空间 flags：bit0=spinLocal, bit1=rotLocal。
    // v8 起默认 local：只有显式 world 时才写 0，默认（local）写 1。
    const spinLocal = (state.groupSpinSpace && state.groupSpinSpace[name] === 'world') ? 0 : 1;
    const rotLocal = (state.groupRotSpace && state.groupRotSpace[name] === 'world') ? 0 : 2;
    w.u8(spinLocal | rotLocal);
    w.count(idxs.length, 'ids');
    for (const idx of idxs) w.varint(idx);
  }

  // 组级 UV
  const groupUVEntries = [];
  for (const [name, uv] of Object.entries(state.groupUV || {})) {
    if (uv && uv.texture && groupIndex.has(name) && texIndex.has(uv.texture)) {
      groupUVEntries.push([groupIndex.get(name), uv, texIndex.get(uv.texture)]);
    }
  }
  w.count(groupUVEntries.length, 'groups');
  for (const [gidx, uv, tidx] of groupUVEntries) {
    w.varint(gidx);
    writeUV(w, uv, tidx);
  }

  // 函数对象（容器层概念保留：效果层编译产物经 effects 管线写入；
  // state.functions 已不存在，由调用方把编译好的函数数组传进来）
  const functions = (Array.isArray(functionsArg) ? functionsArg : (state.functions || [])).slice();
  const functionIndex = new Map(functions.map((f, i) => [f.id, i]));
  w.count(functions.length, 'functions');
  for (const fx of functions) {
    const center = fx.center || [0, 0, 0];
    w.f32(center[0]); w.f32(center[1]); w.f32(center[2]);
    w.str(fx.source || '');
    const seed = fx.seed ?? 0;
    if (!Number.isInteger(seed) || seed < 0 || seed > 2147483647) {
      throw new Error(tf('pdrawc.seedRange', fx.name || fx.id, String(seed)));
    }
    w.varint(seed);
    w.varint(fx.duration || 0);
    w.varint(fx.st || 0);
    const hasEnt = !!(fx.ent && fx.ent.p);
    const hasUV = !!(fx.uv && fx.uv.texture && texIndex.has(fx.uv.texture));
    const fastMath = !!fx.fastMath;
    const frameSync = !!fx.frameSync;
    const spinLocal = fx.spinSpace === 'local';
    const rotLocal = fx.rotSpace === 'local';
    // bit7 = 加法混合。选空闲位而非升版本号：旧播放端只会当普通混合渲染（少一点光），不会拒文件。
    const additive = fx.blend === 'additive';
    // bit3（旧 funcs 字符串）自 v12 起不再有数据，规范里读取端也直接跳过，这里不再写入
    w.u8((hasEnt ? 1 : 0) | (hasUV ? 2 : 0) | (fastMath ? 4 : 0) | (spinLocal ? 16 : 0) | (rotLocal ? 32 : 0) | (frameSync ? 64 : 0) | (additive ? 128 : 0));
    if (hasEnt) writeEnt(w, fx.ent);
    if (hasUV) writeUV(w, fx.uv, texIndex.get(fx.uv.texture));
    const vars = Object.entries(fx.vars || {});
    w.count(vars.length, 'ids');
    for (const [name, v] of vars) {
      w.str(name);
      w.f32(Number.isFinite(v.base) ? v.base : 0);
      writeKf(w, v.kf || [], (fx.name || fx.id) + ' · ' + name, 0);
    }
    writeRenderOptions(w, fx.renderOptions);
  }

  // 摄像机对象（朝向 = target + roll；flags 含 rotSpace）
  const cameras = state.cameras || [];
  const cameraIndex = new Map(cameras.map((c, i) => [c.id, i]));
  w.count(cameras.length, 'cameras');
  for (const c of cameras) {
    w.str(c.id || '');
    w.str(c.name || '');
    w.f32(c.pos[0]); w.f32(c.pos[1]); w.f32(c.pos[2]);
    const t = c.target || [0, 0, 0];
    w.f32(t[0]); w.f32(t[1]); w.f32(t[2]);
    w.f32(c.roll != null ? c.roll : 0);
    w.f32(c.fov != null ? c.fov : 50);
    // flags：bit0=rotLocal（默认 local，显式 world 时写 0）
    w.u8(c.rotSpace === 'world' ? 0 : 1);
  }

  // 文字对象（v15）：生成器源记录，供脚本 this.get(id) 只读访问；chars 引用粒子索引。
  const texts = state.texts || [];
  const TEXT_ALIGNS = ['left', 'center', 'right'];
  w.count(texts.length, 'texts');
  for (const tx of texts) {
    w.str(tx.id || '');
    w.str(tx.name || '');
    w.str(tx.text || '');
    w.str(tx.font || '');
    w.varint(Math.max(1, Math.min(256, Math.round(tx.fontSize || 16))));
    w.str(tx.weight === 'bold' ? 'bold' : 'normal');
    const col = tx.color || [1, 1, 1, 1];
    w.u8(Math.round(col[0] * 255)); w.u8(Math.round(col[1] * 255));
    w.u8(Math.round(col[2] * 255)); w.u8(Math.round(col[3] * 255));
    const hasStroke = !!(tx.strokeColor && (tx.strokeWidth || 0) > 0);
    const hasLife = (tx.life != null && tx.life >= 0);
    w.u8((tx.italic ? 1 : 0) | (hasStroke ? 2 : 0) | (hasLife ? 4 : 0)
      | (tx.spinSpace === 'world' ? 8 : 0) | (tx.rotSpace === 'world' ? 16 : 0) | (tx.billboard === false ? 32 : 0));
    if (hasStroke) {
      const sc = tx.strokeColor;
      w.u8(Math.round(sc[0] * 255)); w.u8(Math.round(sc[1] * 255));
      w.u8(Math.round(sc[2] * 255)); w.u8(Math.round(sc[3] * 255));
      w.varint(Math.max(1, Math.min(32, Math.round(tx.strokeWidth))));
    }
    w.u8(TEXT_ALIGNS.indexOf(tx.align) >= 0 ? TEXT_ALIGNS.indexOf(tx.align) : 0);
    w.f32(Number.isFinite(tx.lineHeight) ? tx.lineHeight : 1);
    w.f32(Number.isFinite(tx.letterSpacing) ? tx.letterSpacing : 0);
    w.varint(tx.st || 0);
    if (hasLife) w.varint(tx.life);
    const chars = tx.chars || [];
    w.count(chars.length, 'chars');
    for (const c of chars) {
      w.varint(c.index | 0);
      w.varint(c.code | 0);
      const pos = c.pos || [0, 0, 0];
      w.f32(pos[0]); w.f32(pos[1]); w.f32(pos[2]);
      const size = c.size || [0, 0];
      w.f32(size[0]); w.f32(size[1]);
      const idxs = [];
      for (const id of (c.particles || [])) {
        if (particleIndex.has(id)) idxs.push(particleIndex.get(id));
      }
      w.count(idxs.length, 'ids');
      for (const ix of idxs) w.varint(ix);
    }
  }
  const textIndex = new Map(texts.map((tx, i) => [tx.id, i]));

  // 音频对象（v16 起；v18 起带可关键帧的播放属性）：元数据 + 取整后的特征列（u16/u8 小端）+ 原始音频字节；
  // 列布局和播放器 ScriptAudio 算出来的一模一样。
  const audios = state.audios || [];
  const audioIndex = new Map(audios.map((a, i) => [a.id, i]));
  const u16le = (arr) => (arr && arr.length ? new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength) : new Uint8Array(0));
  w.count(audios.length, 'audios');
  for (const a of audios) {
    w.str(a.id || '');
    w.str(a.name || '');
    w.u8(a.fmt === 'wav' ? 1 : 0);
    w.varint(a.st || 0);
    w.varint(a.durMs || 0);
    w.f32(audioPropBase(a, 'vol'));
    w.f32(audioPropBase(a, 'speed'));
    w.f32(audioPropBase(a, 'pan'));
    w.varint(Math.round(audioPropBase(a, 'fadeIn')));
    w.varint(Math.round(audioPropBase(a, 'fadeOut')));
    const hopCount = a.hopCount || 0;
    if (hopCount > 2000000) throw new Error('pdrawc: audio hopCount too large');
    w.varint(hopCount);
    w.f32(a.bpm || 0);
    w.f32(a.beatOffsetMs || 0);
    w.f32(a.onsetMax || 1);
    const beats = a.beats || [];
    w.count(beats.length, 'beats');
    for (const b of beats) w.varint(Math.round(b));
    const data = a.data || null;
    if (data && data.length) { w.varint(data.length); w.bytes(data); }
    else w.varint(0);
    if (hopCount > 0) {
      w.bytes(u16le(a.rms));
      w.bytes(u16le(a.peak));
      w.bytes(u16le(a.centroid));
      w.bytes(a.onset || new Uint8Array(0));
      w.bytes(a.rolloff || new Uint8Array(0));
      w.bytes(a.bands || new Uint8Array(0));
    }
  }

  // 轨道（非函数对象轨道）
  const tracks = state.tracks.filter(tr => !tr.fx);
  const outTracks = [];
  for (const tr of tracks) {
    const pr = PR_ENUM[tr.pr];
    if (pr == null) continue;
    const refs = [];
    for (const id of tr.ids || []) {
      if (id.startsWith('g:')) {
        const gi = groupIndex.get(id.slice(2));
        if (gi != null) refs.push([1, gi]);
      } else if (id.startsWith('f:')) {
        const fi = functionIndex.get(id.slice(2));
        if (fi != null) refs.push([2, fi]);
      } else if (id.startsWith('c:')) {
        const ci = cameraIndex.get(id.slice(2));
        if (ci != null) refs.push([3, ci]);
      } else if (id.startsWith('t:')) {
        const ti = textIndex.get(id.slice(2));
        if (ti != null) refs.push([4, ti]);
      } else if (id.startsWith('a:')) {
        const ai = audioIndex.get(id.slice(2));
        if (ai != null) refs.push([5, ai]);
      } else {
        const pi = particleIndex.get(id);
        if (pi != null) refs.push([0, pi]);
      }
    }
    if (refs.length) outTracks.push({ tr, pr, refs });
  }
  w.count(outTracks.length, 'tracks');
  for (const { tr, pr, refs } of outTracks) {
    w.u8(pr);
    w.u8(tr.m === 'op' ? 1 : 0);
    w.count(refs.length, 'ids');
    for (const [kind, idx] of refs) writeRef(w, kind, idx);
    writeKf(w, tr.kf || [], tr.pr + ' · ' + tr.ids[0], 3);
  }

  if (w.len > BODY_LIMIT) throw new Error(tf('pdrawc.bodyLimit', BODY_LIMIT / 1048576));
  return w.toUint8Array();
}

// —— 编码 / 组装 / 签名 ——

/**
 * 编码未签名部分：magic + version + pubkey + raw-deflate(body)。
 */
export async function encodePdrawcUnsigned(state, texPngOf, functionsArg = null) {
  const pub = base64ToBytes(state.key.public);
  const body = encodeBody(state, texPngOf, functionsArg);
  const compressed = await deflateRaw(body);
  const w = new ByteWriter();
  w.bytes(PDRAWC_MAGIC);
  w.varint(PDRAWC_VERSION);
  w.bytes(pub);
  w.bytes(compressed);
  return w.toUint8Array();
}

/** 组装最终 .pdrawc（未签名部分 + 64 字节签名）。 */
export function assemblePdrawc(unsigned, signature) {
  const out = new Uint8Array(unsigned.length + signature.length);
  out.set(unsigned, 0);
  out.set(signature, unsigned.length);
  return out;
}

/**
 * 完整导出：编码 + raw-deflate 压缩 + Ed25519 签名。私钥缺失时抛错。
 */
export async function buildPdrawc(state, texPngOf, functionsArg = null) {
  if (!state.key || !state.key.private) throw new Error('missing signing key');
  const unsigned = await encodePdrawcUnsigned(state, texPngOf, functionsArg);
  const signature = await signData(state.key.private, unsigned);
  return assemblePdrawc(unsigned, signature);
}

// —— 解码（导出再读回测试 / 校验用）——

function obsoleteScript(version) {
  return new Error(`pdrawc v${version}: migrate the script or UV expression and re-export as v22`);
}

function readUV(r, version) {
  const uv = {
    textureIndex: r.varint(),
    mode: UV_MODE_BY[r.u8()] || 'static',
    texSize: [r.varint(), r.varint()],
    uvStart: [r.varint(), r.varint()],
    uvSize: [r.varint(), r.varint()],
    uvStep: [r.varint(), r.varint()],
    fps: r.f32(),
    maxFrame: r.varint(),
    loop: r.u8() !== 0,
  };
  const flags = r.u8();
  if (version < 22 && flags !== 0) throw obsoleteScript(version);
  uv.uvStartExpr = [(flags & 1) ? r.str() : null, (flags & 2) ? r.str() : null];
  uv.uvSizeExpr = [(flags & 4) ? r.str() : null, (flags & 8) ? r.str() : null];
  uv.uvStepExpr = [(flags & 16) ? r.str() : null, (flags & 32) ? r.str() : null];
  uv.fpsExpr = (flags & 64) ? r.str() : null;
  uv.maxFrameExpr = (flags & 128) ? r.str() : null;
  return uv;
}

function readEnt(r) {
  return { p: r.str(), d: r.varint() };
}

function readEasing(r) {
  const tag = r.u8();
  if (tag === 0) return r.varint();
  if (tag === 1) return [r.f32(), r.f32(), r.f32(), r.f32()];
  if (tag === 2) return EASING_NONE; // 无缓动（阶跃）
  throw new Error('pdrawc: unknown easing tag');
}

function readKf(r) {
  const n = r.varint();
  const kf = [];
  for (let i = 0; i < n; i++) {
    kf.push([r.varint(), r.f32(), readEasing(r)]);
  }
  return kf;
}

function readMagic(r) {
  const magic = r.bytes(4);
  if (magic[0] !== PDRAWC_MAGIC[0] || magic[1] !== PDRAWC_MAGIC[1] ||
      magic[2] !== PDRAWC_MAGIC[2] || magic[3] !== PDRAWC_MAGIC[3]) {
    throw new Error('pdrawc: bad magic');
  }
}

export async function decodePdrawc(bytes) {
  const r = new ByteReader(bytes);
  readMagic(r);
  const version = r.varint();
  // 版本过低：给出说得清的错，而非笼统的 unsupported。
  if (version < PDRAWC_MIN_VERSION) {
    throw new Error('pdrawc: 版本过旧（v' + version + '，至少需要 v' + PDRAWC_MIN_VERSION + '）');
  }
  // 比当前新的版本：照读已知段、忽略尾部未知字节（格式演进是往末尾追加段）。
  // 旧播放端至少能播它认识的部分，而不是整包失败。
  const newer = version > PDRAWC_VERSION;
  const pubKeyBytes = r.bytes(PDRAWC_PUB_LEN);
  const rest = bytes.subarray(r.pos);
  const bodyBytes = await inflateRaw(rest);
  const br = new ByteReader(bodyBytes);

  const loop = br.u8() !== 0;

  const texCount = br.varint();
  const textures = [];
  const texIndex = new Map();
  for (let i = 0; i < texCount; i++) {
    const name = br.str();
    const pngLen = br.varint();
    const png = br.bytes(pngLen);
    textures.push({ name, png });
    texIndex.set(i, name);
  }

  const particleCount = br.varint();
  const particles = [];
  for (let i = 0; i < particleCount; i++) {
    const color = [br.u8() / 255, br.u8() / 255, br.u8() / 255, br.u8() / 255];
    const scale = [br.f32(), br.f32(), br.f32()];
    const flags = br.u8();
    const lightLevel = br.u8();
    const pos = [br.f32(), br.f32(), br.f32()];
    const vel = [br.f32(), br.f32(), br.f32()];
    const st = br.varint();
    const life = (flags & 8) !== 0 ? br.varint() : -1;
    const ent = (flags & 4) !== 0 ? readEnt(br) : null;
    const uv = (flags & 2) !== 0 ? readUV(br, version) : null;
    particles.push({
      color, scale, glow: !!(flags & 1), lightLevel, pos, vel, st, life, ent, uv,
      billboard: !(flags & 16), spinSpace: (flags & 32) ? 'world' : 'local',
    });
    const renderOptions = version >= 19 ? readRenderOptions(br, version) : undefined;
    if (renderOptions) particles[i].renderOptions = renderOptions;
  }

  const groupCount = br.varint();
  const groups = [];
  const groupSpinLocal = [];
  const groupRotLocal = [];
  for (let i = 0; i < groupCount; i++) {
    const gflags = br.u8();
    const n = br.varint();
    const members = [];
    for (let j = 0; j < n; j++) members.push(br.varint());
    groups.push(members);
    groupSpinLocal.push((gflags & 1) !== 0);
    groupRotLocal.push((gflags & 2) !== 0);
  }

  const guvCount = br.varint();
  const groupUV = [];
  for (let i = 0; i < guvCount; i++) {
    const groupIdx = br.varint();
    const uv = readUV(br, version);
    groupUV.push({ groupIdx, uv });
  }

  const fxCount = br.varint();
  if (version < 22 && fxCount > 0) throw obsoleteScript(version);
  const functions = [];
  for (let i = 0; i < fxCount; i++) {
    const center = [br.f32(), br.f32(), br.f32()];
    const source = br.str();
    const seed = br.varint();
    const duration = br.varint();
    const st = br.varint();
    const flags = br.u8();
    const ent = (flags & 1) !== 0 ? readEnt(br) : null;
    const uv = (flags & 2) !== 0 ? readUV(br, version) : null;
    const fastMath = !!(flags & 4);
    const spinLocal = !!(flags & 16);
    const rotLocal = !!(flags & 32);
    const frameSync = !!(flags & 64);
    const blend = (flags & 128) ? 'additive' : 'normal';   // bit7：加法混合
    const funcs = ''; // v12 起 funcs 已并入 source
    const varCount = br.varint();
    const vars = [];
    for (let j = 0; j < varCount; j++) {
      const name = br.str();
      const base = br.f32();
      const kf = readKf(br);
      vars.push({ name, base, kf });
    }
    functions.push({ center, source, funcs, seed, duration, st, ent, uv, vars, fastMath, spinLocal, rotLocal, frameSync, blend });
    const renderOptions = version >= 19 ? readRenderOptions(br, version) : undefined;
    if (renderOptions) functions[i].renderOptions = renderOptions;
  }

  const camCount = br.varint();
  const cameras = [];
  for (let i = 0; i < camCount; i++) {
    const id = br.str();
    const name = br.str();
    const pos = [br.f32(), br.f32(), br.f32()];
    const target = [br.f32(), br.f32(), br.f32()];
    const roll = br.f32();
    const fov = br.f32();
    const cflags = br.u8();
    cameras.push({ id, name, pos, target, roll, fov, rotLocal: (cflags & 1) !== 0 });
  }

  // 文字对象（v15）：源记录 + 每字符粒子索引（由播放器解析成 id）
  const TEXT_ALIGN_BY = ['left', 'center', 'right'];
  const textCount = br.varint();
  const texts = [];
  for (let i = 0; i < textCount; i++) {
    const id = br.str();
    const name = br.str();
    const text = br.str();
    const font = br.str();
    const fontSize = br.varint();
    const weight = br.str();
    const color = [br.u8() / 255, br.u8() / 255, br.u8() / 255, br.u8() / 255];
    const flags = br.u8();
    const italic = !!(flags & 1);
    let strokeColor = null, strokeWidth = 0;
    if (flags & 2) {
      strokeColor = [br.u8() / 255, br.u8() / 255, br.u8() / 255, br.u8() / 255];
      strokeWidth = br.varint();
    }
    const align = TEXT_ALIGN_BY[br.u8()] || 'left';
    const lineHeight = br.f32();
    const letterSpacing = br.f32();
    const st = br.varint();
    const life = (flags & 4) !== 0 ? br.varint() : -1;
    const charCount = br.varint();
    const chars = [];
    for (let j = 0; j < charCount; j++) {
      const index = br.varint();
      const code = br.varint();
      const pos = [br.f32(), br.f32(), br.f32()];
      const size = [br.f32(), br.f32()];
      const pn = br.varint();
      const particleIndices = [];
      for (let k = 0; k < pn; k++) particleIndices.push(br.varint());
      chars.push({ index, code, pos, size, particleIndices });
    }
    texts.push({
      id, name, text, font, fontSize, weight, italic, color, strokeColor, strokeWidth,
      align, lineHeight, letterSpacing, st, life, chars,
      spinSpace: (flags & 8) ? 'world' : 'local',
      rotSpace: (flags & 16) ? 'world' : 'local',
      billboard: !(flags & 32),
    });
  }

  // 音频对象（v16；播放属性 v18 起）
  const audioCount = br.varint();
  const audios = [];
  for (let i = 0; i < audioCount; i++) {
    const id = br.str();
    const name = br.str();
    const fmt = br.u8() === 1 ? 'wav' : 'ogg';
    const st = br.varint();
    const durMs = br.varint();
    const vol = br.f32();
    const speed = br.f32();
    const pan = br.f32();
    const fadeIn = br.varint();
    const fadeOut = br.varint();
    const hopCount = br.varint();
    if (hopCount > 2000000) throw new Error('pdrawc: audio hopCount too large');
    const bpm = br.f32();
    const beatOffsetMs = br.f32();
    const onsetMax = br.f32();
    const beatCount = br.varint();
    const beats = [];
    for (let b = 0; b < beatCount; b++) beats.push(br.varint());
    const dataLen = br.varint();
    const data = br.bytes(dataLen);
    let rms = new Uint16Array(0), peak = new Uint16Array(0), centroid = new Uint16Array(0);
    let onset = new Uint8Array(0), rolloff = new Uint8Array(0), bands = new Uint8Array(0);
    if (hopCount > 0) {
      const u16of = (raw) => new Uint16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
      rms = u16of(br.bytes(hopCount * 2));
      peak = u16of(br.bytes(hopCount * 2));
      centroid = u16of(br.bytes(hopCount * 2));
      onset = br.bytes(hopCount);
      rolloff = br.bytes(hopCount);
      bands = br.bytes(hopCount * 16);
    }
    audios.push({ id, name, fmt, data, st, durMs, vol, speed, pan, fadeIn, fadeOut, hopCount, bpm, beatOffsetMs, onsetMax, beats, rms, peak, centroid, onset, rolloff, bands });
  }

  const trackCount = br.varint();
  const tracks = [];
  for (let i = 0; i < trackCount; i++) {
    const pr = PR_BY_ENUM[br.u8()];
    if (!pr) throw new Error('pdrawc: unknown pr enum');
    const mode = br.u8() === 1 ? 'op' : 'set';
    const idCount = br.varint();
    const ids = [];
    for (let j = 0; j < idCount; j++) {
      const kind = br.u8();
      if (kind > 5) throw new Error('pdrawc: unknown ref kind');
      ids.push({ kind, index: br.varint() });
    }
    const kf = readKf(br);
    tracks.push({ pr, mode, ids, kf });
  }

  // 更高版本带未知尾部追加段是正常的；同版本或更低版本还有剩余字节才是解析错位。
  if (br.remaining !== 0 && !newer) throw new Error('pdrawc: trailing bytes in body');

  return { version, newer, loop, textures, particles, groups, groupSpinLocal, groupRotLocal, groupUV, functions, cameras, texts, audios, tracks, pubKeyBytes };
}

/** 从完整 .pdrawc 提取公钥 base64（用于验签）。 */
export function readPubKeyBase64(bytes) {
  const r = new ByteReader(bytes);
  readMagic(r);
  r.varint();
  return bytesToBase64(r.bytes(PDRAWC_PUB_LEN));
}

/** 验证完整 .pdrawc 的 Ed25519 签名（覆盖除末尾 64 字节外的全部内容）。 */
export async function verifyPdrawc(bytes) {
  if (bytes.length < PDRAWC_MAGIC.length + 1 + PDRAWC_PUB_LEN + PDRAWC_SIG_LEN) return false;
  const unsigned = bytes.subarray(0, bytes.length - PDRAWC_SIG_LEN);
  const signature = bytes.subarray(bytes.length - PDRAWC_SIG_LEN);
  const pub = readPubKeyBase64(bytes);
  return verifyData(pub, unsigned, signature);
}
