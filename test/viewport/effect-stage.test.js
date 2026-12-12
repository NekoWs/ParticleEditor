import { afterEach, expect, it, vi } from 'vitest';
import { state } from '../../src/state/constants.js';
import { setSoloLayer } from '../../src/state/solo-layer.js';
import { previewPoints } from '../../src/viewport/scene.js';
import { refreshEffectPreview } from '../../src/viewport/effect-stage.js';

// 保留真实的实例属性和求值链，只隔离浏览器、贴图图集与 GL 上下文。
vi.mock('../../src/viewport/scene.js', async () => {
  const { BufferGeometry } = await import('three');
  const mesh = () => ({ geometry: new BufferGeometry() });
  const material = () => ({ uniforms: { uCamFade: { value: null } } });
  return {
    makeParticleQuadGeometry: () => new BufferGeometry(),
    previewPoints: mesh(), previewAdditivePoints: mesh(),
    previewNormalMaterial: material(), previewAdditiveMaterial: material(),
    previewRibbon: {}, previewAdditiveRibbon: {}, texAtlasMap: { test: { w: 8, h: 8 } },
    selectedLightGuide: { update: vi.fn() }, setEffectPickPoints: vi.fn(),
    setColorPointMarkers: vi.fn(), setColorPointPickEntries: vi.fn(),
  };
});
vi.mock('../../src/viewport/render.js', () => ({
  computeParticleUVFrom(_raw, _tex, values, out) { out.mode = 1; out.sw = values.uvSize[0]; },
  ribbonTextureSampler: vi.fn(), UVOUT: {}, NEAR_FADE_RANGE: [0.35, 1.2],
  UV_EVAL: { uvStart: [0, 0], uvSize: [0, 0], uvStep: [0, 0] },
}));
vi.mock('../../src/ui/texture-editor.js', () => ({ normalizeUV: uv => uv }));
vi.mock('../../src/viewport/ribbon-preview.js', () => ({ updatePreviewRibbon: vi.fn() }));
vi.mock('../../src/objects/animation-eval.js', () => ({ maxMs: () => 300 }));

const make = (id, start, uv) => ({ id, start, duration: 100, layers: [
  { kind: 'script', source: 'func setup() { this.spawn({ pos: [0, 0, 0] }) }', uv },
] });
const texture = { texture: 'test', mode: 'static', uvSize: [1, 1], uvStart: [0, 0], uvStep: [0, 0], fps: 1, maxFrame: 1 };
const original = { time: state.time, effects: state.effects, projectFile: state.projectFile };
afterEach(() => {
  setSoloLayer(null);
  Object.assign(state, original);
});

it('复用实例缓冲时，空帧会提交上一层贴图模式的清除操作', () => {
  state.projectFile = {};
  state.effects = [make('a', 0, texture), make('b', 200)];
  state.time = 0;
  expect([...refreshEffectPreview().normal.uvMode]).toEqual([1]);
  const mode = previewPoints.geometry.getAttribute('aUVMode');
  const version = mode.version;
  state.time = 120;
  expect(refreshEffectPreview().count).toBe(0);
  expect(mode.version).toBeGreaterThan(version);
  state.time = 200;
  expect([...refreshEffectPreview().normal.uvMode]).toEqual([0]);
  expect(previewPoints.geometry.getAttribute('aUVMode')).toBe(mode);
});

it('切换独显前后，贴图大小公式都按整个场景的粒子数求值', () => {
  state.projectFile = {};
  state.time = 0;
  const a = make('a', 0, { ...texture, uvSizeExpr: ['this.count', null] });
  state.effects = [a, make('b', 0)];
  const all = refreshEffectPreview();
  expect(all.count).toBe(2);
  expect(all.normal.uvScale[2]).toBe(2);
  setSoloLayer(a.layers[0]);
  const one = refreshEffectPreview();
  expect(one.count).toBe(1);
  expect(one.normal.uvScale[2]).toBe(2);
});
