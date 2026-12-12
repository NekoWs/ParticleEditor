// 与播放端 ParticleRenderOptions 的可序列化字段对应。
export const DEFAULT_RENDER_OPTIONS = Object.freeze({
  alignVelocity: false,
  stretch: 0.6,
  softFade: 0,
  trailTicks: 0,
  trailSides: 0,
  model: '',
});

export const RENDER_OPTION_LIMITS = Object.freeze({
  stretch: { min: 0, max: 10, step: 0.05 },
  softFade: { min: 0, max: 4, step: 0.05 },
  trailTicks: { min: 0, max: 32, step: 1 },
});

export const SCENE_MATERIAL_LIMITS = Object.freeze({
  depthFade: { min: 0, max: 16, step: 'any' },
  distortion: { min: 0, max: 32, step: 'any' },
  dispersion: { min: 0, max: 1, step: 'any' },
  refractionTint: { min: 0, max: 1, step: 'any' },
  emission: { min: 0, max: 8, step: 'any' },
});

export const SCENE_MATERIAL_KEYS = Object.freeze(Object.keys(SCENE_MATERIAL_LIMITS));
export const DEFAULT_SCENE_MATERIAL = Object.freeze(Object.fromEntries(SCENE_MATERIAL_KEYS.map(key => [key, 0])));

export const MODEL_ID_PATTERN = String.raw`[a-z0-9_.\-]+:[a-z0-9\/._\-]+`;
const MODEL_ID = new RegExp('^(?:' + MODEL_ID_PATTERN + ')$');

export const TRAIL_GEOMETRY_LIMITS = Object.freeze({ maxPoints: 16, maxCoordinate: 4, maxTwist: 3600 });
export const DEFAULT_TRAIL_GEOMETRY = Object.freeze({
  twistDegrees: 0, maxLength: 0, hideHead: false, profile: null,
});

export function validTrailGeometry(raw) {
  if (raw == null) return true;
  if (typeof raw !== 'object' || Array.isArray(raw) ||
      Object.keys(raw).some(k => !Object.hasOwn(DEFAULT_TRAIL_GEOMETRY, k))) return false;
  const { twistDegrees = 0, maxLength = 0, hideHead = false, profile } = raw;
  const { maxPoints, maxCoordinate, maxTwist } = TRAIL_GEOMETRY_LIMITS;
  if (!Number.isFinite(twistDegrees) || Math.abs(twistDegrees) > maxTwist ||
      !Number.isFinite(maxLength) || maxLength < 0 || !Number.isFinite(Math.fround(maxLength)) ||
      (maxLength > 0 && Math.fround(maxLength) === 0) || typeof hideHead !== 'boolean') return false;
  if (profile == null) return true;
  const { closed, points } = profile;
  if (typeof closed !== 'boolean' || !Array.isArray(points) || points.length < (closed ? 3 : 2) ||
      points.length > maxPoints || Object.keys(profile).some(k => k !== 'closed' && k !== 'points')) return false;
  // 两个双精度坐标写成 f32 后可能重合，导出前就拦掉零长度边。
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!Array.isArray(p) || p.length !== 2 ||
        ![0, 1].every(j => Number.isFinite(p[j]) && Math.abs(p[j]) <= maxCoordinate)) return false;
    if (i === 0 && !closed) continue;
    const prev = points[(i + points.length - 1) % points.length];
    if (!Array.isArray(prev) || (Math.fround(prev[0]) === Math.fround(p[0]) &&
        Math.fround(prev[1]) === Math.fround(p[1]))) return false;
  }
  return true;
}

export const DEFAULT_TRAIL_STYLE = Object.freeze({
  lingerTicks: 0, tailWidth: 0, headWidth: 1, tailColor: null, headColor: null,
});

export function trailLifetimeMs(options) {
  return options?.trailTicks > 0 ? (options.trailStyle?.lingerTicks || 0) * 50 : 0;
}

export const TRAIL_STYLE_LIMITS = Object.freeze({
  lingerTicks: { min: 0, max: 200, step: 1 },
  tailWidth: { min: 0, max: 8, step: 0.05 },
  headWidth: { min: 0, max: 8, step: 0.05 },
});

export function validTrailStyle(style) {
  if (style == null) return true;
  if (typeof style !== 'object' || Array.isArray(style)) return false;
  for (const [key, value] of Object.entries(style)) {
    if (key === 'geometry') {
      if (!validTrailGeometry(value)) return false;
    } else if (key === 'headColor' || key === 'tailColor') {
      if (value == null) continue;
      if (!Array.isArray(value) || value.length !== 4 ||
          !Array.from(value).every(c => Number.isFinite(c) && c >= 0 && c <= 1)) return false;
    } else {
      if (!Object.hasOwn(TRAIL_STYLE_LIMITS, key)) return false;
      const limit = TRAIL_STYLE_LIMITS[key];
      if (!Number.isFinite(value) || value < limit.min || value > limit.max ||
          (key === 'lingerTicks' && !Number.isInteger(value))) return false;
    }
  }
  return true;
}

export function validRenderOptions(raw) {
  if (raw == null) return true;
  if (typeof raw !== 'object' || Array.isArray(raw)) return false;
  if (!validTrailStyle(raw.trailStyle)) return false;
  if (raw.model != null && (typeof raw.model !== 'string' ||
      (raw.model !== '' && (raw.model.length > 256 || !MODEL_ID.test(raw.model))))) return false;
  if (raw.sceneMaterial != null) {
    if (typeof raw.sceneMaterial !== 'object' || Array.isArray(raw.sceneMaterial)) return false;
    for (const [key, value] of Object.entries(raw.sceneMaterial)) {
      if (!Object.hasOwn(SCENE_MATERIAL_LIMITS, key)) return false;
      const { min, max } = SCENE_MATERIAL_LIMITS[key];
      if (!Number.isFinite(value) || value < min || value > max) return false;
    }
  }
  if (raw.alignVelocity !== undefined && typeof raw.alignVelocity !== 'boolean') return false;
  for (const [key, def] of Object.entries(RENDER_OPTION_LIMITS)) {
    const value = raw[key];
    if (value === undefined) continue;
    if (!Number.isFinite(value) || value < def.min || value > def.max) return false;
    if (key === 'trailTicks' && !Number.isInteger(value)) return false;
  }
  const sides = raw.trailSides;
  return sides === undefined || sides === 0 || (Number.isInteger(sides) && sides >= 3 && sides <= 12);
}

export function enabledRenderOptions(raw) {
  if (!validRenderOptions(raw)) throw new TypeError('pdrawc: invalid particle render options');
  if (raw == null) return undefined;
  const { trailStyle, ...rest } = raw;
  const options = { ...DEFAULT_RENDER_OPTIONS, ...rest };
  if (SCENE_MATERIAL_KEYS.some(key => options.sceneMaterial?.[key] > 0)) {
    options.sceneMaterial = { ...DEFAULT_SCENE_MATERIAL, ...options.sceneMaterial };
  } else {
    delete options.sceneMaterial;
  }
  if (!options.model) delete options.model;
  if (options.trailTicks > 0 && trailStyle) {
    const { geometry, ...style } = trailStyle;
    if (geometry && Object.keys(geometry).some(k => geometry[k] !== DEFAULT_TRAIL_GEOMETRY[k])) {
      style.geometry = { ...DEFAULT_TRAIL_GEOMETRY, ...geometry };
    }
    if (Object.keys(style).some(k => style[k] !== DEFAULT_TRAIL_STYLE[k])) {
      options.trailStyle = { ...DEFAULT_TRAIL_STYLE, ...structuredClone(style) };
    }
  }
  return options.alignVelocity || options.softFade > 0 || options.trailTicks > 0 || options.sceneMaterial || options.model
    ? options : undefined;
}
