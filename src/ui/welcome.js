// 欢迎面板：未打开项目时全屏覆盖。左选项卡（项目/模板）+ 右内容区，模板页实时预览各预设。
// 预览按预设真实算出第一帧后离屏渲染成 PNG（内存缓存，不写磁盘、不写本地存储）。

import * as THREE from 'three';
import { t } from '../i18n/i18n.js';
import { state } from '../state/constants.js';
import { LANGS } from '../i18n/langs.js';
import { palette, paletteNum, onPaletteChange } from './palette.js';
import { pointsMaterial, makeParticleQuadGeometry, camera, controls } from '../viewport/scene.js';
import { buildFromTemplate, findTemplate, EFFECT_TEMPLATES } from '../effects/effect-templates.js';
import { normalizeEffect } from '../effects/effect-model.js';
import { previewEffect } from '../effects/effect-preview.js';
import { confirmDiscardChanges, createBlankProject, createProjectFromPreset, openFile, loadFile, promptProjectName } from '../project/io.js';

const PREVIEW_SIZE = 256;

// 模板页卡片清单：空白 + 全部效果模板（v19 起函数对象预设 = 效果模板）
const PRESET_IDS = ['blank', ...EFFECT_TEMPLATES.map(tpl => tpl.id)];

const previewCache = new Map();
let welcomeEl = null;
let activeTabId = 'projects';   // 默认项目页；引导第 2 步切到模板页

// 与主场景地面网格同款：跳过 x=0/z=0 中心线（由彩色轴线承担）。
function makePreviewGrid() {
  const group = new THREE.Group();
  const half = 500, step = 1;
  const pts = [];
  for (let i = -half; i <= half; i++) {
    const v = i * step;
    if (Math.abs(v) < 1e-6) continue;
    pts.push(-half, 0, v, half, 0, v);
    pts.push(v, 0, -half, v, 0, half);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const mat = new THREE.LineBasicMaterial({ color: paletteNum('gridColor'), transparent: true, opacity: 0.9 });
  group.add(new THREE.LineSegments(geo, mat));

  // 离屏场景没有世界轴：补 x=0/z=0 中心线，X 红、Z 蓝与编辑器配色一致。
  const xGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-half, 0, 0), new THREE.Vector3(half, 0, 0),
  ]);
  group.add(new THREE.Line(xGeo, new THREE.LineBasicMaterial({ color: paletteNum('axisX') })));
  const zGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, -half), new THREE.Vector3(0, 0, half),
  ]);
  group.add(new THREE.Line(zGeo, new THREE.LineBasicMaterial({ color: paletteNum('axisZ') })));
  return group;
}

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
  offScene.add(makePreviewGrid());
  offCamera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
  offMaterial = pointsMaterial.clone();
}

// 主题切换：缓存的预览与离屏场景带着旧配色，整体丢弃，下次预览按新配色重建。
onPaletteChange(() => {
  previewCache.clear();
  if (offScene) {
    offScene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
  }
  if (offMaterial) offMaterial.dispose();
  if (offRenderer) offRenderer.dispose();
  offRenderer = null; offScene = null; offCamera = null; offMaterial = null;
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

// 与视口共享尺寸与朝向，把模板画成 256×256 的缩略图。
function renderParticlesToImage({ positions, colors, sizes, quats, count: n }, pos, fov, texture) {
  ensureOffscreen();
  const geo = makeParticleQuadGeometry();
  geo.setAttribute('aPosition', new THREE.InstancedBufferAttribute(positions, 3));
  geo.setAttribute('aColor', new THREE.InstancedBufferAttribute(colors, 4));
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

  offCamera.fov = fov;
  offCamera.aspect = 1;
  offCamera.position.set(pos[0], pos[1], pos[2]);
  offCamera.up.set(0, 1, 0);
  offCamera.lookAt(0, 0, 0);
  offCamera.updateProjectionMatrix();
  offRenderer.setSize(PREVIEW_SIZE, PREVIEW_SIZE);
  offRenderer.render(offScene, offCamera);
  const url = offRenderer.domElement.toDataURL('image/png');

  offScene.remove(mesh);
  if (map) { offMaterial.uniforms.uMap.value = previousMap; map.dispose(); }
  geo.dispose();
  return url;
}

function renderBlankPreview() {
  const c = document.createElement('canvas');
  c.width = c.height = PREVIEW_SIZE;
  const ctx = c.getContext('2d');
  ctx.fillStyle = palette('stageClear');
  ctx.fillRect(0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
  ctx.fillStyle = palette('muted');
  ctx.font = '600 20px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(t('fx.preset.blank'), PREVIEW_SIZE / 2, PREVIEW_SIZE / 2);
  return c.toDataURL('image/png');
}

// 渲染单个模板的指定帧预览；空白预设返回纯背景占位图。
// 纯计算：模板 → 编译 → 运行时跑一帧，不碰 state，不污染主工程。
function renderPresetPreview(presetId, frame = 0) {
  if (presetId === 'blank') return renderBlankPreview();
  const pos = [10, 10, 10];
  const fov = 50;
  let url = null;
  try {
    const textures = {};
    const built = buildFromTemplate(presetId, {}, textures);
    if (!built) return renderBlankPreview();
    const fx = normalizeEffect(built);
    const tex = fx.layers.length === 1 ? textures[fx.layers[0].uv?.texture] : null;
    url = renderParticlesToImage(previewEffect(fx, { timeMs: frame }), pos, fov, tex);
  } catch (e) {
    url = null;
  }
  return url || renderBlankPreview();
}

// 预设英文名 → 全小写下划线项目名（如 my_animation）。
function autoProjectName(id) {
  const en = (LANGS.en && LANGS.en['fx.preset.' + id]) || id;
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
    welcomeEl.remove();
    welcomeEl = null;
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

// 模板显示名：效果模板用 nameKey（tpl.*），旧形状预设用 fx.preset.*，都没有就用 id。
function templateName(id) {
  const tpl = findTemplate(id);
  return tpl && tpl.nameKey ? t(tpl.nameKey) : t('fx.preset.' + id);
}

async function startPreviewCompute(cards) {
  for (const id of PRESET_IDS) {
    if (!welcomeEl) return;
    let url = previewCache.get(id);
    if (!url) {
      url = renderPresetPreview(id);
      previewCache.set(id, url);
    }
    if (cards[id] && cards[id].isConnected) cards[id].style.backgroundImage = 'url(' + url + ')';
    await new Promise(r => setTimeout(r, 0));
  }
}

/** 切换欢迎面板选项卡（引导第 2 步高亮预设卡前调用）。 */
export function welcomeSelectTab(id) {
  activeTabId = id;
  if (!welcomeEl || !welcomeEl.isConnected) return;
  welcomeEl.querySelectorAll('.welcome-tab').forEach(b => {
    const on = b.dataset.tab === id;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  welcomeEl.querySelectorAll('.welcome-pane').forEach(p => {
    p.classList.toggle('active', p.dataset.pane === id);
  });
}

export function showWelcome() {
  if (welcomeEl && welcomeEl.isConnected) return;
  welcomeEl = document.createElement('div');
  welcomeEl.className = 'welcome-overlay';

  // 顶栏：标题 + 打开项目（拖动区只放头部，避免整页拖动）
  const header = document.createElement('div');
  header.className = 'welcome-header';
  header.setAttribute('data-tauri-drag-region', 'deep');
  const titleBox = document.createElement('div');
  const title = document.createElement('div');
  title.className = 'welcome-title';
  title.textContent = t('welcome.title');
  const subtitle = document.createElement('div');
  subtitle.className = 'welcome-subtitle';
  subtitle.textContent = t('welcome.subtitle');
  titleBox.appendChild(title);
  titleBox.appendChild(subtitle);
  const openBtn = document.createElement('button');
  openBtn.type = 'button';
  openBtn.className = 'ui-modal-btn primary';
  openBtn.textContent = t('welcome.open');
  openBtn.addEventListener('click', async () => {
    if (await openFile()) finishCreate();
  });
  header.appendChild(titleBox);
  header.appendChild(openBtn);
  welcomeEl.appendChild(header);

  const body = document.createElement('div');
  body.className = 'welcome-body';

  const rail = document.createElement('nav');
  rail.className = 'welcome-tabs';
  const mkTab = (id, labelKey) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'welcome-tab';
    btn.dataset.tab = id;
    btn.textContent = t(labelKey);
    btn.addEventListener('click', () => welcomeSelectTab(id));
    rail.appendChild(btn);
    return btn;
  };
  mkTab('projects', 'welcome.tab.projects');
  mkTab('templates', 'welcome.tab.templates');
  body.appendChild(rail);

  const content = document.createElement('div');
  content.className = 'welcome-content';

  const projectsPane = document.createElement('div');
  projectsPane.className = 'welcome-pane';
  projectsPane.dataset.pane = 'projects';
  const pHead = document.createElement('div');
  pHead.className = 'welcome-pane-title';
  pHead.textContent = t('welcome.projects.title');
  projectsPane.appendChild(pHead);
  const pHint = document.createElement('div');
  pHint.className = 'welcome-pane-hint';
  pHint.textContent = t('welcome.projects.hint');
  projectsPane.appendChild(pHint);
  const newBtn = document.createElement('button');
  newBtn.type = 'button';
  newBtn.className = 'ui-modal-btn primary welcome-new-project';
  newBtn.textContent = t('welcome.projects.new');
  newBtn.addEventListener('click', () => onPresetClick('blank'));
  projectsPane.appendChild(newBtn);
  content.appendChild(projectsPane);

  const templatesPane = document.createElement('div');
  templatesPane.className = 'welcome-pane';
  templatesPane.dataset.pane = 'templates';
  const tHead = document.createElement('div');
  tHead.className = 'welcome-pane-title';
  tHead.textContent = t('welcome.templates.title');
  templatesPane.appendChild(tHead);
  const grid = document.createElement('div');
  grid.className = 'welcome-grid';
  const cards = {};
  for (const id of PRESET_IDS) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'welcome-card';
    card.dataset.guidePreset = id;   // 引导靠这个锚点高亮某张预设卡
    const preview = document.createElement('div');
    preview.className = 'welcome-card-preview';
    preview.setAttribute('role', 'img');
    preview.setAttribute('aria-label', templateName(id));
    const name = document.createElement('div');
    name.className = 'welcome-card-name';
    name.textContent = templateName(id);
    card.appendChild(preview);
    card.appendChild(name);
    card.addEventListener('click', () => onPresetClick(id));
    grid.appendChild(card);
    cards[id] = preview;
  }
  templatesPane.appendChild(grid);
  content.appendChild(templatesPane);

  body.appendChild(content);
  welcomeEl.appendChild(body);
  document.body.appendChild(welcomeEl);
  welcomeSelectTab(activeTabId);
  void startPreviewCompute(cards);
}

// 欢迎面板打开时：屏蔽全局快捷键与文件拖放，避免绕过模态进入编辑态。
// 上层弹窗（命名/未保存确认）打开时不拦截，保证其 Esc/Enter 正常。
window.addEventListener('keydown', (ev) => {
  if (!welcomeOpen()) return;
  if (document.querySelector('.ui-modal-overlay')) return;
  ev.stopPropagation();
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
