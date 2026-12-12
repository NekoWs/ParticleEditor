// 欢迎面板：未打开项目时提供项目入口、实时粒子预览和可搜索的模板库。

import * as THREE from 'three';
import { LANG, setLanguage, t } from '../i18n/i18n.js';
import { LANGS } from '../i18n/langs.js';
import { paletteNum, onPaletteChange } from './palette.js';
import { pointsMaterial, makeParticleQuadGeometry, camera, controls } from '../viewport/scene.js';
import { buildFromTemplate, findTemplate, EFFECT_TEMPLATES } from '../effects/effect-templates.js';
import { normalizeEffect } from '../effects/effect-model.js';
import { frameParticles } from '../viewport/frame-view.js';
import { previewEffect } from '../effects/effect-preview.js';
import { confirmDiscardChanges, createBlankProject, createProjectFromPreset, openFile, loadFile, promptProjectName } from '../project/io.js';
import { animateWelcomePreview, WELCOME_FEATURED_TEMPLATE } from './welcome-animation.js';
import { fadeOutAndRemove } from './motion.js';

const PREVIEW_WIDTH = 256;
const PREVIEW_HEIGHT = 144;

const FEATURED_TEMPLATE = findTemplate(WELCOME_FEATURED_TEMPLATE);
const CATALOG_TEMPLATES = [FEATURED_TEMPLATE, ...EFFECT_TEMPLATES.filter(tpl => tpl !== FEATURED_TEMPLATE)];

const previewCache = new Map();
let welcomeEl = null;
let stopRendering = null;

let offRenderer = null, offScene = null, offCamera = null, offMaterial = null;
function ensureOffscreen() {
  if (offRenderer) return;
  offRenderer = new THREE.WebGLRenderer({
    canvas: document.createElement('canvas'),
    preserveDrawingBuffer: true,
    antialias: true,
  });
  offRenderer.setClearColor(paletteNum('stageClear'), 1);
  offScene = new THREE.Scene();
  offCamera = new THREE.PerspectiveCamera(50, PREVIEW_WIDTH / PREVIEW_HEIGHT, 0.1, 1000);
  offCamera.position.set(0.61, 0.50, 0.62);
  offCamera.lookAt(0, 0, 0);
  offMaterial = pointsMaterial.clone();
}

function disposePreviewRenderer() {
  if (offScene) {
    offScene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
  }
  if (offMaterial) offMaterial.dispose();
  if (offRenderer) offRenderer.dispose();
  offRenderer = null; offScene = null; offCamera = null; offMaterial = null;
}

onPaletteChange(() => {
  previewCache.clear();
  disposePreviewRenderer();
});

function setPreviewUV(geo, n, texture) {
  const uv = new Float32Array(n * 4), uvScale = new Float32Array(n * 4), uvTex = new Float32Array(n * 2);
  if (texture) for (let i = 0; i < n; i++) {
    uv.set([0, 0, 1, 1], i * 4);
    uvScale.set([0, 0, texture.width, texture.height], i * 4);
    uvTex.set([texture.width, texture.height], i * 2);
  }
  geo.setAttribute('aUV', new THREE.InstancedBufferAttribute(uv, 4));
  geo.setAttribute('aUVScale', new THREE.InstancedBufferAttribute(uvScale, 4));
  geo.setAttribute('aUVAnim', new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4));
  geo.setAttribute('aUVTex', new THREE.InstancedBufferAttribute(uvTex, 2));
  geo.setAttribute('aUVMode', new THREE.InstancedBufferAttribute(new Float32Array(n).fill(texture ? 1 : 0), 1));
}

// 仅缩略图为小粒子保留可见尺寸，视口和导出保持原值。
function renderParticlesToImage({ positions, colors, sizes, quats, count: n, blend }, texture) {
  ensureOffscreen();
  const geo = makeParticleQuadGeometry();
  geo.setAttribute('aPosition', new THREE.InstancedBufferAttribute(positions, 3));
  geo.setAttribute('aColor', new THREE.InstancedBufferAttribute(colors, 4));
  const target = new THREE.Vector3();
  frameParticles(offCamera, target, include => {
    for (let i = 0; i < n; i++) include(positions, i);
  }, 1.4);
  if (!texture) {
    const min = offCamera.position.distanceTo(target) * 2 * Math.tan(offCamera.fov * Math.PI / 360) * 2.1 / PREVIEW_HEIGHT;
    for (let i = 0; i < sizes.length; i += 3) {
      const size = Math.max(sizes[i], sizes[i + 1]);
      if (size > 0 && size < min) {
        sizes[i] *= min / size;
        sizes[i + 1] *= min / size;
      }
    }
  }
  geo.setAttribute('aSize', new THREE.InstancedBufferAttribute(sizes, 3));
  geo.setAttribute('aQuat', new THREE.InstancedBufferAttribute(quats, 4));
  setPreviewUV(geo, n, texture);
  const previousMap = offMaterial.uniforms.uMap.value;
  const map = texture && new THREE.DataTexture(texture.data, texture.width, texture.height, THREE.RGBAFormat);
  if (map) {
    map.needsUpdate = true;
    offMaterial.uniforms.uMap.value = map;
  }

  const mesh = new THREE.InstancedMesh(geo, offMaterial, n);
  mesh.frustumCulled = false;
  offScene.add(mesh);
  offMaterial.blending = blend === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending;
  offMaterial.depthWrite = false;

  offRenderer.setSize(PREVIEW_WIDTH, PREVIEW_HEIGHT);
  offRenderer.render(offScene, offCamera);
  const url = offRenderer.domElement.toDataURL('image/png');

  offScene.remove(mesh);
  if (map) { offMaterial.uniforms.uMap.value = previousMap; map.dispose(); }
  mesh.dispose();
  geo.dispose();
  return url;
}

function renderPresetPreview(presetId) {
  try {
    const textures = {};
    const fx = normalizeEffect(buildFromTemplate(presetId, {}, textures));
    const tex = fx.layers.length === 1 ? textures[fx.layers[0].uv?.texture] : null;
    const timeMs = presetId === 'converge-cast' || presetId === WELCOME_FEATURED_TEMPLATE ? 1200 : 0;
    const particles = previewEffect(fx, { timeMs });
    return particles.count ? renderParticlesToImage(particles, tex) : null;
  } catch {
    return null;
  }
}

// 预设英文名 → 全小写下划线项目名（如 my_animation）。
function autoProjectName(id) {
  const en = LANGS.en[findTemplate(id)?.nameKey] || id;
  const slug = en.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  return slug || id;
}

function resetMainCamera() {
  camera.position.set(10, 10, 10);
  camera.up.set(0, 1, 0);
  camera.lookAt(0, 0, 0);
  controls.target.set(0, 0, 0);
  controls.update();
}

export function welcomeOpen() { return !!welcomeEl && welcomeEl.isConnected; }

function hideWelcome() {
  if (welcomeEl) {
    stopRendering?.();
    stopRendering = null;
    disposePreviewRenderer();
    const overlay = welcomeEl;
    welcomeEl = null;
    void fadeOutAndRemove(overlay);
  }
}

function finishCreate() {
  resetMainCamera();
  hideWelcome();
}

async function onPresetClick(id) {
  const r = await confirmDiscardChanges(t('common.new'));
  if (r === 'cancel') return;
  if (id === 'blank') {
    const name = await promptProjectName(t('newProject.title'), 'my_animation');
    if (!name) return;
    await createBlankProject(name);
  } else {
    const name = await promptProjectName(t('welcome.createTitle'), autoProjectName(id));
    if (!name) return;
    await createProjectFromPreset(id, name);
  }
  finishCreate();
}

function observePreviews(cards, root) {
  const pending = [];
  let frame = 0;
  function renderNext() {
    frame = 0;
    const card = pending.shift();
    const id = card.dataset.guidePreset;
    if (!previewCache.has(id)) previewCache.set(id, renderPresetPreview(id));
    const url = previewCache.get(id);
    if (url) card.firstElementChild.style.backgroundImage = `url(${url})`;
    if (pending.length) frame = requestAnimationFrame(renderNext);
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      pending.push(entry.target);
    }
    if (pending.length && !frame) frame = requestAnimationFrame(renderNext);
  }, { root, rootMargin: '180px' });
  for (const card of cards) observer.observe(card);
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
  };
}

/** 引导在高亮模板前滚动到模板库。 */
export function welcomeSelectTab(id) {
  if (!welcomeOpen()) return;
  if (id === 'templates') {
    const search = welcomeEl.querySelector('.welcome-search');
    search.value = '';
    search.dispatchEvent(new Event('input'));
    welcomeEl.querySelector('.welcome-catalog').scrollIntoView({ block: 'nearest' });
  } else if (id === 'projects') {
    welcomeEl.scrollTop = 0;
  }
}

function makeElement(tag, className, key) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (key) {
    el.dataset.i18n = key;
    el.textContent = t(key);
  }
  return el;
}

function makeButton(className, key, click) {
  const btn = makeElement('button', className, key);
  btn.type = 'button';
  btn.addEventListener('click', click);
  return btn;
}

async function openProject() {
  if (await openFile()) finishCreate();
}

function makeHeader() {
  const header = makeElement('header', 'welcome-header');
  header.setAttribute('data-tauri-drag-region', '');
  const brand = makeElement('div', 'welcome-brand');
  brand.setAttribute('data-tauri-drag-region', 'deep');
  const icon = makeElement('img');
  icon.alt = '';
  icon.src = import.meta.env.BASE_URL + 'icon.png';
  brand.append(icon, 'ParticleDrawing');

  const languages = makeElement('select', 'welcome-language');
  languages.append(new Option('简体中文', 'zh'), new Option('English', 'en'));
  languages.value = LANG;
  languages.setAttribute('aria-label', t('welcome.language'));
  languages.addEventListener('change', () => {
    setLanguage(languages.value);
    languages.setAttribute('aria-label', t('welcome.language'));
    welcomeEl.querySelector('.welcome-search').setAttribute('aria-label', t('welcome.search'));
  });
  header.append(brand, languages);
  return header;
}

function makeHero() {
  const hero = makeElement('section', 'welcome-hero');
  const text = makeElement('div', 'welcome-intro');
  const title = makeElement('h1', 'welcome-title', 'welcome.title');
  const subtitle = makeElement('p', 'welcome-subtitle', 'welcome.subtitle');
  const actions = makeElement('div', 'welcome-actions');
  actions.append(
    makeButton('ui-modal-btn primary welcome-new-project', 'welcome.projects.new', () => onPresetClick('blank')),
    makeButton('ui-modal-btn welcome-open-project', 'welcome.open', openProject),
  );
  text.append(title, subtitle, actions);

  const art = makeElement('div', 'welcome-feature');
  const canvas = makeElement('canvas', 'welcome-feature-canvas');
  canvas.setAttribute('aria-hidden', 'true');
  const caption = makeElement('div', 'welcome-feature-caption');
  const captionText = makeElement('div', 'welcome-feature-info');
  captionText.append(makeElement('h2', '', FEATURED_TEMPLATE.nameKey), makeElement('p', '', FEATURED_TEMPLATE.descKey));
  const useTemplate = makeButton('ui-modal-btn primary', 'welcome.useTemplate', () => onPresetClick(WELCOME_FEATURED_TEMPLATE));
  caption.append(captionText, useTemplate);
  art.append(canvas, caption);
  hero.append(text, art);
  return { hero, canvas };
}

function makeCatalog() {
  const catalog = makeElement('section', 'welcome-catalog');
  const heading = makeElement('div', 'welcome-catalog-heading');
  const title = makeElement('h2', '', 'welcome.templates.title');
  const search = makeElement('input', 'welcome-search');
  search.type = 'search';
  search.placeholder = t('welcome.search');
  search.setAttribute('aria-label', t('welcome.search'));
  search.dataset.i18nPlaceholder = 'welcome.search';
  heading.append(title, search);

  const grid = makeElement('div', 'welcome-grid');
  const empty = makeElement('p', 'welcome-no-results', 'welcome.noResults');
  empty.setAttribute('role', 'status');
  empty.hidden = true;
  const entries = CATALOG_TEMPLATES.map(tpl => {
    const card = makeButton('welcome-card', null, () => onPresetClick(tpl.id));
    card.dataset.guidePreset = tpl.id;
    card.append(makeElement('span', 'welcome-card-preview'), makeElement('span', 'welcome-card-name', tpl.nameKey));
    const terms = [tpl.id, LANGS.zh[tpl.nameKey], LANGS.en[tpl.nameKey], LANGS.zh[tpl.descKey], LANGS.en[tpl.descKey]];
    return { card, keywords: terms.join(' ').toLowerCase() };
  });
  const cards = entries.map(({ card }) => card);
  grid.append(...cards);
  search.addEventListener('input', () => {
    const query = search.value.trim().toLowerCase();
    for (const { card, keywords } of entries) card.hidden = !keywords.includes(query);
    empty.hidden = cards.some(card => !card.hidden);
  });
  catalog.append(heading, grid, empty);
  return { catalog, cards };
}

export function showWelcome() {
  if (welcomeOpen()) return;
  welcomeEl = makeElement('div', 'welcome-overlay');
  const page = makeElement('main', 'welcome-content');
  const { hero, canvas } = makeHero();
  const { catalog, cards } = makeCatalog();
  page.append(hero, catalog);
  welcomeEl.append(makeHeader(), page);
  welcomeEl.addEventListener('keydown', ev => {
    ev.stopPropagation();
    if (ev.key !== 'Tab') return;
    const focusable = welcomeEl.querySelectorAll('button:not([hidden]), select, input');
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (ev.shiftKey && ev.target === first) {
      ev.preventDefault();
      last.focus();
    } else if (!ev.shiftKey && ev.target === last) {
      ev.preventDefault();
      first.focus();
    }
  });
  document.body.append(welcomeEl);
  welcomeEl.querySelector('.welcome-new-project').focus({ preventScroll: true });
  const stopAnimation = animateWelcomePreview(canvas);
  const stopPreviews = observePreviews(cards, welcomeEl);
  stopRendering = () => { stopAnimation(); stopPreviews(); };
}

// 欢迎面板打开时：屏蔽全局快捷键与文件拖放，避免绕过模态进入编辑态。
// 上层弹窗（命名/未保存确认）打开时不拦截，保证其 Esc/Enter 正常。
window.addEventListener('keydown', (ev) => {
  if (!welcomeOpen()) return;
  if (document.querySelector('.ui-modal-overlay:not(.closing)')) return;
  if (ev.ctrlKey || ev.metaKey) {
    const key = ev.key.toLowerCase();
    if (key === 'n' || key === 'o') {
      ev.preventDefault();
      ev.stopPropagation();
      if (!ev.repeat) void (key === 'n' ? onPresetClick('blank') : openProject());
      return;
    }
  }
  if (!(ev.target instanceof Node) || !welcomeEl.contains(ev.target)) ev.stopPropagation();
}, true);

window.addEventListener('dragover', (ev) => {
  if (welcomeOpen()) ev.preventDefault();
}, true);

window.addEventListener('drop', async (ev) => {
  if (!welcomeOpen()) return;
  ev.preventDefault();
  ev.stopPropagation();
  const file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
  if (!file) return;
  if ((await confirmDiscardChanges(t('common.open'))) === 'cancel') return;
  if (await loadFile(file)) finishCreate();
}, true);

// 无 File System Access 时 openFile 点 input 走这里，避免等不到 main.js 的 change 监听而卡在欢迎页。
const fileInput = document.getElementById('file-import');
if (fileInput) {
  fileInput.addEventListener('change', async (ev) => {
    if (!welcomeOpen()) return;
    ev.stopImmediatePropagation();
    const f = ev.target.files[0];
    if (!f) return;
    if (await loadFile(f)) finishCreate();
    ev.target.value = '';
  }, true);
}
