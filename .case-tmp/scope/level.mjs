// 量一下三个段落的电平与直流偏移：示波器工程要用它定每段的显示增益（size）。
// 逐 30ms 窗口算「去掉窗口均值后的最大幅度」，取 p50/p90，增益取 fill / p90。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const here = path.join(root, '.case-tmp', 'scope');
const WINDOW_MS = 30;
const FILL = 1.85;   // 想占到的世界半径

const names = ['Primer I', 'Primer II', 'Primer III'];
for (let i = 0; i < names.length; i++) {
  const raw = fs.readFileSync(path.join(here, 'sections', `${i + 1}.ogg`));
  const buf = await new AudioContext().decodeAudioData(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const L = buf.getChannelData(0), R = buf.getChannelData(buf.numberOfChannels > 1 ? 1 : 0);
  const rate = buf.sampleRate, n = L.length;
  const win = Math.round(rate * WINDOW_MS / 1000);
  const amps = [], offs = [];
  for (let s = 0; s + win <= n; s += win) {
    let sx = 0, sy = 0;
    for (let k = 0; k < win; k++) { sx += L[s + k]; sy += R[s + k]; }
    const mx = sx / win, my = sy / win;
    let ax = 0, ay = 0;
    for (let k = 0; k < win; k++) {
      ax = Math.max(ax, Math.abs(L[s + k] - mx));
      ay = Math.max(ay, Math.abs(R[s + k] - my));
    }
    amps.push(Math.max(ax, ay));
    offs.push(Math.max(Math.abs(mx), Math.abs(my)));
  }
  const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
  const p10 = pct(amps, 0.10), p50 = pct(amps, 0.50), p90 = pct(amps, 0.90), pmax = pct(amps, 1);
  console.log(`${names[i].padEnd(10)} 幅度 p10=${p10.toFixed(3)} p50=${p50.toFixed(3)} p90=${p90.toFixed(3)} max=${pmax.toFixed(3)}` +
    `  直流偏移 p50=${pct(offs, 0.5).toFixed(3)} max=${pct(offs, 1).toFixed(3)}  建议 size=${(FILL / p90).toFixed(2)}`);
}
process.exit(0);
