import { reducedMotion } from './motion.js';
import { frameParticles } from '../viewport/frame-view.js';
import { state } from '../state/constants.js';
import { getSoloLayer, setSoloLayer } from '../state/solo-layer.js';
import { adjacentKeyTime, previewRange, setPreviewRange } from '../state/preview-range.js';
import { undoStack, redoStack } from '../state/undo.js';
import { t, tf, LANG } from '../i18n/i18n.js';
import { maxMs } from '../objects/animation-eval.js';
import { camera, controls, grid, points, effectPickData, setCamTransition } from '../viewport/scene.js';
import { modal, drag, cameraViewLocked, addCameraAtViewCenter, addTextAtViewCenter } from '../viewport/interaction.js';
import { MAX_LAYERS } from '../effects/effect-model.js';
import { EFFECT_TEMPLATES } from '../effects/effect-templates.js';
import { createBlankEffect, insertTemplateAtPlayhead } from './effect-panel.js';
import { deleteSelectedKeyframe, tlLayerState } from './timeline-layers.js';
import { focusEffect, effectCommand, tlTreeState, refreshTimelineTree, syncLayerCommands } from './timeline-tree.js';
import { setTimelineViewStart, setTLPxPerMs, timelineViewStart, TL_PX_PER_MS } from './fx-panel.js';
import { ensurePanelOpen } from './workspace.js';
import { openCommandSearch } from './command-search.js';
import { modalAlert } from './ui.js';

const el = id => document.getElementById(id);
const button = id => el('studio-' + id);
const current = () => state.effects.find(fx => fx.id === state.selectedEffectId);
const region = () => previewRange(state.projectFile, maxMs());
const seconds = ms => (ms / 1000).toFixed(3);

let zoomFrame = 0;
let zoomTarget;
function stopZoom() {
  if (zoomFrame) cancelAnimationFrame(zoomFrame);
  zoomFrame = 0;
  zoomTarget = null;
}

function moveTimeline(scale, start, animate) {
  stopZoom();
  const fromScale = TL_PX_PER_MS;
  const fromStart = timelineViewStart;
  const first = performance.now();
  zoomTarget = scale;
  const step = now => {
    const progress = Math.min(1, Math.max(0, (now - first) / 145));
    const mix = 1 - (1 - progress) ** 3;
    setTLPxPerMs(fromScale + (scale - fromScale) * mix);
    // 插值像素偏移，缩放时保持锚点不漂移。
    setTimelineViewStart((fromStart * fromScale * (1 - mix) + start * scale * mix) / TL_PX_PER_MS);
    if (progress < 1) zoomFrame = requestAnimationFrame(step);
    else stopZoom();
  };
  step(animate && !reducedMotion() ? first : first + 145);
}

function fitTimeline(animate = true) {
  const width = el('timeline').clientWidth;
  if (!width) return;
  moveTimeline(width * 0.94 / Math.max(200, maxMs()), 0, animate);
}

function zoomTimeline(factor) {
  const width = el('timeline').clientWidth;
  if (!width) return;
  const x = (state.time - timelineViewStart) * TL_PX_PER_MS;
  const anchor = x >= 0 && x <= width ? x : width / 2;
  const ms = timelineViewStart + anchor / TL_PX_PER_MS;
  const scale = Math.max(0.001, Math.min(4, (zoomTarget ?? TL_PX_PER_MS) * factor));
  moveTimeline(scale, Math.max(0, ms - anchor / scale), true);
}

let framing = 0;
function stopFraming() {
  if (framing) cancelAnimationFrame(framing);
  framing = 0;
}

function frameView(animate = true) {
  if (cameraViewLocked() || !camera.aspect) return;
  stopFraming();
  const eye = camera.position.clone();
  const target = controls.target.clone();
  const pick = effectPickData();
  const fx = current();
  setCamTransition(null);
  frameParticles(camera, controls.target, include => {
    for (let i = 0; i < pick.ids.length; i++) {
      if (!fx || pick.ids[i] === fx.id) include(pick.positions, i);
    }
    if (!fx) {
      const attr = points.geometry.getAttribute('aPosition');
      if (attr) for (let i = 0; i < points.count; i++) {
        if (!state.selected.size || state.selected.has(state.particles[i]?.id)) include(attr.array, i);
      }
    }
  }, 2, fx?.center);
  if (!animate || reducedMotion()) {
    controls.update();
    return;
  }
  const endEye = camera.position.clone();
  const endTarget = controls.target.clone();
  const start = performance.now();
  function step(now) {
    if (cameraViewLocked()) return;
    const progress = Math.min(1, Math.max(0, (now - start) / 200));
    const mix = 1 - (1 - progress) ** 3;
    camera.position.lerpVectors(eye, endEye, mix);
    controls.target.lerpVectors(target, endTarget, mix);
    controls.update();
    framing = progress < 1 ? requestAnimationFrame(step) : 0;
  }
  step(start);
}

export function initStudio({ seek }) {
  const layout = document.querySelector('.layout');
  const viewport = el('viewport');
  const timeline = el('timeline');
  const pane = el('pane-timeline');
  pane.addEventListener('pointerdown', stopZoom, true);
  pane.addEventListener('wheel', stopZoom, { passive: true, capture: true });
  let lastWidth;
  new ResizeObserver(() => {
    const width = timeline.clientWidth;
    if (!width) return;
    // 只跟随已经适配的时间轴，保留手动缩放和平移。
    if (!zoomFrame && lastWidth && !timelineViewStart && Math.abs(TL_PX_PER_MS * maxMs() - lastWidth * 0.94) < 1) fitTimeline(false);
    lastWidth = width;
  }).observe(timeline);
  viewport.addEventListener('pointerdown', stopFraming, true);
  viewport.addEventListener('wheel', stopFraming, { passive: true });
  function focusViewport(active) {
    layout.classList.toggle('preview-focus', active);
    button('focus').setAttribute('aria-pressed', String(active));
    const key = active ? 'flow.back' : 'flow.fullView';
    button('focus').dataset.i18nTitle = key;
    button('focus').title = t(key);
  }
  layout.addEventListener('click', event => {
    if (layout.classList.contains('preview-focus') && event.target.closest('.ws-icon, #studio-target')) focusViewport(false);
  }, true);
  function jump(time) {
    stopZoom();
    const ms = Math.min(maxMs(), Math.max(0, time));
    const width = el('timeline').clientWidth;
    const x = (ms - timelineViewStart) * TL_PX_PER_MS;
    if (width && (x < 0 || x > width)) setTimelineViewStart(Math.max(0, ms - 0.5 * width / TL_PX_PER_MS));
    seek(ms);
  }
  function reveal(fx, index) {
    if (!fx) return;
    focusEffect(fx, index);
    const outside = state.time < fx.start || state.time >= fx.start + fx.duration;
    jump(outside ? fx.start : state.time);
    el('tl-tree')?.querySelector('.tt-row.selected')?.scrollIntoView({ block: 'nearest' });
  }
  function mark(which) {
    const duration = maxMs();
    if (!duration) return;
    const old = region();
    const time = Math.round(state.time);
    if (which === 'in' && time < duration) {
      setPreviewRange(state.projectFile, time, old?.end > time ? old.end : duration, duration);
    } else if (which === 'out' && time > 0) {
      setPreviewRange(state.projectFile, old?.start < time ? old.start : 0, time, duration);
    }
  }
  const clear = () => setPreviewRange(state.projectFile, 0, 0, 0);
  function loopEffect() {
    const fx = current();
    if (!fx) return;
    setPreviewRange(state.projectFile, fx.start, fx.start + fx.duration, maxMs());
    jump(fx.start);
  }
  function toggleGrid() {
    grid.visible = !grid.visible;
    button('grid').setAttribute('aria-pressed', String(grid.visible));
  }
  const handlers = {
    prev: () => jump(state.time - 50), next: () => jump(state.time + 50),
    'prev-key': () => jump(adjacentKeyTime(state, -1, maxMs())),
    'next-key': () => jump(adjacentKeyTime(state, 1, maxMs())),
    in: () => mark('in'), out: () => mark('out'), range: () => region() ? clear() : loopEffect(),
    fit: () => frameView(), grid: toggleGrid, 'fit-time': fitTimeline,
    'zoom-in': () => zoomTimeline(1.4), 'zoom-out': () => zoomTimeline(1 / 1.4),
    focus: () => focusViewport(!layout.classList.contains('preview-focus')),
    undo: () => el('btn-undo').click(), redo: () => el('btn-redo').click(), save: () => el('btn-save').click(),
    layer: () => effectCommand('add', button('layer')),
    copy: () => effectCommand('duplicate'), rename: () => effectCommand('rename'), remove: () => deleteSelectedKeyframe() || effectCommand('delete'),
    'move-up': () => effectCommand('up'), 'move-down': () => effectCommand('down'),
    target: () => current() ? reveal(current(), Math.max(0, state.selectedLayerIndex)) : open(true),
    solo: () => { setSoloLayer(null); syncLayerCommands(); },
    export: () => el('btn-export').click(), find: () => open(false), add: () => open(true),
    errors: () => void modalAlert(button('errors').textContent, button('errors').title),
  };
  for (const [id, run] of Object.entries(handlers)) {
    button(id).addEventListener('click', run);
    button(id).addEventListener('keydown', ev => {
      if (ev.key === 'Enter') ev.stopPropagation();
    });
  }

  function open(insertOnly) {
    const fx = current();
    const actions = [];
    const action = (name, run, detail, group = t('studio.actions')) => actions.push({ name, run, detail, group });
    action(t('add.effect'), createBlankEffect);
    if (fx && fx.layers.length < MAX_LAYERS) {
      action(t('studio.newScript'), () => effectCommand('script'));
      action(t('studio.newEmitter'), () => effectCommand('emitter'));
    }
    if (!insertOnly) {
      action(t('studio.fit'), frameView, 'F');
      action(t('studio.fitTime'), fitTimeline, 'Shift F');
      action(t('studio.grid'), toggleGrid);
      action(t(button('focus').dataset.i18nTitle), handlers.focus);
      if (fx) {
        action(t('flow.rename'), handlers.rename);
        if (state.selectedLayerIndex < 0 || fx.layers.length < MAX_LAYERS) action(t('flow.duplicate'), handlers.copy);
      }
      action(t('studio.prevKey'), handlers['prev-key'], 'Shift ←');
      action(t('studio.nextKey'), handlers['next-key'], 'Shift →');
      action(t('studio.prevTick'), handlers.prev, '←');
      action(t('studio.nextTick'), handlers.next, '→');
      action(t('studio.in'), handlers.in, 'I');
      action(t('studio.out'), handlers.out, 'O');
      if (fx) action(t('studio.loopEffect'), loopEffect);
      if (region()) action(t('studio.reset'), clear, 'Alt X');
      action(t('add.camera'), addCameraAtViewCenter);
      action(t('add.text'), addTextAtViewCenter);
      for (const [label, id, shortcut] of [
        ['common.save', 'save', 'Ctrl S'], ['menu.saveAs', 'saveas'], ['menu.exportAnim', 'export'],
        ['common.undo', 'undo', 'Ctrl Z'], ['common.redo', 'redo', 'Ctrl Y'],
        ['import.image', 'import-image'], ['eff.pack.import', 'import-effect-pack'],
      ]) {
        action(t(label), () => el('btn-' + id).click(), shortcut);
      }
      for (const id of ['effects', 'props', 'uv', 'assets', 'texEditor', 'timeline']) {
        action(t('tab.' + id), () => ensurePanelOpen(id));
      }
      for (const effect of state.effects) {
        effect.layers.forEach((layer, i) => action(effect.name + ' / ' + layer.name, () => reveal(effect, i),
          seconds(effect.start) + ' s', t('studio.layers')));
      }
    }
    for (const tpl of EFFECT_TEMPLATES) {
      const name = t(tpl.nameKey);
      action(name, () => insertTemplateAtPlayhead(tpl.id, name), tpl.id, t('studio.insert'));
    }
    openCommandSearch(actions);
  }

  window.addEventListener('keydown', ev => {
    if (!state.hasProject || ev.defaultPrevented || ev.isComposing || modal || drag || state.scrubbing ||
        document.querySelector('.ui-modal-overlay:not([data-motion-exit]), dialog[open], .welcome-overlay:not([data-motion-exit])') ||
        ev.target.closest?.('input, textarea, select, [contenteditable="true"], .cm-editor')) return;
    const key = ev.key.toLowerCase();
    let run;
    if (ev.ctrlKey || ev.metaKey) {
      if (key === 'k') run = handlers.find;
    } else if (ev.altKey) {
      if (key === 'x') run = clear;
    } else {
      run = { __proto__: null, arrowleft: ev.shiftKey ? handlers['prev-key'] : handlers.prev,
        arrowright: ev.shiftKey ? handlers['next-key'] : handlers.next,
        home: () => jump(0), end: () => jump(maxMs()), i: handlers.in, o: handlers.out,
        f: ev.shiftKey ? fitTimeline : frameView }[key];
    }
    if (typeof run !== 'function') return;
    ev.preventDefault();
    run();
  });

  let project, lastLabel, lastRange, lastStats, lastErrors, lastSolo, lastLanguage;
  return frame => {
    const fx = current();
    if (project !== state.projectFile && state.hasProject && state.key) {
      stopZoom();
      stopFraming();
      project = state.projectFile;
      if (fx) {
        tlTreeState.expanded.add('eff:' + fx.id);
        refreshTimelineTree(true);
        ensurePanelOpen('effects');
        frameView(false);
      }
      if (maxMs()) fitTimeline(false);
    }
    const layer = fx?.layers[state.selectedLayerIndex];
    const range = region();
    const solo = getSoloLayer(state);
    const changed = LANG !== lastLanguage;
    lastLanguage = LANG;
    const label = fx ? fx.name + (layer ? '  /  ' + layer.name : '') : t('studio.status');
    if (lastLabel !== label) {
      button('target').textContent = lastLabel = label;
      if (!reducedMotion()) button('target').animate([{ opacity: 0.6 }, { opacity: 1 }], { duration: 125 });
    }
    if (lastSolo !== solo?.name || changed) {
      lastSolo = solo?.name;
      button('solo').hidden = !solo;
      if (solo) button('solo').textContent = t('eff.layer.exitSolo') + ' · ' + solo.name;
    }
    const stats = (frame.count + state.particles.length) + '/' + frame.layers;
    if (lastStats !== stats || changed) {
      lastStats = stats;
      el('studio-stats').textContent = tf('studio.stats', (frame.count + state.particles.length).toLocaleString(), frame.layers);
    }
    const errors = frame.errors.join('\n');
    if (errors !== lastErrors || changed) {
      lastErrors = errors;
      button('errors').hidden = !errors;
      button('errors').title = errors;
      button('errors').textContent = tf('studio.errors', frame.errors.length);
    }
    if (lastRange !== range || changed) {
      lastRange = range;
      button('range').setAttribute('aria-pressed', String(!!range));
      button('range').title = range ? t('studio.reset') : t('studio.loopEffect');
      button('range').textContent = range ? seconds(range.start) + ' – ' + seconds(range.end) + ' ×' : t('studio.loop');
    }
    const disable = (id, value) => {
      const node = button(id);
      if (node.disabled !== value) node.disabled = value;
    };
    disable('undo', !undoStack.length);
    disable('redo', !redoStack.length);
    disable('layer', !fx || fx.layers.length >= MAX_LAYERS);
    disable('copy', !fx || !!layer && fx.layers.length >= MAX_LAYERS);
    disable('rename', !fx);
    disable('remove', !tlLayerState.selectedKf && (!fx || !!layer && fx.layers.length < 2));
    disable('move-up', !layer || state.selectedLayerIndex === 0);
    disable('move-down', !layer || state.selectedLayerIndex === fx.layers.length - 1);
    disable('fit', cameraViewLocked());
    disable('range', !fx && !range);
    disable('in', state.time >= maxMs());
    disable('out', state.time <= 0);
  };
}
