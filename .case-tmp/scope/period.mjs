// 量「图形重复周期」：把当前位置和 lag 毫秒之前的位置比，距离的局部极小值就是周期。
// 示波器工程用它做「自动时基」（相当于真示波器的 trigger）：窗口取一个周期就恰好画出完整一张图。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const here = path.join(root, '.case-tmp', 'scope');
const { setAssetPcm, pcmSampleAt } = await import(pathToFileURL(path.join(root, 'src', 'objects', 'audio-pcm.js')).href);

const PROBE = [
  { name: 'Primer I 20s（图形）', file: '1.ogg', at: 20000 },
  { name: 'Primer II 18s（图形）', file: '2.ogg', at: 18000 },
  { name: 'Primer III 28s（署名）', file: '3.ogg', at: 28200 },
  { name: 'Primer III 24s（云）', file: '3.ogg', at: 24000 },
];

const entries = {};
for (const p of PROBE) {
  if (entries[p.file]) continue;
  const raw = fs.readFileSync(path.join(here, 'sections', p.file));
  const buf = await new AudioContext().decodeAudioData(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const chans = [];
  for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c));
  entries[p.file] = setAssetPcm(p.file, chans, buf.sampleRate, buf);
}

// lag 处的「对位距离」：沿这段取 K 个点，逐点比较位置差，返回 RMS
function distAt(e, prog, lag, K = 6) {
  let acc = 0;
  for (let j = 0; j < K; j++) {
    const off = lag * j / K;
    const dx = pcmSampleAt(e, prog - off, 0) - pcmSampleAt(e, prog - lag - off, 0);
    const dy = pcmSampleAt(e, prog - off, 1) - pcmSampleAt(e, prog - lag - off, 1);
    acc += dx * dx + dy * dy;
  }
  return Math.sqrt(acc / K);
}

const LANGS = [4, 6, 8, 10, 12, 14, 17, 20, 24, 28, 33, 40, 48, 58, 70, 85, 100, 120, 145, 175, 210, 250, 300, 360, 430, 520, 620, 750, 900, 1100, 1350];
for (const p of PROBE) {
  const e = entries[p.file];
  const rows = LANGS.map((lag) => `${lag}:${distAt(e, p.at, lag).toFixed(3)}`);
  const best = LANGS.map((lag) => [lag, distAt(e, p.at, lag)]).sort((a, b) => a[1] - b[1]).slice(0, 4);
  console.log(`${p.name}\n  距离 ${rows.join(' ')}\n  最近匹配: ${best.map(([l, d]) => `${l}ms(/${d.toFixed(3)})`).join(' ')}`);
}
process.exit(0);
