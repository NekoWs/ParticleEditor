import { PerspectiveCamera, Vector3 } from 'three';
import { normalizeEffect } from '../effects/effect-model.js';
import { previewEffectCached } from '../effects/effect-preview.js';
import { buildFromTemplate } from '../effects/effect-templates.js';

export const WELCOME_FEATURED_TEMPLATE = 'spectral-orbit';

export function animateWelcomePreview(canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};

  const effect = normalizeEffect({ ...buildFromTemplate(WELCOME_FEATURED_TEMPLATE), id: 'welcome-spectral-orbit' });
  const camera = new PerspectiveCamera(29, 1, 0.1, 100);
  camera.position.set(7.8, 7.4, 13);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const point = new Vector3();
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let frame = 0;
  let visible = true;
  let last = 0;
  let time = 1000;

  function draw() {
    const width = canvas.width, height = canvas.height;
    const focal = height / (2 * Math.tan(camera.fov * Math.PI / 360));
    const { count, positions, sizes, colors } = previewEffectCached(effect, time);
    ctx.clearRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < count; i++) {
      const at = i * 3;
      point.fromArray(positions, at).applyMatrix4(camera.matrixWorldInverse);
      if (point.z >= -camera.near) continue;
      const scale = focal / -point.z;
      const size = Math.max(0.65, sizes[at] * scale);
      const ci = i * 4;
      ctx.globalAlpha = colors[ci + 3];
      ctx.fillStyle = `rgb(${colors[ci] * 255}, ${colors[ci + 1] * 255}, ${colors[ci + 2] * 255})`;
      ctx.fillRect(width * 0.5 + point.x * scale - size * 0.5, height * 0.40 - point.y * scale - size * 0.5, size, size);
    }
  }

  function animate(now) {
    if (!last || now - last >= 1000 / 30) {
      if (last) time = (time + Math.min(now - last, 80)) % effect.duration;
      last = now;
      draw();
    }
    frame = requestAnimationFrame(animate);
  }

  function updateMotion() {
    cancelAnimationFrame(frame);
    last = 0;
    if (visible && !document.hidden && !reducedMotion.matches) frame = requestAnimationFrame(animate);
  }

  const resize = new ResizeObserver(([entry]) => {
    const { width, height } = entry.contentRect;
    const pixelRatio = Math.min(devicePixelRatio, 1.5);
    canvas.width = Math.max(1, Math.round(width * pixelRatio));
    canvas.height = Math.max(1, Math.round(height * pixelRatio));
    if (width > 0 && height > 0) draw();
  });
  resize.observe(canvas);
  const intersection = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    updateMotion();
  });
  intersection.observe(canvas);
  reducedMotion.addEventListener('change', updateMotion);
  document.addEventListener('visibilitychange', updateMotion);
  updateMotion();

  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    intersection.disconnect();
    reducedMotion.removeEventListener('change', updateMotion);
    document.removeEventListener('visibilitychange', updateMotion);
  };
}
