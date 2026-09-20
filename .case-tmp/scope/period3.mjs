// 片尾署名那一段：在更长的 lag 范围里找「整句重画一遍」的周期（触发式显示要用它对齐窗口）。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const here = path.join(root, '.case-tmp', 'scope');
const { setAssetPcm, pcmSampleAt } = await import(pathToFileURL(path.join(root, 'src', 'objects', 'audio-pcm.js')).href);

const raw = fs.readFileSync(path.join(here, 'sections', '3.wav'));
const buf = await new AudioContext().decodeAudioData(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
const chans = [];
for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c));
const e = setAssetPcm('t', chans, buf.sampleRate, buf);
console.log('解码率', (buf.sampleRate / 1000).toFixed(0) + 'kHz');

function dist(prog, lag, K = 8) {
  let acc = 0;
  for (let j = 0; j < K; j++) {
    const off = lag * j / K;
    const dx = pcmSampleAt(e, prog - off, 0) - pcmSampleAt(e, prog - lag - off, 0);
    const dy = pcmSampleAt(e, prog - off, 1) - pcmSampleAt(e, prog - lag - off, 1);
    acc += dx * dx + dy * dy;
  }
  return Math.sqrt(acc / K);
}

for (const at of [10000, 10200, 10500]) {
  const found = [];
  for (let lag = 6; lag <= 1500; lag += 2) found.push([lag, dist(at, lag)]);
  found.sort((a, b) => a[1] - b[1]);
  console.log(`III local ${at}ms 最小距离前 8：` + found.slice(0, 8).map(([l, d]) => `${l}ms/${d.toFixed(4)}`).join('  '));
  // 也看看 1500ms 内的「次高结构」：每 100ms 一个采样点
  const rows = [];
  for (let lag = 100; lag <= 1500; lag += 100) rows.push(`${lag}:${dist(at, lag).toFixed(3)}`);
  console.log('   每 100ms 的距离: ' + rows.join(' '));
}
process.exit(0);
