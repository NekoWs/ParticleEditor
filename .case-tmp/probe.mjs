// 计时探针：单独量解码与首帧渲染的耗时，定位超时点。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { AudioContext } from 'node-web-audio-api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;
globalThis.window = { AudioContext, webkitAudioContext: AudioContext };

const t0 = Date.now();
const doc = JSON.parse(fs.readFileSync(path.join(root, 'cases', '音频调用解析案例.pdraw'), 'utf8'));
const raw = Buffer.from(doc.audioData[doc.audios[0].name], 'base64');
console.log('读盘 + parse', Date.now() - t0, 'ms');

const t1 = Date.now();
const ac = new AudioContext();
const buf = await ac.decodeAudioData(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
console.log('decodeAudioData', Date.now() - t1, 'ms →', buf.length, '帧 @', buf.sampleRate, 'Hz ×', buf.numberOfChannels, '声道');

const t2 = Date.now();
const channels = [];
for (let c = 0; c < buf.numberOfChannels; c++) channels.push(buf.getChannelData(c));
console.log('取声道视图', Date.now() - t2, 'ms');

const { setAssetPcm, pcmPeakAt, pcmSampleAt } = await import(src('objects/audio-pcm.js'));
setAssetPcm(doc.audios[0].id, channels, buf.sampleRate, buf);
const entry = channels;
const t3 = Date.now();
let acc = 0;
for (let i = 0; i < 100000; i++) acc += pcmSampleAt({ channels, rate: buf.sampleRate, channelCount: channels.length, frameCount: buf.length }, 58000 + (i % 30) * 0.25, i % 2);
console.log('10 万次单点采样', Date.now() - t3, 'ms', acc.toFixed(3));
const t4 = Date.now();
for (let i = 0; i < 1000; i++) acc += pcmPeakAt({ channels, rate: buf.sampleRate, channelCount: channels.length, frameCount: buf.length }, 58000, 0.25, i % 2);
console.log('1 千次窗口峰值', Date.now() - t4, 'ms');
if (ac.close) ac.close();