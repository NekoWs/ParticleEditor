/* 跨仓契约夹具的编辑器侧生成器：播放端 AdditiveFlagContractTest 读的
 * `shared/core/src/testFixtures/resources/editor-fixture/effect-additive.pdrawc` 由这里产出。
 *
 * 为什么要有这个文件：.pdrawc 是签名二进制，格式升版后旧夹具会让播放端读失败
 * （夹具始终用当前写入格式）。夹具不该手工维护——这里按需重新生成，
 * 生成内容与播放端断言的事实（一条 additive 函数对象 + 有效签名）当场自验。
 * 播放端不在本机时跳过，绝不制造误报失败。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { defaultEffect, defaultEmitterLayer, normalizeEffect } from '../../src/effects/effect-model.js';
import { compileEffectLayers } from '../../src/effects/effect-export.js';
import { buildPdrawc, decodePdrawc, PDRAWC_VERSION } from '../../src/export/pdrawc.js';
import { generateKeyPair } from '../../src/export/crypto.js';
import { playerRepoPath, editorFixtureDir } from './player-path.js';

const REPO = playerRepoPath();
const FIXTURE = editorFixtureDir() ? path.join(editorFixtureDir(), 'effect-additive.pdrawc') : null;
const renderOptions = {
  sceneMaterial: { depthFade: 0.25, distortion: 12, dispersion: 0.5, refractionTint: 0.25, emission: 2 },
  model: 'particledrawing:builtin/cube',
  alignVelocity: true, stretch: 1.25, softFade: 0.5, trailTicks: 12, trailSides: 6,
  trailStyle: { lingerTicks: 140, tailWidth: 0.25, headWidth: 1.5, tailColor: [1, 0.5, 0, 0], headColor: [0, 0.25, 1, 1],
    geometry: { twistDegrees: -270, maxLength: 6.5, hideHead: true, profile: { closed: true, points: [[-1, 0], [0, 0.5], [1, 0]] } } },
};
const havePlayer = !!(FIXTURE && fs.existsSync(path.dirname(FIXTURE)));

// .pdrawc 头 = magic(4) + version(varint，当前值 < 128 所以是 1 字节)
function versionOf(bytes) { return bytes[4]; }

describe('formats.md 里记着播放端路径', () => {
  it('能解析出路径（路径以文档为准，改动它要同步测试）', () => {
    expect(REPO, 'formats.md 里应当写着播放端仓库路径（含 ParticleDrawing）').toBeTruthy();
  });
});

describe.skipIf(!havePlayer)('编辑器侧夹具与播放端读取端对得上', () => {
  it('夹具存在且是当前格式版本（过期就重新生成）', async () => {
    const stale = !fs.existsSync(FIXTURE) || versionOf(fs.readFileSync(FIXTURE)) !== PDRAWC_VERSION;
    const previous = stale ? null : await decodePdrawc(fs.readFileSync(FIXTURE));
    if (stale || !previous.functions[0]?.renderOptions?.trailStyle?.geometry || !previous.particles[0]?.renderOptions?.model) {
      const effect = normalizeEffect({ ...defaultEffect('契约', 'fx1'), layers: [{ ...defaultEmitterLayer('加'), blend: 'additive', renderOptions }] });
      const { functions, tracks, issues } = compileEffectLayers(effect);
      expect(issues).toEqual([]);
      const bytes = await buildPdrawc({
        key: await generateKeyPair(), textures: {}, groups: {}, functions, tracks,
        particles: [{ id: 'p0', pos: [0, 0, 0], renderOptions }],
      });
      fs.writeFileSync(FIXTURE, bytes);
      console.log(`[fixture] 已重新生成 ${FIXTURE}（v${PDRAWC_VERSION}）`);
    }
    const bytes = fs.readFileSync(FIXTURE);
    expect(versionOf(bytes), '夹具必须是当前 .pdrawc 版本').toBe(PDRAWC_VERSION);
  });

  it('夹具内容：恰好一条加法混合函数对象（播放端 ADDITIVE_PARTICLE 管线的依据）', async () => {
    const bytes = fs.readFileSync(FIXTURE);
    const d = await decodePdrawc(bytes);
    expect(d.functions).toHaveLength(1);
    expect(d.functions[0].blend).toBe('additive');
    expect(d.functions[0].renderOptions).toEqual(renderOptions);
    expect(d.particles).toHaveLength(1);
    expect(d.particles[0].renderOptions).toEqual(renderOptions);
    expect(bytes.length).toBeGreaterThan(0);
  });
});
