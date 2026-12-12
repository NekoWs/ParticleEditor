import { expect, it } from 'vitest';
import { previewTrackedMotion } from '../../src/effects/particle-motion-preview.js';
import { previewEffectGrouped, previewEffectGroupedCached, uvSceneCountAt } from '../../src/effects/effect-preview.js';
import { defaultEmitterLayer } from '../../src/effects/effect-model.js';
import { state } from '../../src/state/constants.js';
import { invalidateMaxMsCache, maxMs } from '../../src/objects/animation-eval.js';
import { makePreviewRibbon, updatePreviewRibbon, advanceRibbonTextures } from '../../src/viewport/ribbon-preview.js';

it('拖动播放头按历史位置显示独立粒子拉伸与管状拖尾，历史始于入场时刻', () => {
  const chunk = {
    positions: Float32Array.of(4, 0, 0), sizes: Float32Array.of(1, 1, 1),
    colors: Float32Array.of(1, 1, 1, 1), quats: Float32Array.of(0, 0, 0, 1),
  };
  const times = [];
  const sample = time => { times.push(time); return [time / 50, 0, 0]; };
  const opts = { alignVelocity: true, stretch: 2, trailTicks: 4, trailSides: 6 };
  const { aligned, trail } = previewTrackedMotion(opts, chunk, 0, 200, 125, sample, 100);
  expect(times).toEqual([150, 125]);
  expect(aligned).toBe(true);
  expect([...chunk.sizes]).toEqual([3, 1, 0]);
  expect(trail.widths).toHaveLength(72);
  expect(trail.truncated).toBe(false);
  expect(previewTrackedMotion(opts, chunk, 0, 125, 125, sample, 100).trail).toBeNull();
  expect(previewTrackedMotion(opts, chunk, 0, 200, 125, sample, 36).trail.truncated).toBe(true);
});

const style = { lingerTicks: 4, tailWidth: 0.5, headWidth: 2, tailColor: [0, 0, 1, 1], headColor: [1, 0, 0, 0.5] };
const options = { trailTicks: 3, trailStyle: style };
const positionAt = ms => [(ms / 50) ** 2, 0, 0];

it('丝带沿路径取 U、跨宽取 V，管状拖尾接缝使用图集两端', () => {
  const chunk = { positions: Float32Array.of(1, 0, 0), sizes: Float32Array.of(1, 1, 1), colors: Float32Array.of(1, 1, 1, 1) };
  const at = sides => previewTrackedMotion({ ...options, trailSides: sides }, chunk, 0, 50, 0, positionAt, 128).trail;
  const flat = at(0), tube = at(4);
  expect(flat.pathUV).toEqual([1,1, 1,0, 0,0, 1,1, 0,0, 0,1]);
  expect(tube.pathUV.slice(0, 6)).toEqual([1,0.25, 1,0, 0,0]);
  expect(tube.pathUV.slice(-12)).toEqual([1,1, 1,0.75, 0,0.75, 1,1, 0,0.75, 0,1]);
  const mesh = makePreviewRibbon();
  let rect = [0.25, 0, 0.5, 0.25];
  flat.textureFor = () => ({ animated: true, rect: () => rect });
  updatePreviewRibbon(mesh, [tube, flat]);
  const coords = mesh.geometry.getAttribute('uv').array;
  expect([...coords.slice(0, 4)]).toEqual([-1, -1, -1, -1]);
  expect([...coords.slice(-12, -6)]).toEqual([0.5,0.25, 0.5,0, 0.25,0]);
  rect = [0.5, 0.5, 0.75, 1];
  advanceRibbonTextures(mesh);
  expect([...coords.slice(-12, -6)]).toEqual([0.75,1, 0.75,0.5, 0.5,0.5]);
  updatePreviewRibbon(mesh, [at(0)]);
  expect(mesh.geometry.getAttribute('uv').array.every(v => v === -1)).toBe(true);
  expect(mesh.userData.animatedSpans).toEqual([]);
});

it('透明粒子的独立拖尾按实际路径长度混合两端宽色，离体时只淡出透明度', () => {
  const chunk = { positions: Float32Array.of(9, 0, 0), sizes: Float32Array.of(1, 2, 1),
    colors: Float32Array.of(0, 1, 0, 0), quats: Float32Array.of(0, 0, 0, 1) };
  const live = previewTrackedMotion(options, chunk, 0, 150, 0, positionAt, 100).trail;
  expect(live.widths.slice(0, 2)).toEqual([2, -2]);
  expect(live.widths[2]).toBeCloseTo(-(0.5 + 1.5 * 4 / 9));
  expect(live.widths.at(-1)).toBe(0.5);
  expect(live.colors.slice(8, 12)).toEqual([4 / 9, 0, 5 / 9, 1 - 2 / 9]);
  const frozen = { color: [0, 1, 0, 0], halfWidth: 1, opacity: 0.5 };
  const faded = previewTrackedMotion(options, chunk, 0, 150, 0, positionAt, 100, frozen).trail;
  expect(faded.positions).toEqual(live.positions);
  expect(faded.colors.slice(0, 4)).toEqual([1, 0, 0, 0.25]);
  expect(faded.colors.slice(-4)).toEqual([0, 0, 1, 0.5]);
  const tube = previewTrackedMotion({ ...options, trailSides: 4 }, chunk, 0, 150, 0, positionAt, 100).trail;
  expect(tube.widths).toHaveLength(72);
  expect(tube.positions[5]).toBeCloseTo(2);
  expect(Math.hypot(...tube.positions.slice(-2))).toBeCloseTo(0.5);
});

it('自定义闭合截面覆盖规则管面，按边长分配 V，并在路径长度上限处截断和扭转', () => {
  const chunk = { positions: Float32Array.of(4, 0, 0), sizes: Float32Array.of(2, 2, 1), colors: Float32Array.of(1, 1, 1, 1) };
  const opts = { trailTicks: 4, trailSides: 12, trailStyle: { tailWidth: 1, geometry: {
    maxLength: 1.5, twistDegrees: 90, profile: { closed: true, points: [[-1, 0], [1, 0], [1, 1]] },
  } } };
  const draw = budget => previewTrackedMotion(opts, chunk, 0, 100, 0, positionAt, budget).trail;
  const clipped = draw(18);
  expect(clipped.truncated).toBe(false);
  expect(clipped.widths).toEqual(Array(18).fill(0));
  expect(clipped.positions.slice(0, 6)).toEqual([4, 0, 1, 4, 0, -1]);
  expect(clipped.positions.slice(6, 8)).toEqual([2.5, 1]);
  expect(clipped.positions[8]).toBeCloseTo(0);
  expect(clipped.pathUV.slice(0, 6)).toEqual([1, 2 / (3 + Math.sqrt(5)), 1, 0, 0, 0]);
  expect(clipped.pathUV.at(-1)).toBe(1);
  expect(draw(17)).toMatchObject({ widths: [], spans: [], truncated: true });
});

it('扭转会把默认平面丝带转为固定开口截面，进度改用世界路径长度', () => {
  const chunk = { positions: Float32Array.of(9, 0, 0), sizes: Float32Array.of(2, 2, 1), colors: Float32Array.of(1, 1, 1, 1) };
  const opts = { trailTicks: 4, trailStyle: { geometry: { twistDegrees: 90 } } };
  const { trail } = previewTrackedMotion(opts, chunk, 0, 150, 0, positionAt, 128);
  const progress = 4 / 9;
  const angle = Math.PI / 2 * (1 - progress);
  expect(trail.widths).toEqual(Array(18).fill(0));
  expect(trail.pathUV.slice(0, 6)).toEqual([1, 1, 1, 0, progress, 0]);
  expect(trail.positions[7]).toBeCloseTo(Math.sin(angle) * progress);
  expect(trail.positions[8]).toBeCloseTo(-Math.cos(angle) * progress);
});

it('独立粒子只有启用拖尾时才隐藏头部，首帧也不显示头部', () => {
  const chunk = { positions: Float32Array.of(1, 0, 0), sizes: Float32Array.of(2, 2, 1), colors: Float32Array.of(1, 1, 1, 1) };
  const opts = { trailTicks: 0, trailStyle: { geometry: { hideHead: true } } };
  expect(previewTrackedMotion(opts, chunk, 0, 0, 0, positionAt, 100).trail).toBeNull();
  expect([...chunk.sizes]).toEqual([2, 2, 1]);
  opts.trailTicks = 3;
  expect(previewTrackedMotion(opts, chunk, 0, 0, 0, positionAt, 100).trail).toBeNull();
  expect([...chunk.sizes]).toEqual([0, 0, 1]);
});

const scriptEffect = (spawn, process = '') => ({
  id: 'trail-life', start: 0, duration: 400, layers: [{ kind: 'script', blend: 'additive', renderOptions: options,
    source: 'func setup() { this.spawn(' + spawn + ') } func process() { for (const p of this.particles) { p.pos=[this.time/50, 0, 0]; ' + process + ' } }' }],
});

it('脚本层隐藏头部时仍用原宽绘制开口截面，保留贴图分段与离体路径', () => {
  const fx = scriptEffect('{life: 125}');
  const layer = fx.layers[0];
  layer.renderOptions = { ...options, trailStyle: { ...style, geometry: {
    hideHead: true, maxLength: 1.5, profile: { closed: false, points: [[-1, 0], [0, 0], [0, 2]] },
  } } };
  layer.uv = { texture: 'atlas', uvStartExpr: ['this.time / 50', null] };
  const at = time => previewEffectGroupedCached(fx, time);
  expect([...at(0).additive.sizes.slice(0, 2)]).toEqual([0, 0]);
  const live = at(100);
  expect(live.errors).toEqual([]);
  expect([...live.additive.sizes.slice(0, 2)]).toEqual([0, 0]);
  const trail = live.additive.ribbonChunks[0];
  expect(trail.widths).toHaveLength(24);
  expect(trail.pathUV.slice(0, 6)).toEqual([1, 1 / 3, 1, 0, expect.closeTo(1 / 3), 0]);
  expect(trail.positions[5]).toBeLessThan(0);
  expect(Math.min(...trail.positions.filter((_, i) => i % 3 === 0))).toBe(0.5);
  const dead = at(225).additive.ribbonChunks[0];
  expect(dead.positions).toEqual(trail.positions);
  expect(dead.pathUV).toEqual(trail.pathUV);
  expect(dead.spans[0].uvHost.t).toBe(100);
  expect(dead.colors[3]).toBe(trail.colors[3] / 2);
});

it.each([
  ['粒子自然结束', scriptEffect('{life: 125}'), 125, 2],
  ['脚本移除粒子', scriptEffect('', 'if (this.time >= 150) { p.kill() }'), 150, 2],
  ['效果块结束', scriptEffect(''), 400, 7],
])('%s 后轨迹冻结至最后一刻，跳转和回拉都能得到相同淡出', (_, fx, end, headX) => {
  const at = t => previewEffectGroupedCached(fx, t);
  const dead = at(end);
  expect(dead.errors).toEqual([]);
  expect(dead.count).toBe(0);
  const path = dead.additive.ribbonChunks[0];
  expect(path.positions[0]).toBe(headX);
  expect(path.colors.slice(0, 4)).toEqual([1, 0, 0, 0.5]);
  const half = at(end + 100).additive.ribbonChunks[0];
  expect(half.positions).toEqual(path.positions);
  expect(half.colors.slice(0, 4)).toEqual([1, 0, 0, 0.25]);
  expect(at(end + 200).additive.ribbonChunks).toEqual([]);
  expect(at(end + 100).additive.ribbonChunks[0]).toEqual(half);
  expect(at(0).additive.ribbonChunks).toEqual([]);
  expect(previewEffectGrouped(fx, { timeMs: end + 100 }).additive.ribbonChunks[0]).toEqual(half);
});

it('发射器层结束后仍有拖尾，同 ID 新工程不会继承前一个工程的缓存', () => {
  const emitter = defaultEmitterLayer();
  emitter.renderOptions = options;
  emitter.placement.params.count = 1;
  emitter.tracks = { 'pos.x': { kf: [[0, 0, 0], [200, 3, 0]] } };
  const fx = { id: 'emitter-tail', start: 25, duration: 200, layers: [emitter] };
  const frame = previewEffectGroupedCached(fx, 250);
  expect(frame.errors).toEqual([]);
  expect(frame.count).toBe(0);
  expect(frame.normal.ribbonChunks[0].widths.length).toBeGreaterThan(0);
  const reopened = previewEffectGroupedCached(structuredClone(fx), 250);
  expect(reopened).not.toBe(frame);
  expect(reopened.normal.ribbonChunks).toEqual(frame.normal.ribbonChunks);
});

it('函数与发射器在宿主消失时冻结 UV 表达式的位置和时间，回拉可重新取样', () => {
  const fx = scriptEffect('{life: 125}');
  fx.center = [4,0,0];
  const emitter = defaultEmitterLayer();
  emitter.renderOptions = options;
  emitter.placement.params.count = 1;
  emitter.tracks = { 'pos.x': { kf: [[0, 0, 0], [200, 3, 0]] } };
  fx.layers.push(emitter);
  fx.duration = 200;
  for (const layer of fx.layers) layer.uv = { texture: 'atlas', uvStartExpr: ['this.time / 50', null] };
  const at = time => previewEffectGroupedCached(fx, time);
  const frozen = at(225);
  expect(frozen.errors).toEqual([]);
  expect(frozen.additive.ribbonChunks[0].spans[0].uvHost).toMatchObject({ t: 100, out: { pos: [6,0,0] } });
  expect(frozen.normal.ribbonChunks[0].spans[0].uvHost.t).toBe(150);
  const project = { effects: [fx], particles: [{}] };
  expect(uvSceneCountAt(project, 100)).toBe(3);
  expect(uvSceneCountAt(project, 150)).toBe(2);
  expect(at(225)).toBe(frozen);
  expect(at(80).additive.ribbonChunks[0].spans[0].uvHost.t).toBe(80);
  expect(at(225).normal.ribbonChunks[0].spans[0].uvHost).toEqual(frozen.normal.ribbonChunks[0].spans[0].uvHost);
});

it('非方图集宽度同时作用于层粒子与离体拖尾', () => {
  const fx = scriptEffect('{life: 125}');
  const untextured = previewEffectGrouped(fx, { timeMs: 150 }).additive.ribbonChunks[0].widths[0];
  fx.layers[0].uv = { texture: 'sprite', texSize: [32, 4] };
  expect(previewEffectGrouped(fx, { timeMs: 150 }).additive.ribbonChunks[0].widths[0]).toBeCloseTo(untextured * 2);
});

it('总时长计入有限粒子和启用效果层的离体时间，关闭拖尾与无限寿命不延长', () => {
  const previous = { particles: state.particles, effects: state.effects };
  try {
    state.effects = [];
    state.particles = [{ st: 0, life: -1, renderOptions: options }, { st: 50, life: 150, renderOptions: options }];
    invalidateMaxMsCache();
    expect(maxMs()).toBe(400);
    state.effects = [{ start: 100, duration: 300, layers: [{ renderOptions: options }] }];
    invalidateMaxMsCache();
    expect(maxMs()).toBe(600);
    state.effects[0].layers[0].enabled = false;
    state.particles[1].renderOptions = { ...options, trailTicks: 0 };
    invalidateMaxMsCache();
    expect(maxMs()).toBe(400);
  } finally { Object.assign(state, previous); invalidateMaxMsCache(); }
});
