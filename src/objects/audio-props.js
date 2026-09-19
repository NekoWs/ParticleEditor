// 音频对象的播放属性：定义、缺省、钳制与淡入淡出包络（纯数据 + 纯计算，不碰轨道/状态）。
// 属性存在资产对象上作为「基础值」，也可以打关键帧：轨道属主 id = 'a:<资产id>'，pr = 属性名（标量、set 模式）。
// 轨道求值在 objects/animation-eval.js（audioPropAt / audioContentMsAt），播放端（Kotlin）按同一套公式实现。

/**
 * @typedef {{key:string, min:number, max:number, def:number, step:string}} AudioPropDef
 * step 只给面板输入框用（字符串，符合 input.step）。
 */
/** @type {AudioPropDef[]} */
export const AUDIO_PROPS = [
  { key: 'vol', min: 0, max: 2, def: 1, step: '0.05' },
  { key: 'speed', min: 0.25, max: 4, def: 1, step: '0.05' },
  { key: 'pan', min: -1, max: 1, def: 0, step: '0.05' },
  { key: 'fadeIn', min: 0, max: 600000, def: 0, step: '10' },
  { key: 'fadeOut', min: 0, max: 600000, def: 0, step: '10' },
];

export const AUDIO_PROP_KEYS = AUDIO_PROPS.map(p => p.key);

const BY_KEY = new Map(AUDIO_PROPS.map(p => [p.key, p]));

/** 是不是音频对象的属性名（标量、无分量） */
export function isAudioProp(key) { return BY_KEY.has(key); }

/** @returns {AudioPropDef|null} */
export function audioPropDef(key) { return BY_KEY.get(key) || null; }

/** 钳制到合法范围：缺字段/非数值回缺省，越界夹边界。 */
export function clampAudioProp(key, v) {
  const d = BY_KEY.get(key);
  if (!d) return 0;
  if (v == null || v === '') return d.def;   // 缺失当作没设过，用缺省（Number(null) 是 0，不能直接转）
  const n = Number(v);
  if (!Number.isFinite(n)) return d.def;
  return Math.min(d.max, Math.max(d.min, n));
}

/** 资产上某属性的基础值（字段缺失/非法就回缺省）。 */
export function audioPropBase(a, key) {
  const d = BY_KEY.get(key);
  if (!d) return 0;
  return clampAudioProp(key, a ? a[key] : undefined);
}

/** 归一化：给旧工程/新建资产补上全部属性字段（缺什么补什么，不改已有合法值）。 */
export function normalizeAudioProps(a) {
  if (!a) return a;
  for (const d of AUDIO_PROPS) {
    const v = clampAudioProp(d.key, a[d.key]);
    if (a[d.key] !== v) a[d.key] = v;
  }
  return a;
}

/** 轨道属主 id：'a:aud1' */
export function audioOwnerId(id) { return 'a:' + id; }
/** 从轨道属主 id 取回资产 id（非 'a:' 前缀原样返回） */
export function audioIdOf(owner) {
  const s = String(owner == null ? '' : owner);
  return s.startsWith('a:') ? s.slice(2) : s;
}

/** 内容本地毫秒（未钳制）：倍速把时间轴时间映射到音频内容位置。 */
export function audioLocalRawMs(timelineMs, stMs, speed) {
  const sp = audioSpeedOf(speed);
  return ((Number(timelineMs) || 0) - (Number(stMs) || 0)) * sp;
}

/** 倍速取值兜底：非正数/非数值一律按 1。 */
export function audioSpeedOf(speed) {
  const s = Number(speed);
  return Number.isFinite(s) && s > 0 ? s : 1;
}

/** 内容本地毫秒（钳到 [0, durMs]）：脚本 a.progress / 特征查表 / 淡入淡出都用它。 */
export function audioContentMs(timelineMs, stMs, durMs, speed) {
  const local = audioLocalRawMs(timelineMs, stMs, speed);
  return Math.min(Math.max(local, 0), Number(durMs) || 0);
}

/** 播放头是否落在音频内容内（未钳制的内容位置在 [0, durMs)）。 */
export function audioInContent(timelineMs, stMs, durMs, speed) {
  const local = audioLocalRawMs(timelineMs, stMs, speed);
  const dur = Number(durMs) || 0;
  return local >= 0 && local < dur;
}

/** 淡入淡出包络（0..1）：按内容本地毫秒算，两端各自线性。 */
export function audioFadeEnv(localMs, durMs, fadeInMs, fadeOutMs) {
  let e = 1;
  const fi = Number(fadeInMs);
  const fo = Number(fadeOutMs);
  const dur = Number(durMs) || 0;
  const local = Number(localMs) || 0;
  if (fi > 0) e = Math.min(e, Math.min(1, Math.max(0, local) / fi));
  if (fo > 0 && dur > 0) e = Math.min(e, Math.min(1, Math.max(0, dur - local) / fo));
  return Math.max(0, Math.min(1, e));
}
