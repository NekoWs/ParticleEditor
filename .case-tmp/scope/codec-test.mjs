// 编码方案对比（片尾署名的笔画是最难的素材）：
// 目标是「整个 5:56 都放进去」且体积能让编辑器打开，所以要看 Vorbis 高码率能不能保住笔画。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const here = path.join(root, '.case-tmp', 'scope');
const { encodePNG } = await import(pathToFileURL(path.join(root, 'src', 'export', 'png.js')).href);
const FFMPEG = 'C:\\Program Files\\FFmpeg\\bin\\ffmpeg.exe';

const AT = 276.0, DUR = 0.25, TOTAL_S = 356;
const tmp = path.join(here, 'tmp');
fs.mkdirSync(tmp, { recursive: true });

const cases = [
  { label: 'FLAC 192k 无损(基准)', file: path.join(here, 'primer.flac'), at: AT },
  { label: 'WAV 96k 无损', file: path.join(tmp, 'w96.wav'), at: 1.0, gen: ['-ac', '2', '-ar', '96000', '-c:a', 'pcm_s16le'] },
  { label: 'OGG 192k q10', file: path.join(tmp, 'o192q10.ogg'), at: 1.0, gen: ['-ac', '2', '-ar', '192000', '-c:a', 'libvorbis', '-q:a', '10'] },
  { label: 'OGG 96k q10', file: path.join(tmp, 'o96q10.ogg'), at: 1.0, gen: ['-ac', '2', '-ar', '96000', '-c:a', 'libvorbis', '-q:a', '10'] },
  { label: 'OGG 192k q6', file: path.join(tmp, 'o192q6.ogg'), at: 1.0, gen: ['-ac', '2', '-ar', '192000', '-c:a', 'libvorbis', '-q:a', '6'] },
];

for (const c of cases) {
  if (!c.gen) continue;
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-ss', String(AT - 1), '-t', String(DUR + 1),
    '-i', path.join(here, 'primer.flac'), ...c.gen, '-y', c.file], { stdio: 'inherit' });
  // 按这段的码率估算整曲体积
  const perSec = fs.statSync(c.file).size / (DUR + 1);
  c.note = `整曲约 ${(perSec * TOTAL_S / 1024 / 1024).toFixed(0)} MB`;
}

const PANEL = 460;
const panels = [];
for (const c of cases) {
  const raw = fs.readFileSync(c.file);
  const buf = await new AudioContext().decodeAudioData(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const L = buf.getChannelData(0), R = buf.getChannelData(buf.numberOfChannels > 1 ? 1 : 0);
  const i0 = Math.round(c.at * buf.sampleRate), n = Math.round(DUR * buf.sampleRate);
  const b = new Uint8Array(PANEL * PANEL * 4);
  for (let i = 0; i < PANEL * PANEL; i++) { b[i * 4] = 4; b[i * 4 + 1] = 10; b[i * 4 + 2] = 6; b[i * 4 + 3] = 255; }
  const C = PANEL / 2, R_ = PANEL * 0.46;
  for (let k = 0; k < n; k++) {
    const x = Math.round(C + L[i0 + k] * R_), y = Math.round(C - R[i0 + k] * R_);
    if (x < 0 || y < 0 || x >= PANEL || y >= PANEL) continue;
    const i = (y * PANEL + x) * 4;
    b[i] = Math.min(255, b[i] + 26); b[i + 1] = Math.min(255, b[i + 1] + 34); b[i + 2] = Math.min(255, b[i + 2] + 24);
  }
  console.log(`${c.label.padEnd(22)} ${c.note || ''}`);
  panels.push(b);
}

const W = PANEL * panels.length;
const out = new Uint8Array(W * PANEL * 4).fill(255);
panels.forEach((p, i) => {
  for (let y = 0; y < PANEL; y++) out.set(p.subarray(y * PANEL * 4, (y + 1) * PANEL * 4), (y * W + i * PANEL) * 4);
});
fs.writeFileSync(path.join(here, 'codec-test.png'), encodePNG(out, W, PANEL));
console.log('写出:', path.join(here, 'codec-test.png'));
process.exit(0);
