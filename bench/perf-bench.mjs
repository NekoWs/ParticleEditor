// 性能基准（编辑器侧热点路径）：node bench/perf-bench.mjs
//
// 度量口径：预热 3 次后取 9 次中位数（解释器类路径的抖动主要来自 GC，中位数比均值诚实）。
// 结果写入 docs/performance.md（数字以最近一次运行为准）。
//
// 覆盖的热点：
// - 效果预览（视口每 50ms 重算一次的那条路）——最热，预算应 <16ms
// - 预览缓存命中（参数没变时应当 ~0）
// - 单效果导出（签名 + 容器编码）
// - 效果包打包/解析（zip + 连坐签名）
// - PNG 编码（程序贴图 / 贴图导入）
// - 编译链（排布+发射+行为 → 播放端脚本）

import { previewEffect, previewEffectCached, clearEffectPreviewCache } from '../src/core/effects/effect-preview.js';
import { buildFromTemplate } from '../src/core/effects/effect-templates.js';
import { normalizeEffect, defaultEmitterLayer } from '../src/core/effects/effect-model.js';
import { exportEffectAsPdrawc, compileEffectLayers } from '../src/core/effects/effect-export.js';
import { buildEffectPack, parseEffectPack } from '../src/core/effects/effect-pack.js';
import { encodePNG } from '../src/core/format/png.js';
import { buildZip, parseZip } from '../src/core/format/zip.js';
import { generateKeyPair } from '../src/core/format/crypto.js';

const median = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
async function bench(name, fn, n = 9, warm = 3) {
  for (let i = 0; i < warm; i++) await fn();
  const ts = [];
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    await fn();
    ts.push(performance.now() - t0);
  }
  const m = median(ts);
  console.log(`${name.padEnd(34)} ${m.toFixed(2).padStart(9)} ms   (n=${n})`);
  return m;
}

const key = await generateKeyPair();
const circle = () => buildFromTemplate('magic-circle', { id: 'fxp', name: '基准魔法阵' });
const TEX32 = { 'bench-tex': { width: 32, height: 32, data: new Uint8Array(32 * 32 * 4).map((_, i) => i % 251) } };
const bigDisc = () => {
  const fx = normalizeEffect({ id: 'fxd', name: '大圆盘', start: 0, duration: 4000, layers: [] });
  const l = defaultEmitterLayer('盘');
  l.placement = { type: 'disc', params: { count: 2500, radius: 6 } };
  fx.layers.push(l);
  return fx;
};

const results = {};
results.previewRing = await bench('预览：魔法阵 t=900ms（96 点）', () => previewEffect(circle(), { timeMs: 900 }));
results.previewBigDisc = await bench('预览：圆盘 2500 点 t=900ms', () => previewEffect(bigDisc(), { timeMs: 900 }));
clearEffectPreviewCache();
previewEffectCached(circle(), 900);   // miss（建缓存）
results.cacheHit = await bench('预览缓存：命中（参数未变）', () => {
  const r = previewEffectCached(circle(), 900);
  if (!r) throw new Error('cache miss');
});
results.compileLayers = await bench('编译：魔法阵 → 播放端脚本', () => compileEffectLayers(circle(), { textures: TEX32 }));
results.exportPdrawc = await bench('导出：魔法阵 .pdrawc（含贴图）', () => exportEffectAsPdrawc(circle(), { key, textures: TEX32 }));
results.packBuildParse = await bench('效果包：打包 + 解析 + 验签', async () => {
  const built = await buildEffectPack({ effect: circle(), textures: TEX32, key, author: '基准' });
  await parseEffectPack(built.bytes);
});
results.png256 = await bench('PNG：256×256 RGBA 编码', () => encodePNG(new Uint8Array(256 * 256 * 4).fill(200), 256, 256));
results.zip4 = await bench('ZIP：4 条目（~8KB）打包+解析', () => {
  const z = buildZip({ a: 'hello', b: 'world', c: 'x'.repeat(4096), d: 'y'.repeat(2048) });
  parseZip(z);
});

console.log('\n摘要：预览热点 ' + results.previewRing.toFixed(2) + 'ms / ' + results.previewBigDisc.toFixed(2)
  + 'ms；缓存命中 ' + results.cacheHit.toFixed(3) + 'ms；导出 ' + results.exportPdrawc.toFixed(2)
  + 'ms；包往返 ' + results.packBuildParse.toFixed(2) + 'ms');