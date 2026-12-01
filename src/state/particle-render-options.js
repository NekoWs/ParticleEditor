// 与播放端 ParticleRenderOptions 的可序列化字段对应。
export const DEFAULT_RENDER_OPTIONS = Object.freeze({
  alignVelocity: false,
  stretch: 0.6,
  softFade: 0,
  trailTicks: 0,
  trailSides: 0,
});

export const RENDER_OPTION_LIMITS = Object.freeze({
  stretch: { min: 0, max: 10, step: 0.05 },
  softFade: { min: 0, max: 4, step: 0.05 },
  trailTicks: { min: 0, max: 32, step: 1 },
});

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
    if (key === 'headColor' || key === 'tailColor') {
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
  if (options.trailTicks > 0 && trailStyle && Object.keys(trailStyle).some(k => trailStyle[k] !== DEFAULT_TRAIL_STYLE[k])) {
    options.trailStyle = { ...DEFAULT_TRAIL_STYLE, ...structuredClone(trailStyle) };
  }
  return options.alignVelocity || options.softFade > 0 || options.trailTicks > 0 ? options : undefined;
}
