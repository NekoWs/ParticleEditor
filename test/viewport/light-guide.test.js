import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { createLightGuide } from '../../src/viewport/light-guide.js';
import { previewEffectGrouped } from '../../src/effects/effect-preview.js';
import { defaultEmitterLayer } from '../../src/effects/effect-model.js';

const shape = [6, 60, 0, 1, 0, -90, 'linear'];

describe('选中层光照线框', () => {
  it('只使用当前可发光的粒子和运行结果里的世界位置、光锥角度', () => {
    const script = { kind: 'script', rot: [0, 0, 90], source: `
      func setup() {
        this.viewScale = 2
        this.spawn({light: 12})
        this.spawn({light: 0, lightShape: ${JSON.stringify(shape)}})
        this.spawn({light: 12, color: [1,1,1,0], lightShape: ${JSON.stringify(shape)}})
        this.spawn({light: 12, lightIntensity: 0, lightShape: ${JSON.stringify(shape)}})
        this.spawn({position: [2,0,0], life: 100, light: 12, lightShape: ${JSON.stringify(shape)}})
      }
      func process() {
        for (const p of this.particles) {
          if (p.index == 4) { p.lightShape = [6,60,0,1,this.time,-90,"linear"] }
        }
      }
    ` };
    const fx = { id: 'light', start: 50, duration: 200, center: [1,2,3],
      tracks: { 'center.z': { kf: [[0,3], [50,8]] } }, layers: [{ enabled: false }, script] };
    expect(previewEffectGrouped(fx, { timeMs: 49 }).layerLights).toEqual([]);
    const r = previewEffectGrouped(fx, { timeMs: 100 });
    expect(r.errors).toEqual([]);
    expect(r.layerLights[0]).toBeUndefined();
    expect(r.layerLights[1].position).toEqual([expect.closeTo(1), 6, 8]);
    expect(r.layerLights[1].shape[4]).toBe(50);
    expect(previewEffectGrouped(fx, { timeMs: 150 }).layerLights).toEqual([]);
    expect(previewEffectGrouped(fx, { timeMs: 250 }).layerLights).toEqual([]);
  });

  it('发射器用当前光源关键帧，包括跨过偏航边界的最短弧', () => {
    const layer = defaultEmitterLayer();
    Object.assign(layer.emit, { light: 12, lightShape: shape });
    layer.tracks = { 'lightShape.yaw': { kf: [[0,170], [100,-170]] } };
    const r = previewEffectGrouped({ id: 'emitter', start: 0, duration: 200, layers: [layer] }, { timeMs: 50 });
    expect(r.errors).toEqual([]);
    expect(Math.abs(r.layerLights[0].shape[4])).toBe(180);
  });

  it('复用几何，点光半径、射灯内外锥、未知半径与取消选择分别显示', () => {
    const guide = createLightGuide(0xffffff);
    const [marker, sphere, arrow, outer, inner] = guide.object.children;
    const set = (range, cone, soft, yaw, pitch) => guide.update({ position: [2,3,4], shape: [range, cone, soft, 1, yaw, pitch, 'linear'] });
    set(3,0,0,0,0);
    expect(guide.object.position.toArray()).toEqual([2,3,4]);
    expect(sphere.visible && marker.visible).toBe(true);
    expect(sphere.scale.toArray()).toEqual([3,3,3]);
    expect(arrow.visible || outer.visible || inner.visible).toBe(false);
    set(4,120,0,90,0);
    expect(outer.visible && inner.visible && arrow.visible && !sphere.visible).toBe(true);
    expect(outer.scale.z).toBeCloseTo(-2);
    expect(inner.scale.z).toBeCloseTo(4 * Math.cos(72 * Math.PI / 180));
    expect(new Vector3(0,0,1).applyQuaternion(guide.object.quaternion).x).toBeCloseTo(-1);
    set(4,30,30,0,-90);
    expect(inner.visible).toBe(false);
    expect(new Vector3(0,0,1).applyQuaternion(guide.object.quaternion).y).toBeCloseTo(-1);
    set(0,60,15,0,0);
    expect(arrow.visible && !sphere.visible && !outer.visible && !inner.visible).toBe(true);
    set(0,0,0,0,0);
    expect(guide.object.children.filter(part => part.visible)).toEqual([marker]);
    guide.update(null);
    expect(guide.object.visible).toBe(false);
  });
});
