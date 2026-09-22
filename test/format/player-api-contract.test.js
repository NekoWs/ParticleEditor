// 播放端 API 一致性测试：编辑器侧必须永远保持的承诺，播放端仓库按同一套约定实现（锚点/参数覆盖/回调）。
// 单独成文件，改动时一眼能看到「这要跟播放端仓库保持一致」。

import { describe, it, expect } from 'vitest';
import { defaultEffect, defaultEmitterLayer, defaultScriptLayer, normalizeEffect } from '../../src/effects/effect-model.js';
import { compileEffectLayers } from '../../src/effects/effect-export.js';
import { exportEffectAsPdrawc } from '../../src/effects/effect-export.js';
import { decodePdrawc } from '../../src/export/pdrawc.js';
import { generateKeyPair } from '../../src/export/crypto.js';

const KEY = await generateKeyPair();

const mk = (layer, extra = {}) => normalizeEffect({ ...defaultEffect('契约', 'fx1'), ...extra, layers: [layer] });

describe('播放端 API 约定：效果实例 = 一组函数对象', () => {
  it('函数对象 id 是 {effectId}:{layerIndex}——播放端按前缀分组当实例句柄', () => {
    const fx = mk(defaultEmitterLayer('A'), { id: 'fx9' });
    fx.layers.push({ ...defaultEmitterLayer('B') });
    const { functions } = compileEffectLayers(fx);
    expect(functions.map(f => f.id)).toEqual(['fx9:0', 'fx9:1']);
  });

  it('每个函数对象都带 st/duration（生命周期由容器字段表达，不靠播放端猜）', () => {
    const { functions } = compileEffectLayers(mk(defaultEmitterLayer(), { start: 300, duration: 2400 }));
    for (const f of functions) {
      expect(f.st).toBe(300);
      expect(f.duration).toBe(2400);
    }
  });

  it('参数覆盖的目标：脚本层 vars {name:{base,kf}}（名字合法即进容器）；发射器层 vars 恒空', () => {
    const script = {
      ...defaultScriptLayer(),
      source: 'func setup() {\n}\n',
      vars: [{ name: 'speed' }, { name: 'hidden' }, { name: '1bad' }],
    };
    const { functions } = compileEffectLayers(mk(script));
    expect(functions[0].vars).toEqual({ speed: { base: 0, kf: [] }, hidden: { base: 0, kf: [] } });
    const emitter = compileEffectLayers(mk(defaultEmitterLayer()));
    expect(emitter.functions[0].vars).toEqual({});
  });

  it('锚点的位置：函数对象 center [x,y,z] 已存在（播放端 API 覆盖它）', () => {
    const { functions } = compileEffectLayers(mk(defaultEmitterLayer()));
    for (const f of functions) expect(f.center).toEqual([0, 0, 0]);
  });

  it('blend 约定：additive 走 flags bit7，解码后能读回（播放端据此选加法管线）', async () => {
    const l = defaultEmitterLayer('加');
    l.blend = 'additive';
    const bytes = await exportEffectAsPdrawc(mk(l), { key: KEY });
    const d = await decodePdrawc(bytes);
    expect(d.functions[0].blend).toBe('additive');
  });
});