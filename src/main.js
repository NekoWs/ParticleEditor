// UI 初始化与主循环：绑定菜单/工具栏/面板/时间轴事件，跑渲染主循环，处理工作区缩放、
// 文件拖放打开与关页未保存提示。本文件最后加载，可直接调用前面脚本定义的全局函数。

import * as THREE from 'three/webgpu';
import { t, tf, applyI18nDom, setLanguage } from './i18n/i18n.js';
import { setTheme, getTheme, applyThemeDom } from './ui/theme.js';
import { hasCoarsePointer } from './app/device.js';
import { state, FUNCTION_PRESETS, updateTopbarTitle, clearObjectState, setDirty } from './state/constants.js';
import { setShiftHeld, setCtrlHeld } from './viewport/input-state.js';
import { showAboutModal, modalAlert } from './ui/ui.js';
import { easeInOut } from './script/easing.js';
import { openEasingEditor, easingCurveSVG } from './ui/easing-editor.js';
import { customSelect, refreshCustomSelect } from './ui/select.js';
import { viewport, renderer, camera, controls, scene, camTransition, setCamTransition, planePulse, setPlanePulse, updateRenderScale, applySceneTheme, setColorPointMarkers, setEffectPickPoints, setColorPointPickEntries, setShaderTime, initRenderer } from './viewport/scene.js';
import { rebuildPoints, rebuildPointsTime, maxMs, invalidateMaxMsCache, updateAnimatedUV, updateCameraWidgets } from './objects/animation.js';
import { pushUndo, undo, redo } from './state/undo.js';
import { deleteSelected, selectAll } from './viewport/interaction.js';
import { createGroup } from './ui/object-tree.js';
import { createFunctionObject } from './objects/generators.js';
import { drawTimeline, updateLoopIndicator, TL_PX_PER_MS, setTLPxPerMs, timelineViewStart, setTimelineViewStart, scrubAutoPan, timelineXToMs, refreshFunctionPanel, refreshPropPanel } from './ui/fx-panel.js';
import { drawTimelineLayers, tlInitLayerEvents, setEffectDragHandler } from './ui/timeline-layers.js';
import { initTimelineTree, refreshTimelineTree, syncVarInputs, tlTreeState, TL_TREE_ROW_H } from './ui/timeline-tree.js';
import { initTextureEditor, syncTextureSelection, updateTexOverlay, texAnimOverlayActive, refreshTexturePanel, refreshTexList } from './ui/texture-editor.js';
import { initTooltip } from './ui/tooltip.js';
import { initMobileUI } from './ui/mobile.js';
import { initRowScale } from './ui/row-scale.js';
import { initImportMenu } from './ui/import-image.js';
import { initAudioImportMenu } from './ui/audio-tool.js';
import { showWelcome } from './ui/welcome.js';
import { initWorkspace } from './ui/workspace.js';
import { initTitleBar } from './app/titlebar.js';
import { initGuide, maybeAutoStartTour } from './ui/guide.js';
import { initModalHud } from './ui/hud-dom.js';
import { initToolList, refreshToolButton, toolDef } from './viewport/tool-list.js';
import { refreshAssetPanel } from './ui/asset-panel.js';
import { initEffectPanel, refreshEffectPanel, setEffectPanelChangeHandler, setEffectPanelPackHandlers } from './ui/effect-panel.js';
import { buildEffectPack, parseEffectPack, importEffectPack, _tamperEffectJson } from './effects/effect-pack.js';
import { updateAngleDialFrame } from './viewport/angle-dial.js';
import { setPreviewGrouped, clearPreview, NEAR_FADE_RANGE } from './viewport/render.js';
import { previewEffectGroupedCached, PREVIEW_LAYER_CAP } from './effects/effect-preview.js';
import { createGpuEmitterPreview, setGpuPreviewCamFade } from './effects/gpu-emitter-preview.js';
import { createGpuScriptPreview } from './effects/gpu-script-preview.js';
import { readGpuPickData } from './effects/gpu-pick.js';
import { flatEmitterOf } from './effects/effect-export.js';
import { compileEmitter } from './script/emit-compile.js';
import { insertEffectFromTemplate, activeEffect, selectEffect } from './effects/effect-actions.js';
import { effectLaneRect, hitEffectLane } from './effects/timeline-effects.js';
import { newFile, openFile, saveFile, saveFileAs, exportAnimation, exportEffectPackFile, importEffectPackFile, loadFile, confirmDiscardChanges, ensureProjectKey, exportLibraryFile, importLibraryFile } from './project/io.js';
import { drawAxisGizmo, slerp } from './viewport/axis-gizmo.js';
import { updateGizmo, updateGizmoFrame, restoreAxisColors, setAxisGlow } from './viewport/gizmo.js';
import { getCamera, DEFAULT_CAMERA_ID } from './state/constants.js';
import { lockCamera, unlockCamera, applyCameraPose } from './objects/cameras.js';
import { updateAudioPlayback, stopAudio } from './objects/audio-playback.js';

// 时间轴数值变化后的统一刷新（拖动播放头等好几处都走这里，避免漏刷）。
export function applyTimeChange() {
  updateTimeUI();
  rebuildPoints(false);
  syncVarInputs();
  refreshEffectPreview();
}

// 动画总时长（#tl-max 标签）刷新：效果/对象结构变化后调用一次。
// 播放/拖动期间不调：maxMs 有缓存，每帧失效会让「播放时复用缓存」落空（见 animation-eval）。
export function updateAnimationDuration() {
  invalidateMaxMsCache();
  const el = document.getElementById('tl-max');
  if (el) el.textContent = (maxMs() / 1000).toFixed(3);
}

// 效果预览：与导出用同一套代码，按混合模式分普通/加法两组缓冲各画一个 InstancedMesh；无效果时清空，不留残影。
// 全部效果一起预览（游戏里本就共存）；缓存按「层数据+取整时刻+效果」命中，每帧调用不重跑解析。
// WebGPU 后端上发射器层走 GPU compute 预览（零回读）；手写脚本层与 WebGL 回退走 VM。
const gpuPreviewEntries = new Map();   // 'fxId:layerIndex' → { layerKey, preview, fxId }
const gpuPreviewGroup = new THREE.Group();
gpuPreviewGroup.name = 'gpuEffectPreviews';
scene.add(gpuPreviewGroup);
const gpuScriptNoticeShown = new Set();   // 每层每原因只报一次「回退 CPU 预览」

// GPU 预览粒子的点选数据（P3 拾取）：预览刷新后节流回读一次，与 CPU 拾取点合并。
// 回读是异步的，代次校验丢弃过期结果；回读失败保留 CPU 基线数据，不阻塞点选。
let gpuPickTimer = null;
let gpuPickGen = 0;
const gpuPickCpu = { pos: null, ids: null, count: 0 };
function scheduleGpuPickRefresh() {
  if (gpuPickTimer) clearTimeout(gpuPickTimer);
  gpuPickTimer = setTimeout(() => {
    gpuPickTimer = null;
    void refreshGpuPickData();
  }, 250);
}
async function refreshGpuPickData() {
  const gen = ++gpuPickGen;
  const entries = [];
  for (const ent of gpuPreviewEntries.values()) {
    if (ent && ent.preview && ent.preview.mesh && ent.preview.mesh.visible) {
      entries.push({ preview: ent.preview, fxId: ent.fxId });
    }
  }
  let gpu;
  try {
    gpu = await readGpuPickData(renderer, entries);
  } catch (e) {
    console.warn('GPU 拾取回读失败', e);
    return;
  }
  if (gen !== gpuPickGen) return;   // 期间预览又刷新过，丢掉过期结果
  const cpu = gpuPickCpu;
  const count = cpu.count + gpu.count;
  const pos = new Float32Array(count * 3);
  const ids = new Array(count).fill(null);
  if (cpu.count > 0 && cpu.pos) {
    pos.set(cpu.pos.subarray(0, cpu.count * 3), 0);
    for (let i = 0; i < cpu.count; i++) ids[i] = cpu.ids[i];
  }
  pos.set(gpu.positions, cpu.count * 3);
  for (let i = 0; i < gpu.count; i++) ids[cpu.count + i] = gpu.ids[i];
  setEffectPickPoints(pos, ids);
}

function gpuLayerKey(fx, layer) {
  return JSON.stringify([fx.id, fx.start, fx.duration, fx.center, fx.tracks, layer]);
}
function gpuEmitterRaw(fx, layer) {
  const flat = flatEmitterOf(layer, fx);
  return { ...flat, duration: Number(fx.duration) > 0 ? Number(fx.duration) : 0 };
}
function gpuEmitterBehaviors(layer) {
  return (layer.behaviors || []).filter(b => b && b.on !== false);
}
function gpuEmitterOpts(fx, layer) {
  return {
    tracks: layer.tracks || {},
    colorPoints: layer.colorPoints || [],
    rot: layer.rot || [0, 0, 0],
    offset: layer.offset || [0, 0, 0],
    centerTracks: (fx && fx.tracks) || {},
    centerBase: (fx && fx.center) || [0, 0, 0],
  };
}
// 建/复用 GPU 预览条目；层数据（layerKey）变了先销毁重建。
// 返回 null 表示 setup（首次 GPU 建图）失败：实例已销毁，调用方回退 VM 并明示一次。
function ensureGpuEntry(key, layerKey, preview, noticeKey) {
  let ent = gpuPreviewEntries.get(key);
  if (ent && ent.layerKey !== layerKey) {
    ent.preview.dispose();
    gpuPreviewEntries.delete(key);
    ent = null;
  }
  if (!ent) {
    try {
      preview.setup(renderer);
    } catch (e) {
      preview.dispose();
      if (!gpuScriptNoticeShown.has(noticeKey)) {
        gpuScriptNoticeShown.add(noticeKey);
        console.warn('GPU 预览建图失败，回退 CPU：', e);
      }
      return null;
    }
    preview.mesh.visible = true;
    gpuPreviewGroup.add(/** @type {THREE.Object3D} */ (preview.mesh));
    ent = { layerKey, preview, fxId: key.split(':')[0] };
    gpuPreviewEntries.set(key, ent);
  }
  return ent;
}

// 取/建一个发射器层的 GPU 预览；编译失败/GPU 建图失败如实返回错误，调用方回退 VM 并明示
function gpuLayerResult(fx, li, layer, local) {
  const key = fx.id + ':' + li;
  const layerKey = gpuLayerKey(fx, layer);
  if (!gpuPreviewEntries.has(key)) {
    const raw = gpuEmitterRaw(fx, layer);
    const behaviors = gpuEmitterBehaviors(layer);
    const opts = gpuEmitterOpts(fx, layer);
    const built = compileEmitter(raw, behaviors, opts);
    if (!built || !built.ok || !built.source) {
      return { error: (layer.name || '层') + '：' + ((built && built.reason) || '发射器编译失败') };
    }
    const preview = createGpuEmitterPreview(
      raw, behaviors, opts,
      layer.blend === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending,
    );
    if (!ensureGpuEntry(key, layerKey, preview, 'e:' + key)) return { cpu: true };
  }
  const ent = gpuPreviewEntries.get(key);
  ent.preview.mesh.visible = true;
  try {
    ent.preview.advance(renderer, local);
  } catch (e) {
    ent.preview.dispose();
    gpuPreviewEntries.delete(key);
    console.warn('GPU 预览推进失败，回退 CPU：', e);
    return { cpu: true };
  }
  return { n: ent.preview.n };
}

// 脚本层：全 GPU 可编译则走 GPU 预览，否则回退 VM（每层每原因只报一次）
function gpuScriptResult(fx, li, layer, local) {
  const key = fx.id + ':' + li;
  const layerKey = gpuLayerKey(fx, layer);
  if (!gpuPreviewEntries.has(key)) {
    const preview = createGpuScriptPreview(String(layer.source || ''), {
      cap: PREVIEW_LAYER_CAP,
      blending: layer.blend === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    if (preview.mode !== 'gpu') {
      const reason = preview.reason || '';
      const noticeKey = key + '|' + reason;
      if (!gpuScriptNoticeShown.has(noticeKey)) {
        gpuScriptNoticeShown.add(noticeKey);
        return { error: (layer.name || '层') + '：GPU 路径不可用（' + reason + '），已回退 CPU 预览' };
      }
      return { cpu: true };
    }
    if (!ensureGpuEntry(key, layerKey, preview, 's:' + key)) return { cpu: true };
  }
  const ent = gpuPreviewEntries.get(key);
  ent.preview.mesh.visible = true;
  try {
    ent.preview.advance(renderer, local);
  } catch (e) {
    ent.preview.dispose();
    gpuPreviewEntries.delete(key);
    console.warn('GPU 脚本预览推进失败，回退 CPU：', e);
    return { cpu: true };
  }
  return { n: ent.preview.n };
}

export function refreshEffectPreview() {
  const groups = {
    normal: { positions: null, colors: null, sizes: null, quats: null, count: 0 },
    additive: { positions: null, colors: null, sizes: null, quats: null, count: 0 },
  };
  const errors = [];
  const cps = [];
  const cpsPick = [];
  const pickChunks = { normal: [], additive: [] };   // 视口点选用：每个效果的点段与所属效果 id
  let total = 0;
  let layers = 0;
  let gpuRendered = false;
  const gpuBackend = (() => {
    const backend = /** @type {any} */ (renderer && renderer.backend);
    const r = /** @type {any} */ (renderer);
    // 未初始化的渲染器走 VM：compute 在 init 前只会排队，预览路径不能依赖它
    // （注意是 `initialized` 不是 `isInitialized`——写错会静默关掉整个 GPU 路径）
    return !!(backend && backend.isWebGPUBackend && r && r.initialized);
  })();
  const consumeCpu = (r, fx, countLayers) => {
    if (!r || r.gated) return;
    for (const bucket of ['normal', 'additive']) {
      const src = r[bucket];
      if (!src || src.count <= 0) continue;
      const start = groups[bucket].count;
      groups[bucket] = concatPreviewGroup(groups[bucket], src);
      pickChunks[bucket].push({ id: fx.id, start, count: src.count });
    }
    errors.push(...(r.errors || []));
    if (countLayers) layers += r.layers || 0;
    total += r.count || 0;
  };
  const seenFx = new Set();
  for (const fx of state.effects || []) {
    if (!fx || !Array.isArray(fx.layers)) continue;
    seenFx.add(fx.id);
    const local = state.time - (Number(fx.start) || 0);
    const gated = local < 0 || (Number(fx.duration) > 0 && local > Number(fx.duration));

    // 场景上色点标记：跟随效果层数据（点是效果局部坐标 → 提前平移到各自效果中心）
    const center = Array.isArray(fx.center) ? fx.center : [0, 0, 0];
    for (let li = 0; li < fx.layers.length; li++) {
      const layer = fx.layers[li];
      if (!layer || layer.enabled === false || !Array.isArray(layer.colorPoints)) continue;
      for (let ci = 0; ci < layer.colorPoints.length; ci++) {
        const cp = layer.colorPoints[ci];
        const world = [cp.pos[0] + center[0], cp.pos[1] + center[1], cp.pos[2] + center[2]];
        cps.push({ ...cp, pos: world });
        cpsPick.push({ effectId: fx.id, layerIndex: li, cpIndex: ci, world, pos: cp.pos });
      }
    }

    if (gpuBackend) {
      // 发射器层（除 mesh）走 GPU；全 GPU 可编译的脚本层走 GPU；其余（mesh 报错/不可编译脚本）留 CPU
      const cpuLayers = [];
      for (let li = 0; li < fx.layers.length; li++) {
        const layer = fx.layers[li];
        if (!layer || layer.enabled === false) continue;
        layers++;
        const isMesh = !!(layer.placement && layer.placement.type === 'mesh');
        if (layer.kind === 'emitter' && !isMesh) {
          if (gated) {
            const ent = gpuPreviewEntries.get(fx.id + ':' + li);
            if (ent) ent.preview.mesh.visible = false;
            continue;
          }
          const r = gpuLayerResult(fx, li, layer, local);
          if (r.error) errors.push(r.error);
          else if (r.cpu) cpuLayers.push(layer);
          else { total += r.n; gpuRendered = true; }
        } else if (layer.kind === 'script' && !gated) {
          const r = gpuScriptResult(fx, li, layer, local);
          if (r.error) errors.push(r.error);
          else if (r.cpu) cpuLayers.push(layer);
          else { total += r.n; gpuRendered = true; }
        } else {
          if (layer.kind === 'script') {
            const ent = gpuPreviewEntries.get(fx.id + ':' + li);
            if (ent) ent.preview.mesh.visible = false;
          }
          cpuLayers.push(layer);
        }
      }
      if (cpuLayers.length > 0) {
        consumeCpu(previewEffectGroupedCached({ ...fx, layers: cpuLayers }, state.time), fx, false);
      }
    } else {
      // WebGL 回退：整效果走 VM（GPU 预览实例全部退场）
      for (const key of [...gpuPreviewEntries.keys()]) {
        if (gpuPreviewEntries.get(key).fxId === fx.id) {
          gpuPreviewEntries.get(key).preview.dispose();
          gpuPreviewEntries.delete(key);
        }
      }
      consumeCpu(previewEffectGroupedCached(fx, state.time), fx, true);
    }
  }
  // 效果被删后清掉残留的 GPU 预览实例
  for (const key of [...gpuPreviewEntries.keys()]) {
    const ent = gpuPreviewEntries.get(key);
    if (!seenFx.has(ent.fxId)) {
      ent.preview.dispose();
      gpuPreviewEntries.delete(key);
    }
  }
  setGpuPreviewCamFade(gpuRendered ? NEAR_FADE_RANGE : [0, 0]);
  if (total === 0) clearPreview();
  else setPreviewGrouped(groups);
  setColorPointMarkers(cps, [0, 0, 0]);
  // 点选数据：普通组在前、加法组在后（与两个 mesh 的绘制顺序一致），逐点记录所属效果。
  // CPU 点先落位（基线）；GPU 预览粒子的点由节流回读合并（见 refreshGpuPickData）。
  {
    let cpuCount = 0;
    for (const bucket of ['normal', 'additive']) {
      for (const ch of pickChunks[bucket]) cpuCount += ch.count;
    }
    const pos = new Float32Array(cpuCount * 3);
    const ids = new Array(cpuCount).fill(null);
    let off = 0;
    for (const bucket of ['normal', 'additive']) {
      for (const ch of pickChunks[bucket]) {
        const src = groups[bucket].positions.subarray(ch.start * 3, (ch.start + ch.count) * 3);
        pos.set(src, off * 3);
        for (let i = 0; i < ch.count; i++) ids[off + i] = ch.id;
        off += ch.count;
      }
    }
    gpuPickCpu.pos = pos;
    gpuPickCpu.ids = ids;
    gpuPickCpu.count = cpuCount;
    setEffectPickPoints(pos, ids);
    setColorPointPickEntries(cpsPick);
    if (gpuBackend && gpuPreviewEntries.size > 0) scheduleGpuPickRefresh();
  }
  return { count: total, errors, layers, normal: groups.normal, additive: groups.additive };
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
  return { positions, colors, sizes, quats, count: n0 + n1 };
}

export function updateTimeUI() {
  const timeEl = document.getElementById('tl-time');
  const s = (Math.round(state.time) / 1000).toFixed(3);
  timeEl.value = s;
  timeEl.size = Math.max(1, s.length);
  document.getElementById('tl-max').textContent = (maxMs() / 1000).toFixed(3);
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
      syncVarInputs();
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

// 重建函数对象预设下拉（语言切换后重新取标签）
export function refreshFxPresetOptions() {
  const sel = document.getElementById('fx-preset-add');
  if (!sel) return;
  sel.innerHTML = '';
  for (const id in FUNCTION_PRESETS) {
    const o = document.createElement('option'); o.value = id; o.textContent = t('fx.preset.' + id);
    sel.appendChild(o);
  }
  sel.value = 'blank';
  refreshCustomSelect(sel);
}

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
    refreshFxPresetOptions();
    refreshFunctionPanel();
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
      void import('./ui/asset-panel.js').then(mod => mod.refreshAssetPanel()).catch(() => {});
    });
  });
  document.getElementById('btn-clear').addEventListener('click', () => { closeMenus(); clearAll(); });
  document.getElementById('btn-undo').addEventListener('click', () => { closeMenus(); undo(); });
  document.getElementById('btn-redo').addEventListener('click', () => { closeMenus(); redo(); });
  document.getElementById('btn-selall').addEventListener('click', () => { closeMenus(); selectAll(); });
  document.getElementById('btn-delete-selected').addEventListener('click', () => { closeMenus(); deleteSelected(); });
  document.getElementById('btn-group').addEventListener('click', () => { closeMenus(); createGroup(); });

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

  const fxPresetSel = document.getElementById('fx-preset-add');
  refreshFxPresetOptions();
  customSelect(fxPresetSel);
  document.getElementById('btn-fx-preset-add').addEventListener('click', () => {
    if (fxPresetSel.value) createFunctionObject(fxPresetSel.value);
  });
  refreshFunctionPanel();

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
    state.fileHandle = null;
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
      if (state.playing) { state.playing = false; syncPlayButton(); }
      state.time = Math.max(0, timelineXToMs(ev.clientX));
      applyTimeChange();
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
      state.time = r.time;
      updateTimeUI();
    }
    tlDrag.lastX = ev.clientX;
    drawTimeline();
    // scrub 时变量输入框回显当前播放头插值
    if (tlDrag.mode === 'scrub') { rebuildPoints(false); syncVarInputs(); }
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
  updateTimeUI(); rebuildPoints(); refreshTimelineTree(); refreshFunctionPanel();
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
const fpsFrameSamples = []; // 最近帧间隔采样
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

  if (state.playing) {
    state.time += dt * 1000 * state.playSpeed;
    const mx = maxMs();
    if (state.time >= mx && mx > 0) {
      if (state.loop) { state.time = 0; }
      else { state.time = mx; state.playing = false; syncPlayButton(); }
    }
    updateTimeUI();
    rebuildPointsTime(false);
    syncVarInputs();
  }
  // 只有动画贴图粒子需要每帧按真实时间推进 UV 帧：轻量更新（只改 sx/sy），
  // 避免对数十万粒子每帧完整 rebuildPoints 造成卡顿。
  updateAnimatedUV();
  // 效果预览每帧刷新：内部按「层数据 + 取整时刻」命中缓存，播放头没跨过 50ms 就不会重新解析
  refreshEffectPreview();
  // 标尺与图层区每帧重绘（播放头推进、粒子增删/拖拽都依赖；canvas 开销可忽略）
  drawTimeline();
  drawTimelineLayers();
  // 音频资产：播放头驱动的播放/暂停与变速 scrub（内部按状态去重，开销可忽略）
  void updateAudioPlayback();
  controls.update();
  updateGizmoFrame();
  // 模态角度盘每帧按相机距离缩放（屏幕尺寸恒定），必须在相机更新之后
  updateAngleDialFrame();
  // 切到某摄像机时：视口相机跟随该摄像机在当前 time 的关键帧姿态（运镜预览）
  if (state.activeCamera && state.activeCamera !== DEFAULT_CAMERA_ID) {
    applyCameraPose(state.activeCamera, state.time);
  }
  // 全局着色器时间（flipbook 帧推进）：共享 uniform，主/选中/预览材质一份节点一起更新
  setShaderTime(performance.now() / 1000);
  // 摄像机可视化：每帧按当前 time 求姿态并更新线框（位置/朝向/视锥张角/高亮）
  updateCameraWidgets(state.time);
  renderer.render(scene, camera);
  drawAxisGizmo();
  // 选中粒子/函数对象/组变化时，贴图编辑器自动切换到其贴图（内部按目标去重）
  syncTextureSelection();
  // UV 动画预览：贴图 tab 激活且当前为动画模式时，逐帧刷新 overlay 让 UV 预览框跟随动画帧移动
  if (texAnimOverlayActive()) {
    updateTexOverlay();
  }

  // 调度下一帧：渲染器卡顿（帧耗时超上限）时改用 setTimeout(0) 让出主线程给 DOM 事件，
  // 避免持续满载导致浏览器弹出「网页未响应」、输入/点击等交互被拖垮。
  if (frameMs > 50) {
    setTimeout(() => requestAnimationFrame(animate), 0);
  } else {
    requestAnimationFrame(animate);
  }
}

initWorkspace();
initUI();
void initTitleBar();
updateTopbarTitle();
if (!state.hasProject) showWelcome();
// 首次使用的分步引导（当前已停用，见 state/features.js，调用保留以便恢复）
maybeAutoStartTour();
// WebGPURenderer 首次渲染前必须 init()（后端异步建设备/上下文）；失败（无 GPU 等）时仍进循环，
// renderer 每次 render 会再尝试/报错，由 fps 计数器可见，不阻塞编辑 UI。
void (async () => {
  try { await initRenderer(); } catch (e) { console.error('渲染器初始化失败', e); }
  requestAnimationFrame(animate);
})();

window.addEventListener('beforeunload', (ev) => {
  if (state.dirty) {
    ev.preventDefault();
    ev.preventDefault();
  }
});

// Tauri 桌面端原生关窗不触发 beforeunload，交给桥接层做同样的未保存拦截。
import('./app/tauri-bridge.js').then(m => m.installCloseGuard()).catch(() => {});

// 开发期调试桥（仅 dev 构建）：走查脚本需要读到应用自己的模块实例；Vite 改动文件后会改模块 URL，脚本自己 import 会拿到第二份实例（两份状态、两份监听）。
// 由此动态 import，URL 由 Vite 自己重写，拿到的必是应用那份；生产构建此段被剔除，不暴露内部模块。
if (import.meta.env && import.meta.env.DEV && typeof window !== 'undefined') {
  //noinspection JSCheckFunctionSignatures
  void Promise.all([
    import('./state/constants.js'),
    import('./viewport/scene.js'),
    import('./viewport/interaction.js'),
    import('./viewport/gizmo.js'),
    import('./ui/prop-panel.js'),
    import('./state/undo.js'),
    import('./effects/gpu-bench.js'),
  ]).then(([constants, sceneMod, inter, gizmo, pp, undoMod, benchMod]) => {
    // 20w 帧耗时基准（P1 验收）：控制台 __benchGpu20w()；结果含 play/scrub 两种口径的 P95 与 6.25ms 判定
    //noinspection JSUnresolvedFunction
    window.__benchGpu20w = (opts) => benchMod.runGpuEmitterBench({
      renderer, scene, camera, refresh: refreshEffectPreview, ...(opts || {}),
    });
    window.__pe = {
      state: constants.state, scene: sceneMod, inter, gizmo, pp, undo: undoMod,
      // GPU 预览诊断（dev-only）：条目数 + 手动刷一帧预览 + 直接驱动一个发射器预览实例
      gpuInfo: () => ({
        previewCount: gpuPreviewEntries.size,
        backend: (() => {
          const backend = /** @type {any} */ (renderer && renderer.backend);
          return !!(backend && backend.isWebGPUBackend) ? 'webgpu' : 'other';
        })(),
      }),
      refreshPreview: () => refreshEffectPreview(),
      gpuProbe: () => {
        const p = createGpuEmitterPreview(
          { placement: 'ring', count: 1000, radius: 3, seed: 5 },
          [{ type: 'gravity', params: { g: 9.8 } }],
          {},
        );
        let c = 0;
        const orig = renderer.compute.bind(renderer);
        renderer.compute = (...a) => { c++; return orig(...a); };
        try {
          p.setup(renderer);
          p.advance(renderer, 500);
        } catch (e) {
          renderer.compute = orig;
          return { ok: false, error: String(e && e.message ? e.message : e), computeCalls: c };
        }
        renderer.compute = orig;
        p.dispose();
        return { ok: true, n: p.n, computeCalls: c };
      },
      // 直接驱动一个手写脚本层 GPU 预览实例，验证 P2 路径在真后端上跑通
      gpuProbeScript: () => {
        const p = createGpuScriptPreview(`
func setup() {
  let i = 0
  while (i < 8) {
    let q = this.spawn({ position: [i, 0, 0], color: [1, 0.5, 0.2, 1], scale: 2, life: 4000 })
    q.f = i * 10
    i = i + 1
  }
}
func process() {
  for (const p of this.particles) {
    p.velocity = p.velocity + vec3Like(0, 0.05, 0)
  }
}
func vec3Like(a, b, c) { return vec3(a, b, c) }
`, { cap: 2000 });
        if (p.mode !== 'gpu') return { ok: false, reason: p.reason };
        let c = 0;
        const orig = renderer.compute.bind(renderer);
        renderer.compute = (...a) => { c++; return orig(...a); };
        try {
          p.setup(renderer);
          p.advance(renderer, 500);
        } catch (e) {
          renderer.compute = orig;
          return { ok: false, error: String(e && e.message ? e.message : e), computeCalls: c };
        }
        renderer.compute = orig;
        const n = p.n;
        p.dispose();
        return { ok: true, n, computeCalls: c };
      },
      // 逐阶段排查第一个效果第一层的 GPU 预览失败点
      gpuProbeLayer: () => {
        try {
          const fx = (state.effects || [])[0];
          const layer = fx && (fx.layers || [])[0];
          if (!fx || !layer) return { stage: 'no-effect' };
          const flat = flatEmitterOf(layer, fx);
          const raw = { ...flat, duration: Number(fx.duration) > 0 ? Number(fx.duration) : 0 };
          const behaviors = (layer.behaviors || []).filter(b => b && b.on !== false);
          const opts = {
            tracks: layer.tracks || {},
            colorPoints: layer.colorPoints || [],
            rot: layer.rot || [0, 0, 0],
            offset: layer.offset || [0, 0, 0],
            centerTracks: (fx && fx.tracks) || {},
            centerBase: (fx && fx.center) || [0, 0, 0],
          };
          const built = compileEmitter(raw, behaviors, opts);
          if (!built || !built.ok) return { stage: 'compile', reason: built && built.reason };
          const preview = createGpuEmitterPreview(raw, behaviors, opts, THREE.AdditiveBlending);
          preview.setup(renderer);
          preview.advance(renderer, 500);
          const n = preview.n;
          preview.dispose();
          return { stage: 'ok', n };
        } catch (e) {
          return { stage: 'throw', error: String(e && e.message ? e.message : e), stack: String((e && e.stack) || '').slice(0, 300) };
        }
      },
      // 走查与调试用同一套入口：插入模板后立刻能看到预览点
      effects: {
        insertTemplate: (id, opts) => {
          const r = insertEffectFromTemplate(state.effects, id, opts || {});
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
    state.fileHandle = null;
    void loadFile(file);
  });
})();
