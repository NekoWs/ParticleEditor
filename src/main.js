// UI 初始化与主循环：绑定菜单/工具栏/面板/时间轴事件，跑渲染主循环，处理工作区缩放、
// 文件拖放打开与关页未保存提示。本文件最后加载，可直接调用前面脚本定义的全局函数。

import { installCloseGuard } from './app/tauri-bridge.js';
import { t, tf, applyI18nDom, setLanguage } from './i18n/i18n.js';
import { setTheme, getTheme, applyThemeDom } from './ui/theme.js';
import { hasCoarsePointer } from './app/device.js';
import { state, updateTopbarTitle, clearObjectState, setDirty } from './state/constants.js';
import { setShiftHeld, setCtrlHeld } from './viewport/input-state.js';
import { showAboutModal, modalAlert } from './ui/ui.js';
import { easeInOut } from './script/easing.js';
import { openEasingEditor, easingCurveSVG } from './ui/easing-editor.js';
import { viewport, renderer, camera, controls, scene, pointsMaterial, selectedMaterial, previewNormalMaterial, previewAdditiveMaterial, texAtlasMap, camTransition, setCamTransition, planePulse, setPlanePulse, updateRenderScale, applySceneTheme, selectedLightGuide, setColorPointMarkers, setEffectPickPoints, setColorPointPickEntries } from './viewport/scene.js';
import { rebuildPoints, rebuildPointsTime, maxMs, invalidateMaxMsCache, updateAnimatedUV, updateCameraWidgets } from './objects/animation.js';
import { pushUndo, undo, redo } from './state/undo.js';
import { deleteSelected, selectAll } from './viewport/interaction.js';
import { createGroup } from './ui/object-tree.js';
import { drawTimeline, updateLoopIndicator, TL_PX_PER_MS, setTLPxPerMs, timelineViewStart, setTimelineViewStart, scrubAutoPan, timelineXToMs, snapTimelineMs, refreshPropPanel } from './ui/fx-panel.js';
import { drawTimelineLayers, tlInitLayerEvents, setEffectDragHandler } from './ui/timeline-layers.js';
import { initTimelineTree, refreshTimelineTree, tlTreeState, TL_TREE_ROW_H } from './ui/timeline-tree.js';
import { initTextureEditor, syncTextureSelection, updateTexOverlay, texAnimOverlayActive, refreshLoadedTextures, refreshTexturePanel, refreshUVPanel, renderTexCanvas, refreshTexList, normalizeUV } from './ui/texture-editor.js';
import { initTooltip } from './ui/tooltip.js';
import { initMobileUI } from './ui/mobile.js';
import { initRowScale } from './ui/row-scale.js';
import { initImportMenu } from './ui/import-image.js';
import { initAudioImportMenu } from './ui/audio-tool.js';
import { showWelcome } from './ui/welcome.js';
import { initWorkspace, ensurePanelOpen } from './ui/workspace.js';
import { chooseEffectTemplate } from './ui/add-menu.js';
import { initTitleBar } from './app/titlebar.js';
import { initGuide, maybeAutoStartTour, refreshGuidePanel } from './ui/guide.js';
import { initModalHud } from './ui/hud-dom.js';
import { initToolList, refreshToolButton, toolDef } from './viewport/tool-list.js';
import { refreshAssetPanel } from './ui/asset-panel.js';
import { initEffectPanel, refreshEffectPanel, syncScriptConsole, setEffectPanelChangeHandler, setEffectPanelPackHandlers } from './ui/effect-panel.js';
import { buildEffectPack, parseEffectPack, importEffectPack, _tamperEffectJson } from './effects/effect-pack.js';
import { updateAngleDialFrame } from './viewport/angle-dial.js';
import { setPreviewGrouped, clearPreview, pointsNeedRebuild, markPointsDrawn, computeParticleUVFrom, ribbonTextureSampler, UV_EVAL, UVOUT } from './viewport/render.js';
import { evalUVInto } from './objects/uv-eval.js';
import { previewEffectGroupedCached, clearEffectPreviewCache, uvSceneCountAt } from './effects/effect-preview.js';
import { insertEffectFromTemplate, activeEffect, selectEffect } from './effects/effect-actions.js';
import { effectLaneRect, hitEffectLane } from './effects/timeline-effects.js';
import { newFile, openFile, saveFile, saveFileAs, exportAnimation, exportEffectPackFile, importEffectPackFile, loadFile, confirmDiscardChanges, ensureProjectKey, exportLibraryFile, importLibraryFile } from './project/io.js';
import { drawAxisGizmo, slerp } from './viewport/axis-gizmo.js';
import { updateGizmo, updateGizmoFrame, restoreAxisColors, setAxisGlow } from './viewport/gizmo.js';
import { getCamera, DEFAULT_CAMERA_ID } from './state/constants.js';
import { lockCamera, unlockCamera, applyCameraPose } from './objects/cameras.js';
import { updateAudioPlayback, stopAudio } from './objects/audio-playback.js';
import { sceneBudgetMs, overSceneBudget } from './viewport/frame-budget.js';

// 时间轴数值变化后的统一刷新（拖动播放头等好几处都走这里，避免漏刷）。
export function applyTimeChange() {
  updateTimeUI();
  rebuildPoints(false);
  refreshEffectPreview();
}

// 动画总时长（#tl-max 标签）刷新：效果/对象结构变化后调用一次。
// 播放/拖动期间不调：maxMs 有缓存，每帧失效会让「播放时复用缓存」落空（见 animation-eval）。
export function updateAnimationDuration() {
  invalidateMaxMsCache();
  const el = document.getElementById('tl-max');
  if (el) el.textContent = (maxMs() / 1000).toFixed(3);
}

// 工程替换与撤销共用面板刷新；面板由主界面加载，数据层不用反向加载每个视图。
export function refreshProjectPanels() {
  refreshTimelineTree(true);
  refreshAssetPanel();
  refreshEffectPanel();
  refreshCameraTabs();
  updateAnimationDuration();
}

export function refreshUndoViews() {
  refreshLoadedTextures();
  refreshTexturePanel();
  refreshTexList();
  refreshProjectPanels();
  refreshEffectPreview();
}

// 效果预览：与导出用同一套代码，按混合模式分普通/加法两组缓冲各画一个 InstancedMesh；无效果时清空，不留残影。
// 全部效果一起预览（游戏里本就共存）；缓存按「层数据+取整时刻+效果」命中，每帧调用不重跑解析。
let previewProjectFile;
export function refreshEffectPreview() {
  if (state.projectFile !== previewProjectFile) {
    clearEffectPreviewCache();
    previewProjectFile = state.projectFile;
  }
  const groups = {
    normal: { positions: null, colors: null, sizes: null, quats: null, uv: null, uvScale: null, uvAnim: null, uvTex: null, uvMode: null, count: 0 },
    additive: { positions: null, colors: null, sizes: null, quats: null, uv: null, uvScale: null, uvAnim: null, uvTex: null, uvMode: null, count: 0 },
  };
  const errors = [];
  const cps = [];
  const cpsPick = [];
  const pickChunks = { normal: [], additive: [] };   // 视口点选用：每个效果的点段与所属效果 id
  let total = 0;
  let layers = 0;
  let selectedLight = null;
  for (const fx of state.effects || []) {
    if (!fx || !Array.isArray(fx.layers)) continue;
    const r = previewEffectGroupedCached(fx, state.time);
    if (!r || r.gated) continue;
    if (fx.id === state.selectedEffectId) selectedLight = r.layerLights[state.selectedLayerIndex];
    for (const bucket of ['normal', 'additive']) {
      const src = r[bucket];
      if (!src || (!src.count && !src.ribbonChunks?.length)) continue;
      const start = groups[bucket].count;
      groups[bucket] = concatPreviewGroup(groups[bucket], src);
      if (src.count) pickChunks[bucket].push({ id: fx.id, start, count: src.count });
    }
    errors.push(...(r.errors || []));
    layers += r.layers || 0;
    total += r.count || 0;
    // 场景上色点标记：跟随效果层数据（点是效果局部坐标 → 提前平移到各自效果中心）
    const center = Array.isArray(fx.center) ? fx.center : [0, 0, 0];
    for (const layer of fx.layers) {
      if (!layer || layer.enabled === false || !Array.isArray(layer.colorPoints)) continue;
      const li = (fx.layers || []).indexOf(layer);
      for (let ci = 0; ci < layer.colorPoints.length; ci++) {
        const cp = layer.colorPoints[ci];
        const world = [cp.pos[0] + center[0], cp.pos[1] + center[1], cp.pos[2] + center[2]];
        cps.push({ ...cp, pos: world });
        // 视口拖拽用条目：带归属信息（layerIndex 对应 fx.layers 原始下标）
        cpsPick.push({ effectId: fx.id, layerIndex: li, cpIndex: ci, world, pos: cp.pos });
      }
    }
  }
  if (!total && !groups.normal.ribbonChunks?.length && !groups.additive.ribbonChunks?.length) clearPreview();
  else {
    for (const bucket of ['normal', 'additive']) groups[bucket] = effectUVArrays(groups[bucket], total + state.particles.length);
    setPreviewGrouped(groups);
  }
  setColorPointMarkers(cps, [0, 0, 0]);
  selectedLightGuide.update(selectedLight);
  // 点选数据：普通组在前、加法组在后（与两个 mesh 的绘制顺序一致），逐点记录所属效果
  {
    const pos = new Float32Array(total * 3);
    const ids = new Array(total).fill(null);
    let off = 0;
    for (const bucket of ['normal', 'additive']) {
      for (const ch of pickChunks[bucket]) {
        const src = groups[bucket].positions.subarray(ch.start * 3, (ch.start + ch.count) * 3);
        pos.set(src, off * 3);
        for (let i = 0; i < ch.count; i++) ids[off + i] = ch.id;
        off += ch.count;
      }
    }
    setEffectPickPoints(pos, ids);
    setColorPointPickEntries(cpsPick);
  }
  return { count: total, errors, layers, normal: groups.normal, additive: groups.additive };
}

// 每个效果层的预览点贴图采样参数：没贴图/没 atlas 条目时全 0（mode 0 = 无贴图）。
function effectUVArrays(group, particleCount) {
  const n = group.count || 0;
  const uv = new Float32Array(n * 4);
  const uvScale = new Float32Array(n * 4);
  const uvAnim = new Float32Array(n * 4);
  const uvTex = new Float32Array(n * 2);
  const uvMode = new Float32Array(n);
  let off = 0;
  for (const ch of group.uvChunks || []) {
    const raw = ch.uv ? normalizeUV(ch.uv) : null;
    const tex = raw && raw.texture ? texAtlasMap[raw.texture] : null;
    if (tex) {
      for (let i = 0; i < ch.count; i++) {
        const j = off + i, j4 = j * 4;
        const host = ch.particles?.[i];
        const ctx = host && {
          i: host.index, n: particleCount, t: state.time, dt: 0, duration: maxMs(), life: host.life,
          out: { pos: Array.from(group.positions.subarray(j * 3, j * 3 + 3)), color: host.color,
            vel: host.vel, scale: Array.isArray(host.scale) ? host.scale[0] : host.scale, glow: host.glow, light: host.light, life: host.life },
        };
        evalUVInto(raw, ctx, UV_EVAL);
        computeParticleUVFrom(raw, tex, UV_EVAL, UVOUT);
        uv[j4] = UVOUT.au0; uv[j4 + 1] = UVOUT.av0; uv[j4 + 2] = UVOUT.au1; uv[j4 + 3] = UVOUT.av1;
        uvScale[j4] = UVOUT.sx; uvScale[j4 + 1] = UVOUT.sy; uvScale[j4 + 2] = UVOUT.sw; uvScale[j4 + 3] = UVOUT.sh;
        uvAnim[j4] = UVOUT.stepx; uvAnim[j4 + 1] = UVOUT.stepy; uvAnim[j4 + 2] = UVOUT.fps; uvAnim[j4 + 3] = UVOUT.maxFrame;
        uvTex[j * 2] = UVOUT.tw; uvTex[j * 2 + 1] = UVOUT.th;
        uvMode[j] = UVOUT.mode;
      }
    }
    off += ch.count;
  }
  const counts = new Map([[state.time, particleCount]]);
  const ribbonChunks = (group.ribbonChunks || []).map(chunk => {
    if (!chunk.uv?.texture) return chunk;
    const raw = normalizeUV(chunk.uv), tex = texAtlasMap[raw.texture];
    if (!tex) return chunk;
    let shared;
    return { ...chunk, textureFor({ uvHost }) {
      if (!uvHost) return shared ??= ribbonTextureSampler(raw, tex, null);
      return ribbonTextureSampler(raw, tex, { ...uvHost, dt: 0, duration: maxMs(), get n() {
        if (!counts.has(uvHost.t)) counts.set(uvHost.t, uvSceneCountAt(state, uvHost.t));
        return counts.get(uvHost.t);
      } });
    } };
  });
  return { ...group, uv, uvScale, uvAnim, uvTex, uvMode, ribbonChunks };
}

// 预览组缓冲拼接（普通/加法各一份；组为空时传 null 缓冲，由 setPreviewGrouped 清空对应 mesh）
function concatPreviewGroup(dst, src) {
  const n0 = dst.count || 0;
  const n1 = src.count || 0;
  const positions = new Float32Array((n0 + n1) * 3);
  const colors = new Float32Array((n0 + n1) * 4);
  const sizes = new Float32Array((n0 + n1) * 3);
  const quats = new Float32Array((n0 + n1) * 4);
  if (dst.positions) positions.set(dst.positions, 0);
  if (dst.colors) colors.set(dst.colors, 0);
  if (dst.sizes) sizes.set(dst.sizes, 0);
  if (dst.quats) quats.set(dst.quats, 0);
  positions.set(src.positions, n0 * 3);
  colors.set(src.colors, n0 * 4);
  sizes.set(src.sizes, n0 * 3);
  quats.set(src.quats, n0 * 4);
  const uvChunks = [...(dst.uvChunks || []), ...(src.uvChunks || [])];
  const ribbonChunks = [...(dst.ribbonChunks || []), ...(src.ribbonChunks || [])];
  return { positions, colors, sizes, quats, uvChunks, ribbonChunks, count: n0 + n1 };
}

export function updateTimeUI() {
  const timeEl = document.getElementById('tl-time');
  const s = (Math.round(state.time) / 1000).toFixed(3);
  // 正在输入时不要覆盖文本框：否则输入「20」时打完 2 就被写成 2.000，
  // 多位数打不进去，替换选区输入时光标也会被推到末尾。松手/失焦后再格式化回显。
  if (document.activeElement !== timeEl) {
    timeEl.value = s;
    timeEl.size = Math.max(1, s.length);
  }
  document.getElementById('tl-max').textContent = (maxMs() / 1000).toFixed(3);
  // 脚本层控制台随预览推进刷新：内部按输出版本号短路，没新输出不碰 DOM
  syncScriptConsole();
}

export function syncPlayButton() {
  document.getElementById('btn-play').textContent = state.playing ? t('timeline.pause') : t('timeline.play');
}

export function togglePlay() {
  if (!state.playing && !state.loop) {
    // 播放完毕（非循环）后 state.time 停在末尾，再点播放应立即从头重播，
    // 否则下一帧会因 time 仍等于 maxMs 而立刻再次暂停。
    const mx = maxMs();
    if (mx > 0 && state.time >= mx) {
      state.time = 0;
      updateTimeUI();
      rebuildPoints();
    }
  }
  state.playing = !state.playing;
  syncPlayButton();
}

window.addEventListener('keydown', (e) => { if (e.key === 'Shift') setShiftHeld(true); });
window.addEventListener('keyup', (e) => { if (e.key === 'Shift') setShiftHeld(false); });
window.addEventListener('keydown', (e) => { if (e.key === 'Control') { setCtrlHeld(true); document.body.classList.add('ctrl-held'); } });
window.addEventListener('keyup', (e) => { if (e.key === 'Control') { setCtrlHeld(false); document.body.classList.remove('ctrl-held'); } });
// 失焦时收不到 keyup，按键状态会「卡住」，必须主动清掉。
window.addEventListener('blur', () => { setShiftHeld(false); setCtrlHeld(false); document.body.classList.remove('ctrl-held'); });

// 数字输入框滚轮：步进至少 0.1（不再 0.01 微调），按 min/max 限制并触发 input/change 提交。
window.addEventListener('wheel', (ev) => {
  const el = ev.target;
  if (!el || el.tagName !== 'INPUT' || el.type !== 'number') return;
  if (el.disabled) return;
  ev.preventDefault();
  const dir = ev.deltaY < 0 ? 1 : -1;
  let step = parseFloat(el.step);
  if (!isFinite(step) || step < 0.1) step = 0.1;
  const cur = parseFloat(el.value);
  const base = isFinite(cur) ? cur : 0;
  let next = base + dir * step;
  next = Math.round(next * 1000) / 1000;
  if (el.min !== '' && next < parseFloat(el.min)) next = parseFloat(el.min);
  if (el.max !== '' && next > parseFloat(el.max)) next = parseFloat(el.max);
  if (next === base) return;
  el.value = next;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}, { passive: false });

// 切换当前工具的唯一入口（工具栏、结构树、快捷键、锁定摄像机都走它）。
export function selectTool(id) {
  if (!toolDef(id)) return false;
  state.tool = id;
  refreshToolButton();
  updateGizmo(); // 切换工具时立即刷新 gizmo 显示模式
  return true;
}

// 重建视口上方摄像机选项卡：『默认』固定第一项 + 各摄像机 + 每项删除/重命名
export function refreshCameraTabs() {
  const host = document.getElementById('camera-tabs');
  if (!host) return;
  host.innerHTML = '';
  // 没有用户摄像机时整条切换栏隐藏；锁定到某摄像机时禁用全部工具，回默认后恢复。
  host.hidden = state.cameras.length === 0;
  const camActive = !!state.activeCamera && state.activeCamera !== DEFAULT_CAMERA_ID;
  document.querySelectorAll('.tool').forEach(b => { b.disabled = camActive; });
  if (camActive && state.tool !== 'select') selectTool('select');
  const mkTab = (id, label, isDefault) => {
    const el = document.createElement('button');
    el.className = 'cam-tab';
    el.dataset.camId = id;
    el.dataset.camDefault = isDefault ? '1' : '';
    const sp = document.createElement('span');
    sp.textContent = label;
    el.appendChild(sp);
    if (!isDefault) {
      const del = document.createElement('span');
      del.className = 'cam-del';
      del.textContent = '×';
      del.dataset.del = '1';
      el.appendChild(del);
    }
    return el;
  };

  const active = state.activeCamera || DEFAULT_CAMERA_ID;
  const defTab = mkTab(DEFAULT_CAMERA_ID, t('cam.default'), true);
  defTab.classList.toggle('active', active === DEFAULT_CAMERA_ID);
  host.appendChild(defTab);

  for (const c of state.cameras) {
    const el = mkTab(c.id, c.name, false);
    el.classList.toggle('active', active === c.id);
    host.appendChild(el);
  }
}

function handleCameraTabClick(ev) {
  const delEl = ev.target.closest('.cam-del');
  const tab = ev.target.closest('.cam-tab');
  if (!tab) return;
  const id = tab.dataset.camId;
  if (delEl) {
    // 删除摄像机 + 连带删除其轨道
    const cam = getCamera(id);
    if (!cam) return;
    pushUndo();
    const idx = state.cameras.indexOf(cam);
    if (idx >= 0) state.cameras.splice(idx, 1);
    state.tracks = state.tracks.filter(tr => !(tr.ids && tr.ids.includes('c:' + id)));
    // 仅删除当前锁定的摄像机时才解锁回默认；删除其它摄像机不改变当前视角
    if (state.activeCamera === id) unlockCamera();
    refreshCameraTabs();
    refreshTimelineTree();
    return;
  }
  if (id === DEFAULT_CAMERA_ID) {
    unlockCamera();
  } else {
    lockCamera(id);
  }
  refreshCameraTabs();
}

// 双击选项卡重命名（非默认）
function handleCameraTabDblClick(ev) {
  const tab = ev.target.closest('.cam-tab');
  if (!tab || tab.dataset.camDefault) return;
  const cam = getCamera(tab.dataset.camId);
  if (!cam) return;
  const input = document.createElement('input');
  input.type = 'text';
  input.value = cam.name;
  input.style.cssText = 'width:80px;height:var(--h-input-xs);font-size:var(--row-fs);border:1px solid var(--accent);border-radius:var(--r-xs);padding:0 var(--sp-2);';
  tab.textContent = '';
  tab.appendChild(input);
  input.focus();
  input.select();
  let done = false;
  const finish = (commitRename) => {
    if (done) return;
    done = true;
    if (commitRename) {
      const v = input.value.trim();
      if (v && v !== cam.name) { pushUndo(); cam.name = v; }
    }
    refreshCameraTabs();
    refreshTimelineTree();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.stopPropagation(); finish(true); }
    else if (e.key === 'Escape') { e.stopPropagation(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', (e) => e.stopPropagation());
}

export function initUI() {
  applyI18nDom();
  void ensureProjectKey(); // 启动时就把密钥建好，没点「新建」直接编辑保存也能带私钥
  initTooltip();  initMobileUI();
  initRowScale();
  initImportMenu();
  initAudioImportMenu();
  initGuide();
  syncPlayButton();
  const tlEase = document.getElementById('tl-easing');
  tlEase.innerHTML = easingCurveSVG(state.defaultEasing);
  tlEase.onclick = () => openEasingEditor(state.defaultEasing, (e) => {
    state.defaultEasing = e;
    tlEase.innerHTML = easingCurveSVG(e);
  }, tlEase);

  // 菜单（桌面悬停展开；触屏点击切换，点外部关闭）
  const closeMenus = () => document.querySelectorAll('.menu').forEach(m => m.classList.remove('open'));
  const positionMenuDropdown = (menu) => {
    const dd = menu.querySelector('.dropdown');
    const btn = menu.querySelector('.menu-btn');
    if (!dd || !btn) return;
    const rect = btn.getBoundingClientRect();
    // 小屏 menubar 可能横向滚动，absolute 下拉会被截掉；统一按 fixed 相对视口定位。
    dd.style.position = 'fixed';
    dd.style.left = Math.max(4, Math.min(rect.left, window.innerWidth - 200 - 4)) + 'px';
    // 与按钮底部齐平，避免按钮和下拉之间的空隙导致悬停移动时菜单闪关
    dd.style.top = rect.bottom + 'px';
  };
  const openMenu = (menu) => {
    document.querySelectorAll('.menu').forEach(m => m.classList.remove('open'));
    positionMenuDropdown(menu);
    menu.classList.add('open');
  };
  document.querySelectorAll('.menu').forEach(menu => {
    if (hasCoarsePointer()) {
      // 触屏：点击切换，避免合成 mouseenter 与 click 互相打架导致菜单闪开即关。
      const btn = menu.querySelector('.menu-btn');
      if (btn) btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const wasOpen = menu.classList.contains('open');
        closeMenus();
        if (!wasOpen) openMenu(menu);
      });
    } else {
      // 桌面：悬停展开；离开延迟收起，避免指针穿过空隙时菜单闪关。
      let closeTimer = 0;
      menu.addEventListener('mouseenter', () => {
        clearTimeout(closeTimer);
        openMenu(menu);
      });
      menu.addEventListener('mouseleave', () => {
        closeTimer = setTimeout(() => { menu.classList.remove('open'); }, 150);
      });
    }
  });
  document.addEventListener('pointerdown', (ev) => {
    if (!ev.target.closest('.menu')) closeMenus();
  });
  document.getElementById('btn-about').addEventListener('click', () => { closeMenus(); showAboutModal(); });
  document.getElementById('menu-lang').addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-lang]');
    if (!btn) return;
    closeMenus();
    setLanguage(btn.dataset.lang);
    // 动态面板不依赖 data-i18n，需在语言切换后就地重建/刷新
    refreshTimelineTree();
    drawTimelineLayers();
    refreshCameraTabs();
    refreshPropPanel();
    refreshEffectPanel();
    refreshTexturePanel();
    refreshTexList();
    refreshToolButton();
    refreshAssetPanel();
  });
  applyThemeDom();
  applySceneTheme();
  const updateThemeChecks = () => {
    const cur = getTheme();
    const dark = document.getElementById('theme-check-dark');
    const light = document.getElementById('theme-check-light');
    if (dark) dark.style.visibility = cur === 'dark' ? 'visible' : 'hidden';
    if (light) light.style.visibility = cur === 'light' ? 'visible' : 'hidden';
  };
  updateThemeChecks();
  document.getElementById('menu-theme').addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-theme]');
    if (!btn) return;
    closeMenus();
    setTheme(btn.dataset.theme);
    applySceneTheme();
    drawTimeline();
    drawTimelineLayers();
    tlEase.innerHTML = easingCurveSVG(state.defaultEasing);
    updateThemeChecks();
  });
  document.getElementById('btn-new').addEventListener('click', async () => { closeMenus(); await newFile(); refreshCameraTabs(); refreshTimelineTree(); });
  document.getElementById('btn-open').addEventListener('click', () => { closeMenus(); void openFile(); });
  document.getElementById('btn-save').addEventListener('click', () => { closeMenus(); void saveFile(); });
  document.getElementById('btn-saveas').addEventListener('click', () => { closeMenus(); void saveFileAs(); });
  document.getElementById('btn-export').addEventListener('click', () => { closeMenus(); void exportAnimation(); });

  // 资产库：导出当前库 / 导入别人的库
  document.getElementById('btn-lib-export').addEventListener('click', () => {
    closeMenus();
    const r = exportLibraryFile({});
    void modalAlert(t('menu.libExport').replace('…', ''),
      r ? tf('lib.exported', r.count) : t('lib.nothingToExport'));
  });
  document.getElementById('btn-lib-import').addEventListener('click', () => {
    closeMenus();
    document.getElementById('file-import-lib').click();
  });
  document.getElementById('file-import-lib').addEventListener('change', (ev) => {
    const f = ev.target.files[0];
    ev.target.value = '';
    if (!f) return;
    void f.text().then((text) => {
      const r = importLibraryFile(text);
      if (!r.ok) { void modalAlert(t('lib.importFailed'), r.reason || ''); return; }
      const m = r.merged;
      let msg = tf('lib.imported', r.lib.items.length, m.added.length, m.updated.length, m.same.length);
      if (r.problems.length) {
        // 依赖不满足就直接报出来（不悄悄降级）：缺谁、要什么范围都写清楚
        msg += '\n' + tf('lib.importDeps', r.problems.length,
          r.problems.map(p => `${p.need} ${p.range}${p.have ? `（现有 ${p.have}）` : ''}`).join('、'));
      }
      void modalAlert(t('menu.libImport').replace('…', ''), msg);
      refreshAssetPanel();
    });
  });
  document.getElementById('btn-clear').addEventListener('click', () => { closeMenus(); clearAll(); });
  document.getElementById('btn-undo').addEventListener('click', () => { closeMenus(); undo(); });
  document.getElementById('btn-redo').addEventListener('click', () => { closeMenus(); redo(); });
  document.getElementById('btn-selall').addEventListener('click', () => { closeMenus(); selectAll(); });
  document.getElementById('btn-delete-selected').addEventListener('click', () => { closeMenus(); deleteSelected(); });
  document.getElementById('btn-group').addEventListener('click', () => { closeMenus(); createGroup(); });
  document.getElementById('btn-add-template').addEventListener('click', async () => {
    closeMenus();
    await chooseEffectTemplate();
  });
  document.getElementById('btn-point-sets').addEventListener('click', () => {
    closeMenus();
    ensurePanelOpen('assets');
  });

  // 效果面板变更后立刻刷新预览——预览是唯一反馈，等下次重绘会让人以为「改了没反应」
  setEffectPanelChangeHandler(() => { refreshEffectPreview(); updateAnimationDuration(); });
  // 效果包（.pdpack）：导出走面板按钮；导入入口在顶栏「导入」菜单（面板上不再放导入按钮）
  setEffectPanelPackHandlers({
    exportPack: (id) => { void exportEffectPackFile(id); },
  });
  // 顶栏「导入」菜单补「导入效果包」：隐藏 file input（.pdpack 是二进制）
  {
    const importMenu = document.getElementById('menu-import');
    if (importMenu) {
      const b = document.createElement('button');
      b.className = 'dd-item';
      b.id = 'btn-import-effect-pack';
      const s = document.createElement('span');
      s.dataset.i18n = 'eff.pack.import';   // 语言切换时随 data-i18n 一起刷新
      s.textContent = t('eff.pack.import');
      b.appendChild(s);
      b.addEventListener('click', () => {
        closeMenus();
        const inp = document.createElement('input');
        inp.type = 'file';
        inp.accept = '.pdpack';
        inp.addEventListener('change', async () => {
          const f = inp.files && inp.files[0];
          if (f) { await importEffectPackFile(f); refreshEffectPreview(); refreshEffectPanel(); updateAnimationDuration(); }
        });
        inp.click();
      });
      importMenu.appendChild(b);
    }
  }
  initEffectPanel({ onChange: () => { refreshEffectPreview(); updateAnimationDuration(); } });

  // 工具条：选中动作统一走 selectTool，任何工具切换都从这里过，避免图标刷新不一致。
  initToolList({
    getCurrentTool: () => state.tool,
    onPickTool: (id) => selectTool(id),
  });

  const camTabs = document.getElementById('camera-tabs');
  camTabs.addEventListener('click', handleCameraTabClick);
  camTabs.addEventListener('dblclick', handleCameraTabDblClick);
  // 鼠标滚轮横向滚动：向下 → 向右，向上 → 向左（列表溢出时才有内容可滚）
  camTabs.addEventListener('wheel', (ev) => {
    if (camTabs.scrollWidth <= camTabs.clientWidth) return;
    ev.preventDefault();
    let dx = ev.deltaY;
    if (ev.deltaMode === 1) dx *= 16;
    else if (ev.deltaMode === 2) dx *= camTabs.clientWidth;
    camTabs.scrollLeft += dx;
  }, { passive: false });
  refreshCameraTabs();
  // 模态操作 HUD：角度盘 + 读数，节点在第一次拖拽时按需建
  initModalHud();

  // 选项卡切换、停靠与分窗由 workspace.js 管理（initWorkspace 在 initUI 之前运行）。

  // 属性面板：动态渲染与事件绑定由 prop-panel.js 承担，内容随选中对象重建。

  document.getElementById('btn-play').addEventListener('click', togglePlay);
  document.getElementById('tl-speed').addEventListener('change', (ev) => { state.playSpeed = Math.max(0.1, parseFloat(ev.target.value) || 1); });
  document.getElementById('tl-time').addEventListener('input', (ev) => { state.time = (parseFloat(ev.target.value) || 0) * 1000; state.scrubbing = true; applyTimeChange(); drawTimelineLayers(); });
  document.getElementById('tl-time').addEventListener('change', () => { state.scrubbing = false; });
  document.getElementById('tl-loop').addEventListener('change', (ev) => { state.loop = ev.target.checked; updateLoopIndicator(); });
  tlInitLayerEvents();
  initTimelineTree();
  setEffectDragHandler(() => { refreshEffectPreview(); updateAnimationDuration(); setDirty(true); });   // 效果块拖动时刷新预览与总时长

  document.getElementById('file-import').addEventListener('change', (ev) => {
    const f = ev.target.files[0];
    if (!f) return;
    void loadFile(f);
    ev.target.value = '';
  });

  const tlCanvas = document.getElementById('timeline');
  let tlDrag = null; // { mode: 'scrub' | 'pan', lastX }
  tlCanvas.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 && ev.button !== 1) return;
    // 拖动时间轴时，之前聚焦的输入框应取消焦点而非保持/重新聚焦
    if (document.activeElement && document.activeElement !== document.body && document.activeElement.blur) {
      document.activeElement.blur();
    }
    ev.preventDefault();
    try { tlCanvas.setPointerCapture(ev.pointerId); } catch (_) { /* 合成事件没有活动指针，忽略 */ }
    // 效果块的拖动在 lane 画布（timeline-layers.js）上，标尺只负责 scrub/平移
    if (ev.button === 1) { // 中键：平移视图
      tlDrag = { mode: 'pan', lastX: ev.clientX };
    } else {
      tlDrag = { mode: 'scrub', lastX: ev.clientX };
      state.scrubbing = true;
      // 播放中拖动**不打断播放**：位置按缩放吸附跳格，音源跟着跳（仿 FL Studio 拖动跳播）；
      // 停止时拖动只挪播放头，不出声（见 objects/audio-playback.js）。
      state.time = Math.max(0, snapTimelineMs(timelineXToMs(ev.clientX)));
      updateTimeUI();
      markScrubTimeDirty();   // 重活交给主循环按帧做，指针事件只标脏
      drawTimeline();
    }
  });
  tlCanvas.addEventListener('pointermove', (ev) => {
    if (!tlDrag) return;
    if (tlDrag.mode === 'pan') {
      setTimelineViewStart(Math.max(0, timelineViewStart - (ev.clientX - tlDrag.lastX) / TL_PX_PER_MS));
    } else {
      // scrub：AE 式滞后自动平移（越界时视图单向跟着移、游标贴边缘；往回时若指针仍在视野外，视图不回缩）
      const r = scrubAutoPan(tlDrag, ev.clientX, tlCanvas.getBoundingClientRect(), timelineViewStart, state.time, TL_PX_PER_MS, 0);
      setTimelineViewStart(r.viewStart);
      // 吸附到当前缩放下的可见刻度：播放中拖动时音频按这个步长一格一格跳播（仿 FL Studio）
      state.time = Math.max(0, snapTimelineMs(r.time));
      updateTimeUI();
      markScrubTimeDirty();
    }
    tlDrag.lastX = ev.clientX;
    drawTimeline();
    // 变量输入框的回显与粒子重建都交给主循环（一帧一次），拖动时不再每次指针事件各做一遍
  });
  tlCanvas.addEventListener('pointerup', () => { tlDrag = null; state.scrubbing = false; });
  tlCanvas.addEventListener('pointerleave', () => { tlDrag = null; state.scrubbing = false; });
  tlCanvas.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    // 悬停上方标尺滚轮缩放：以指针位置为锚点，放大/缩小每毫秒像素
    const rect = tlCanvas.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const anchorMs = timelineViewStart + mx / TL_PX_PER_MS;
    const factor = ev.deltaY < 0 ? 1.2 : 1 / 1.2;
    setTLPxPerMs(TL_PX_PER_MS * factor);
    setTimelineViewStart(Math.max(0, anchorMs - mx / TL_PX_PER_MS));
    drawTimeline();
    drawTimelineLayers();
  }, { passive: false });

  updateTimeUI();
  rebuildPoints();
  refreshTimelineTree();
  // 栏宽恢复会改变视口尺寸：立即重设 renderer，避免首帧场景缺块
  resize();
  initTextureEditor();
}

export function clearAll() {
  pushUndo();
  clearObjectState();
  stopAudio();
  if (tlTreeState && tlTreeState.expanded) tlTreeState.expanded.clear();
  updateTimeUI(); rebuildPoints(); refreshTimelineTree();
  refreshCameraTabs();
}

// 侧边区域宽度 / 底部停靠栏高度由 workspace.js 管理。

export function resize() {
  const w = viewport.clientWidth, h = viewport.clientHeight;
  updateRenderScale();
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  drawTimeline();
}
window.addEventListener('resize', resize);
resize();

export let last = performance.now();

// 拖动播放头时的预算渲染状态：指针事件只标脏（markScrubTimeDirty），
// 重活（场景更新 + renderer.render）由主循环每帧至多做一次，超预算则跳下一帧（见 viewport/frame-budget.js）。
let scrubTimeDirty = false;
let scrubSkipNext = false;
/** 拖动播放头时调用：只标记「时间变了」，具体重建交给主循环按帧做，避免一次拖动做 N 遍。 */
export function markScrubTimeDirty() { scrubTimeDirty = true; }
const fpsFrameSamples = []; // 最近帧间隔采样

// 空闲帧跳过：播放暂停（也没在拖播放头）时，播放头不动、数据没变，逐粒子重算的结果与上一帧完全相同。
// lastRebuildMs 记「上一次真正重建用的时间」；pointsNeedRebuild() 记「有没有写入等着画出来」。
// 两者都没理由重建时，主循环跳过 rebuildPointsTime，但时间轴画布与 renderer.render 照旧走
// —— 所以画面不会停，只是不再每帧把同样的 5000 段重算一遍。
let lastRebuildMs = null;
const COMMON_REFRESH_RATES = [60, 75, 90, 120, 144, 160, 165, 180, 240, 360];

function snapToDisplayRefresh(rawFps, range = 2) {
  const rounded = Math.round(rawFps);
  for (const rate of COMMON_REFRESH_RATES) {
    if (Math.abs(rounded - rate) <= range) return rate;
  }
  return rounded;
}

export function animate(now) {
  const frameMs = now - last;
  const dt = Math.min(frameMs / 1000, 0.1);
  last = now;
  fpsFrameSamples.push(frameMs);
  if (fpsFrameSamples.length > 60) fpsFrameSamples.shift();

  const sorted = [...fpsFrameSamples].sort((a, b) => a - b);
  const middleFrame = Math.max(1, sorted[Math.max(0, Math.floor(sorted.length * 0.5))]);
  let fps = Math.round(1000 / middleFrame);

  const refresh = snapToDisplayRefresh(fps);
  const fpsEl = document.getElementById('fps-counter');
  if (fpsEl) fpsEl.textContent = refresh + 'FPS';

  // 相机过渡 / 时间轴脉冲动画期间场景在动，别走空闲跳过。
  if (camTransition || planePulse) lastRebuildMs = null;

  if (camTransition) {
    const t = Math.min(1, (now - camTransition.t0) / camTransition.dur);
    const e = easeInOut(t);
    const dir = slerp(camTransition.startDir, camTransition.endDir, e);
    camera.position.copy(camTransition.target).addScaledVector(dir, camTransition.dist);
    camera.up.lerpVectors(camTransition.startUp, camTransition.endUp, e).normalize();
    camera.lookAt(camTransition.target);
    if (t >= 1) setCamTransition(null);
    controls.update();
  }

  if (planePulse) {
    const t = (now - planePulse.t0) / planePulse.dur;
    if (t >= 1) {
      restoreAxisColors();
      setPlanePulse(null);
    } else {
      setAxisGlow(planePulse.axes, Math.sin(Math.PI * t) * 0.85);
    }
  }

  // —— 拖动播放头时的预算渲染 ——
  // 指针事件只写 state.time 并标脏（markScrubTimeDirty）：场景更新与 renderer.render 在这里
  // 每帧至多一次；上一次场景耗时超预算就跳过一次，把主线程让给指针/标尺，下一帧再画最新时刻。
  const scrubbing = state.scrubbing;
  const skipScene = scrubbing && scrubSkipNext;
  scrubSkipNext = false;
  const sceneT0 = performance.now();

  if (!skipScene) {
    // 有没有「时间变了」的理由要重建粒子缓冲。播放暂停 + 不在拖播放头 + 没有待画的写入时，
    // 这一帧算出来的会与上一帧逐字节相同（见 viewport/render.js 的空闲帧跳过注释），直接跳过。
    const timeChanged = state.time !== lastRebuildMs;
    const busy = state.playing || state.scrubbing || camTransition || planePulse;
    const needBuild = busy || timeChanged || pointsNeedRebuild();
    if (state.playing && !state.scrubbing) {
      // 拖动播放头期间由指针决定位置（播放器不抢着往前推），松手后从这里继续播
      state.time += dt * 1000 * state.playSpeed;
      const mx = maxMs();
      if (state.time >= mx && mx > 0) {
        if (state.loop) { state.time = 0; }
        else { state.time = mx; state.playing = false; syncPlayButton(); }
      }
      updateTimeUI();
      rebuildPointsTime(false);
    } else if (scrubbing && scrubTimeDirty) {
      // 拖动中：一帧只重建一次（一个渲染帧里指针可能来好几个事件），走时间轴轻量路径不重建索引
      scrubTimeDirty = false;
      rebuildPointsTime(false);
    } else if (needBuild) {
      rebuildPointsTime(false);
    } else {
      // 跳过重建：属性内容与上一帧相同，只把「已画」这一状态确认下去
      markPointsDrawn();
    }
    lastRebuildMs = state.time;
    // 只有动画贴图粒子需要每帧按真实时间推进 UV 帧：轻量更新（只改 sx/sy），
    // 避免对数十万粒子每帧完整 rebuildPoints 造成卡顿。
    updateAnimatedUV();
    // 效果预览每帧刷新：内部按「层数据 + 取整时刻」命中缓存，播放头没跨过 50ms 就不会重新解析
    refreshEffectPreview();
    controls.update();
    updateGizmoFrame();
    // 模态角度盘每帧按相机距离缩放（屏幕尺寸恒定），必须在相机更新之后
    updateAngleDialFrame();
    // 切到某摄像机时：视口相机跟随该摄像机在当前 time 的关键帧姿态（运镜预览）
    if (state.activeCamera && state.activeCamera !== DEFAULT_CAMERA_ID) {
      applyCameraPose(state.activeCamera, state.time);
    }
    pointsMaterial.uniforms.uTime.value = performance.now() / 1000;
    selectedMaterial.uniforms.uTime.value = pointsMaterial.uniforms.uTime.value;
    // 预览材质有自己的 uniforms：时间（flipbook 帧推进用）要同步过去
    previewNormalMaterial.uniforms.uTime.value = pointsMaterial.uniforms.uTime.value;
    previewAdditiveMaterial.uniforms.uTime.value = pointsMaterial.uniforms.uTime.value;
    // 摄像机可视化：每帧按当前 time 求姿态并更新线框（位置/朝向/视锥张角/高亮）
    updateCameraWidgets(state.time);
    renderer.render(scene, camera);
    drawAxisGizmo();
    // 选中粒子/函数对象/组变化时，贴图编辑器自动切换到其贴图（内部按目标去重）
    syncTextureSelection();
    // 选中对象变化时函数对象面板跟着换内容（内部只比一个 id，没换就不动 DOM）
    // UV 动画预览：贴图 tab 激活且当前为动画模式时，逐帧刷新 overlay 让 UV 预览框跟随动画帧移动
    if (texAnimOverlayActive()) {
      updateTexOverlay();
    }
    // 拖动时量一下这次场景的开销：超预算就置位，下次跳一帧（见 viewport/frame-budget.js）
    if (scrubbing && overSceneBudget(performance.now() - sceneT0, sceneBudgetMs(refresh))) {
      scrubSkipNext = true;
    }
  }

  // 标尺、图层区与音频每帧照走（都很便宜）：画面可以少更新一两帧，播放头与声音必须跟手
  if (scrubbing) updateTimeUI();
  drawTimeline();
  drawTimelineLayers();
  void updateAudioPlayback();

  // 调度下一帧：渲染器卡顿（帧耗时超上限）时改用 setTimeout(0) 让出主线程给 DOM 事件，
  // 避免持续满载导致浏览器弹出「网页未响应」、输入/点击等交互被拖垮。
  if (frameMs > 50) {
    setTimeout(() => requestAnimationFrame(animate), 0);
  } else {
    requestAnimationFrame(animate);
  }
}

initWorkspace({
  effects: refreshEffectPanel, assets: refreshAssetPanel, timeline: drawTimelineLayers,
  texEditor: refreshTexturePanel, uv: () => { refreshUVPanel(); renderTexCanvas(); }, guide: refreshGuidePanel,
});
initUI();
void initTitleBar();
updateTopbarTitle();
if (!state.hasProject) showWelcome();
// 首次使用的分步引导（当前已停用，见 state/features.js，调用保留以便恢复）
maybeAutoStartTour();
requestAnimationFrame(animate);

window.addEventListener('beforeunload', (ev) => {
  if (state.dirty) {
    ev.preventDefault();
  }
});

// Tauri 桌面端原生关窗不触发 beforeunload，交给桥接层做同样的未保存拦截。
void installCloseGuard(() => confirmDiscardChanges(t('common.close')));

// 开发期调试桥（仅 dev 构建）：走查脚本需要读到应用自己的模块实例；Vite 改动文件后会改模块 URL，脚本自己 import 会拿到第二份实例（两份状态、两份监听）。
// 由此动态 import，URL 由 Vite 自己重写，拿到的必是应用那份；生产构建此段被剔除，不暴露内部模块。
if (import.meta.env && import.meta.env.DEV && typeof window !== 'undefined') {
  void Promise.all([
    import('./state/constants.js'),
    import('./viewport/scene.js'),
    import('./viewport/interaction.js'),
    import('./viewport/gizmo.js'),
    import('./ui/prop-panel.js'),
    import('./state/undo.js'),
  ]).then(([constants, sceneMod, inter, gizmo, pp, undoMod]) => {
    window.__pe = {
      state: constants.state, scene: sceneMod, inter, gizmo, pp, undo: undoMod,
      // 走查与调试用同一套入口：插入模板后立刻能看到预览点
      effects: {
        insertTemplate: (id, opts) => {
          const r = insertEffectFromTemplate(state.effects, id, { ...opts, textures: state.textures });
          if (r.effect?.layers.some(layer => layer.uv?.texture)) { sceneMod.rebuildAtlas(); refreshTexturePanel(); }
          if (r.ok) { selectEffect(state, r.effect.id); refreshEffectPreview(); updateAnimationDuration(); setDirty(true); }
          return r;
        },
        select: (id) => { selectEffect(state, id); return refreshEffectPreview(); },
        active: () => activeEffect(state),
        list: () => state.effects,
        // 走查用：块在 lane 画布上的位置（与 timeline-layers 的 effectLaneHitAt 共用 effectLaneRect 公式）
        blockRect: (id) => {
          const fx = (state.effects || []).find(e => e && e.id === id);
          const canvas = document.getElementById('tl-layers-canvas');
          if (!fx || !canvas) return null;
          const rect = canvas.getBoundingClientRect();
          const idx = (state.effects || []).indexOf(fx);
          const rowY = idx * TL_TREE_ROW_H - ((document.getElementById('tl-tree') || {}).scrollTop || 0);
          const r = effectLaneRect(fx, timelineViewStart, TL_PX_PER_MS, rowY, TL_TREE_ROW_H);
          return { left: rect.left + r.x0, top: rect.top + r.y0, width: r.x1 - r.x0, height: r.y1 - r.y0 };
        },
        timelineHit: (clientX, clientY) => {
          const canvas = document.getElementById('tl-layers-canvas');
          const rect = canvas.getBoundingClientRect();
          const px = clientX - rect.left;
          const py = clientY - rect.top;
          const scroll = ((document.getElementById('tl-tree') || {}).scrollTop || 0);
          for (const fx of (state.effects || [])) {
            const idx = (state.effects || []).indexOf(fx);
            const rowY = idx * TL_TREE_ROW_H - scroll;
            const mode = hitEffectLane(fx, px, py, timelineViewStart, TL_PX_PER_MS, rowY, TL_TREE_ROW_H);
            if (mode) return { mode: mode === 'stretch' ? 'stretch' : 'move', id: fx.id };
          }
          return null;
        },
        timelineView: () => ({ viewStart: timelineViewStart, pxPerMs: TL_PX_PER_MS, w: (document.getElementById('tl-layers-canvas') || {}).clientWidth, h: (document.getElementById('tl-layers-canvas') || {}).clientHeight }),
        // 效果包（.pdpack）走查入口：打包 → 验签 / 篡改 → 导入回来，全在页面内完成（不弹文件框）
        packBuild: async () => {
          const fx = activeEffect(state);
          if (!fx) return { ok: false, error: 'no-effect' };
          const built = await buildEffectPack({ effect: fx, textures: state.textures, key: state.key });
          if (!built.ok) return { ok: false, error: built.error };
          const parsed = await parseEffectPack(built.bytes);
          return { ok: true, len: built.bytes.length, entries: built.entries, verify: parsed.verify, name: parsed.effect.name };
        },
        packTamper: async () => {
          const fx = activeEffect(state);
          const built = await buildEffectPack({ effect: fx, textures: state.textures, key: state.key });
          const tampered = await parseEffectPack(_tamperEffectJson(built.bytes));
          return { verify: tampered.verify };
        },
        packImportRoundtrip: async () => {
          const fx = activeEffect(state);
          const before = state.effects.length;
          const built = await buildEffectPack({ effect: fx, textures: state.textures, key: state.key });
          if (!built.ok) return { ok: false, error: built.error };
          const r = await importEffectPack(state, built.bytes);
          return { ok: r.ok, added: state.effects.length - before, id: r.effect && r.effect.id, name: r.effect && r.effect.name, verify: r.verify, merged: r.merged, renamed: r.renamed };
        },
        // 走查用：导出当前效果并在页面内解码核对（不弹文件框），证明产物确实带上了贴图与混合字段。
        exportSummary: async () => {
          try {
            const fx = activeEffect(state);
            if (!fx) return { ok: false, error: 'no-effect' };
            const mod = await import('./effects/effect-export.js');
            const bytes = await mod.exportEffectAsPdrawc(fx, { key: state.key, textures: state.textures });
            // 只负责产出字节：解码交给调用方（走查页面自己 import pdrawc 解码）
            return { ok: true, len: bytes.length, magic: String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]), version: bytes[4] };
          } catch (e) {
            return { ok: false, error: String((e && e.message) || e) };
          }
        },
      },
      preview: {
        refresh: () => refreshEffectPreview(),
        count: () => {
          const r = refreshEffectPreview();
          return r ? r.count : 0;
        },
        errors: () => { const r = refreshEffectPreview(); return r ? r.errors : []; },
      },
    };
  }).catch((e) => { console.warn('[dev-bridge] 调试桥挂载失败', e); });
}

// 拖拽文件到窗口即可打开
(function setupDragDrop() {
  window.addEventListener('dragover', (ev) => { ev.preventDefault(); });
  window.addEventListener('drop', async (ev) => {
    ev.preventDefault();
    const file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
    if (!file) return;
    if ((await confirmDiscardChanges(t('common.open'))) === 'cancel') return;
    void loadFile(file);
  });
})();
