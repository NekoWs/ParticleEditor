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

export function validRenderOptions(raw) {
  if (raw == null) return true;
  if (typeof raw !== 'object' || Array.isArray(raw)) return false;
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
  const options = { ...DEFAULT_RENDER_OPTIONS, ...raw };
  return options.alignVelocity || options.softFade > 0 || options.trailTicks > 0 ? options : undefined;
}
