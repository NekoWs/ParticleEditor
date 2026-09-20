// 采样率/编码对比：同一段（片尾署名）分别用 48k / 96k / 192k 的 OGG 与原始 FLAC 比，
// 看哪个采样率还能把字画出来（示波器音乐的细节在高频，44.1k 会把笔画抹掉）。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const here = path.join(root, '.case-tmp', 'scope');
const { setAssetPcm } = await import(pathToFileURL(path.join(root, 'src', 'objects', 'audio-pcm.js')).href);
const { encodePNG } = await import(pathToFileURL(path.join(root, 'src', 'export', 'png.js')).href);
const FFMPEG = 'C:\\Program Files\\FFmpeg\\bin\\ffmpeg.exe';

const AT = 276.0, DUR = 0.25;          // 全局秒数（原始 FLAC 的时间轴）
const SR_LIST = [48000, 96000, 192000];
const QUALITY = process.env.SR_Q || '7';
const tmp = path.join(here, 'tmp');
fs.mkdirSync(tmp, { recursive: true });

const cases = [];
// 原始 FLAC（无损，192k）作为基准
cases.push({ label: 'FLAC 192k 无损', file: path.join(here, 'primer.flac'), at: AT, sr: 192000, lossless: true });
for (const sr of SR_LIST) {
  const out = path.join(tmp, `t${sr}.ogg`);
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-ss', String(AT - 1), '-t', String(DUR + 1),
    '-i', path.join(here, 'primer.flac'), '-ac', '2', '-ar', String(sr), '-c:a', 'libvorbis', '-q:a', QUALITY, '-y', out], { stdio: 'inherit' });
  cases.push({ label: `OGG ${sr / 1000}k q${QUALITY}`, file: out, at: 1.0, sr, size: fs.statSync(out).size });
}

const PANEL = 460;
const panels = [];
for (const c of cases) {
  const raw = fs.readFileSync(c.file);
  const buf = await new AudioContext().decodeAudioData(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const chans = [];
  for (let ch = 0; ch < buf.numberOfChannels; ch++) chans.push(buf.getChannelData(ch));
  const entry = setAssetPcm('t' + c.label, chans, buf.sampleRate, buf);
  const L = chans[0], R = chans[buf.numberOfChannels > 1 ? 1 : 0];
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
  console.log(`${c.label.padEnd(18)} 实际采样率 ${(buf.sampleRate / 1000).toFixed(0)}k  帧 ${n}` +
    `  高频能量(>20kHz, 相对): ${(highBandRatio(L, i0, n, buf.sampleRate)).toFixed(3)}` +
    (c.size ? `  文件 ${(c.size / 1024).toFixed(0)}KB/1.25s` : ''));
  panels.push(b);
  void entry;
}

// >20kHz 与全带能量的比值：粗略用「相邻样本差分的能量」当高频代理（越细的笔画差分越大）
function highBandRatio(ch, i0, n, rate) {
  let hi = 0, all = 0;
  for (let k = 1; k < n; k++) {
    const d = ch[i0 + k] - ch[i0 + k - 1];
    hi += d * d;
    all += ch[i0 + k] * ch[i0 + k];
  }
  void rate;
  return all > 0 ? hi / all : 0;
}

const W = PANEL * panels.length;
const out = new Uint8Array(W * PANEL * 4).fill(255);
panels.forEach((p, i) => {
  for (let y = 0; y < PANEL; y++) out.set(p.subarray(y * PANEL * 4, (y + 1) * PANEL * 4), (y * W + i * PANEL) * 4);
});
fs.writeFileSync(path.join(here, 'sr-test.png'), encodePNG(out, W, PANEL));
console.log('写出:', path.join(here, 'sr-test.png'), `${W}×${PANEL}`);
process.exit(0);
