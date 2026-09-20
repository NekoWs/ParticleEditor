// 无损（WAV PCM 16bit）在不同采样率下能不能保住笔画：与原始 FLAC 逐图对比。
// 结论决定工程里存什么格式/采样率（OGG 有损编码已经把署名笔画抹掉了）。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const here = path.join(root, '.case-tmp', 'scope');
const { encodePNG } = await import(pathToFileURL(path.join(root, 'src', 'export', 'png.js')).href);
const FFMPEG = 'C:\\Program Files\\FFmpeg\\bin\\ffmpeg.exe';

const AT = 276.0, DUR = 0.25;
const tmp = path.join(here, 'tmp');
fs.mkdirSync(tmp, { recursive: true });

const cases = [{ label: 'FLAC 192k 无损', file: path.join(here, 'primer.flac'), at: AT, note: '基准' }];
for (const sr of [48000, 96000, 192000]) {
  const out = path.join(tmp, `w${sr}.wav`);
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-ss', String(AT - 1), '-t', String(DUR + 1),
    '-i', path.join(here, 'primer.flac'), '-ac', '2', '-ar', String(sr), '-c:a', 'pcm_s16le', '-y', out], { stdio: 'inherit' });
  // 每 1 秒的体积 → 换成长 15s 的一段时大概多大
  cases.push({ label: `WAV ${sr / 1000}k 16bit`, file: out, at: 1.0, note: `${(fs.statSync(out).size / 1024 / 1024 / 1.25).toFixed(1)} MB/s` });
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
  console.log(`${c.label.padEnd(18)} 解码率 ${(buf.sampleRate / 1000).toFixed(0)}k  ${c.note}`);
  panels.push(b);
}

const W = PANEL * panels.length;
const out = new Uint8Array(W * PANEL * 4).fill(255);
panels.forEach((p, i) => {
  for (let y = 0; y < PANEL; y++) out.set(p.subarray(y * PANEL * 4, (y + 1) * PANEL * 4), (y * W + i * PANEL) * 4);
});
fs.writeFileSync(path.join(here, 'fmt-test.png'), encodePNG(out, W, PANEL));
console.log('写出:', path.join(here, 'fmt-test.png'), `${W}×${PANEL}`);
process.exit(0);
