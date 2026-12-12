// 预览区间只属于当前编辑会话，不写入工程或动画的循环设置。
let project, range;

export function previewRange(file, duration) {
  if (file !== project || range?.end > duration) range = null;
  project = file;
  return range;
}

export function setPreviewRange(file, start, end, duration) {
  project = file;
  range = start >= 0 && end > start && end <= duration ? { start, end } : null;
  return range;
}

export function playbackTime(time, elapsed, duration, loop, region) {
  const start = region?.start ?? 0;
  const end = region?.end ?? duration;
  const next = (region && (time < start || time >= end) ? start : time) + elapsed;
  if (!end || next < end) return { time: next, playing: true };
  if (!region && !loop) return { time: end, playing: false };
  return { time: start + (next - start) % (end - start), playing: true };
}

// 普通轨道使用全局毫秒，效果与层轨道相对效果的起点。
export function adjacentKeyTime(state, direction, duration) {
  let target = direction < 0 ? 0 : duration;
  const visit = (tracks, offset) => {
    for (const track of tracks) {
      for (const [local] of track.kf || []) {
        const time = local + offset;
        if ((time - state.time) * direction > 0 && (target - time) * direction > 0) target = time;
      }
    }
  };
  visit(state.tracks, 0);
  for (const fx of state.effects) {
    visit(Object.values(fx.tracks || {}), fx.start);
    for (const layer of fx.layers) visit(Object.values(layer.tracks || {}), fx.start);
  }
  return target;
}

export function filterActions(actions, text) {
  const words = text.toLowerCase().trim().split(/\s+/);
  return actions.filter(({ name, group, detail = '' }) => {
    const label = [name, group, detail].join(' ').toLowerCase();
    return words.every(word => label.includes(word));
  });
}
