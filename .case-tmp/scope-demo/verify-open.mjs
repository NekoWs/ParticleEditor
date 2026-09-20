// 验证容器 + 直接 WAV 采样这条链：打开耗时、内存占用、样点是否正确。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;
const FILE = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'cases', '示波器（示波器音乐冠军）.pdraw');

const { unpackProject } = await import(src('project/project-file.js'));
const { parseWav } = await import(src('objects/wav-pcm.js'));
const { setAssetWavPcm, pcmSampleAt, pcmPeakAt } = await import(src('objects/audio-pcm.js'));

const t0 = Date.now();
const bytes = new Uint8Array(fs.readFileSync(FILE));
const tRead = Date.now();
const { doc, audio } = unpackProject(bytes);
const tUnpack = Date.now();
const a = doc.audios[0];
const wav = parseWav(audio.get(a.id));
const tParse = Date.now();
setAssetWavPcm(a.id, audio.get(a.id), wav);

console.log(`读文件 ${(bytes.length / 1024 / 1024).toFixed(1)}MB：${tRead - t0}ms`);
console.log(`解容器（zip 索引 + JSON.parse）：${tUnpack - tRead}ms`);
console.log(`解析 WAV 头：${tParse - tUnpack}ms   （没有 decodeAudioData，没有 Float32 PCM）`);
console.log(`音频：${wav.channels} 声道 @ ${wav.rate}Hz  ${(wav.frames / wav.rate).toFixed(1)}s  ${wav.bits}bit`);
const entry = { wav: true, bytes: audio.get(a.id), wavInfo: wav, rate: wav.rate, channelCount: wav.channels, frameCount: wav.frames, durationMs: (wav.frames / wav.rate) * 1000 };
for (const ms of [5000, 20000, 276000, 276200]) {
  const l = pcmSampleAt(entry, ms, 0), r = pcmSampleAt(entry, ms, wav.channels > 1 ? 1 : 0);
  console.log(`  ${(ms / 1000).toFixed(1)}s  左=${l.toFixed(4)} 右=${r.toFixed(4)}  20ms 峰值=${pcmPeakAt(entry, ms, 20, 0).toFixed(4)}`);
}
const heap = process.memoryUsage();
console.log(`进程内存：rss ${(heap.rss / 1024 / 1024).toFixed(0)}MB（其中音频字节 ${(bytes.length / 1024 / 1024).toFixed(0)}MB，无解码 PCM）`);
process.exit(0);
