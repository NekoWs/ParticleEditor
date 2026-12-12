import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { generateKeyPair } from '../../src/export/crypto.js';
import { buildPdrawc, decodePdrawc } from '../../src/export/pdrawc.js';
import { DEFAULT_TRAIL_STYLE } from '../../src/state/particle-render-options.js';

// 手工构造最小旧版布局，不依赖当前写入器。独立粒子的固定字段后接外观与七个空段。
function sample(version, options, trailing = new Uint8Array(7)) {
  const particle = new Uint8Array(4 + 12 + 2 + 12 + 12 + 1);
  const body = new Uint8Array([0, 0, 1, ...particle, ...options, ...trailing]);
  return new Uint8Array([80, 68, 67, 49, version, ...new Uint8Array(32), ...deflateRawSync(body)]);
}

function floatBytes(value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setFloat32(0, value, true);
  return bytes;
}

describe('v21 拖尾样式', () => {
  it('v18 没有外观字节，v19 没有截面，v20 保留截面和原有默认渐隐', async () => {
    for (const [v, encoded, ticks, sides] of [[18, [], 0, 0], [19, [4, 12], 12, 0], [20, [12, 16, 6], 16, 6],
      [21, [20, 9, 0], 9, 0]]) {
      const result = await decodePdrawc(sample(v, encoded));
      const options = result.particles[0].renderOptions;
      expect(result.version).toBe(v);
      expect(options?.trailTicks ?? 0).toBe(ticks);
      expect(options?.trailSides ?? 0).toBe(sides);
      expect(options?.trailStyle).toBeUndefined();
    }
  });

  it('读取显式零宽、零 alpha 和非默认驻留时间，保留未指定的端点', async () => {
    const result = await decodePdrawc(sample(21, [20, 32, 13, 200, 1, ...floatBytes(0),
      ...floatBytes(0), ...floatBytes(0), ...floatBytes(0), ...floatBytes(0)]));
    expect(result.particles[0].renderOptions.trailStyle).toEqual({
      ...DEFAULT_TRAIL_STYLE, lingerTicks: 200, headWidth: 0, tailColor: [0, 0, 0, 0],
    });
  });

  it('拒绝未知位、截断和超出播放端范围的浮点、颜色及整数', async () => {
    for (const [version, options] of [
      [19, [8, 6]], [20, [16, 0]], [21, [32]], [21, [16, 32]],
      [21, [20, 12, 1, 201, 1]], [21, [20, 12, 1, 128, 128, 128, 128, 128, 128, 0]],
      [21, [20, 12, 2, ...floatBytes(-1)]], [21, [20, 12, 4, ...floatBytes(8.1)]],
      [21, [20, 12, 8, ...new Uint8Array(12), ...floatBytes(NaN)]],
      [21, [16, 16, ...floatBytes(1.1), ...new Uint8Array(12)]],
    ]) {
      await expect(decodePdrawc(sample(version, options))).rejects.toThrow();
    }
    await expect(decodePdrawc(sample(21, [20, 12, 8, 0], []))).rejects.toThrow(/truncated/);
  });

  it('关闭丝带时导出省略样式，保持工程设置；坏的样式仍阻止导出', async () => {
    const renderOptions = { alignVelocity: true, trailTicks: 0, trailStyle: { headWidth: 0, tailColor: [0, 0, 0, 0] } };
    const project = {
      key: await generateKeyPair(), particles: [{ id: 'p', pos: [0, 0, 0], renderOptions }], tracks: [], textures: {}, groups: {},
      functions: [{ id: 'fx', source: 'func setup() {}', renderOptions: { trailTicks: 9, trailStyle: { ...DEFAULT_TRAIL_STYLE } } }],
    };
    const decoded = await decodePdrawc(await buildPdrawc(project));
    expect(renderOptions.trailStyle).toEqual({ headWidth: 0, tailColor: [0, 0, 0, 0] });
    expect(decoded.particles[0].renderOptions.trailStyle).toBeUndefined();
    expect(decoded.functions[0].renderOptions.trailStyle).toBeUndefined();
    for (const style of [{ headWidth: -1 }, { lingerTicks: 201 }, { lingerTicks: 1.5 }, { headColor: [0, 1, 2] }]) {
      renderOptions.trailStyle = style;
      await expect(buildPdrawc(project)).rejects.toThrow(/render options/);
    }
  });
});

describe('v24 拖尾几何', () => {
  it('几何可独立于端点样式，关闭拖尾不丢工程参数', async () => {
    const geometry = { twistDegrees: -3600, maxLength: 12, hideHead: true,
      profile: { closed: false, points: [[-4, 0], [4, 0]] } };
    const layer = { trailTicks: 9, trailStyle: { geometry } };
    const project = { key: await generateKeyPair(), textures: {}, tracks: [], groups: {},
      particles: [{ id: 'p', pos: [0, 0, 0], renderOptions: { ...layer, trailTicks: 0 } }],
      functions: [{ id: 'fx', source: 'func setup() {}', renderOptions: layer }] };
    const decoded = await decodePdrawc(await buildPdrawc(project));
    expect(decoded.particles[0].renderOptions).toBeUndefined();
    expect(decoded.functions[0].renderOptions.trailStyle).toEqual({ ...DEFAULT_TRAIL_STYLE, geometry });
    expect(project.particles[0].renderOptions.trailStyle.geometry).toEqual(geometry);
    for (const patch of [{ twistDegrees: 3601 }, { maxLength: 1e100 }, { maxLength: 1e-100 },
      { hideHead: 1 }, { profile: { closed: false, points: [[1, 2], [1 + 1e-9, 2]] } },
      { profile: { closed: true, points: [[1, 2], [3, 2], [1, 2]] } }]) {
      layer.trailStyle.geometry = { ...geometry, ...patch };
      await expect(buildPdrawc(project)).rejects.toThrow(/render options/);
    }
  });

  it('旧版不接受新标记，新版拒绝保留位、无轨迹几何、退化或截断的截面', async () => {
    const empty = Array(8).fill(0);
    for (const version of [22, 23]) {
      expect((await decodePdrawc(sample(version, [4, 10]))).particles[0].renderOptions.trailTicks).toBe(10);
      await expect(decodePdrawc(sample(version, [132, 10, 0, ...empty]))).rejects.toThrow();
    }
    for (const bytes of [[128, 1, ...empty], [132, 0, 1, ...empty], [132, 1, 4, ...empty],
      [132, 1, 8, ...empty], [132, 1, 2, ...empty, 17], [132, 1, 6, ...empty, 2, ...empty, ...empty],
      [132, 1, 2, ...empty, 2, ...empty, ...empty], [132, 1, 0, ...floatBytes(NaN), ...floatBytes(0)]]) {
      await expect(decodePdrawc(sample(24, bytes))).rejects.toThrow();
    }
    await expect(decodePdrawc(sample(24, [132, 1, 2, ...empty, 2, ...empty], []))).rejects.toThrow(/truncated/);
  });
});
