// 临时：统计案例工程里烘焙特征的真实数值范围，用来定脚本增益与单位。
import fs from 'node:fs';
import path from 'node:path';

const FILE = 'cases/音频调用解析案例.pdraw';
const doc = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const a = doc.audios[0];

const u16 = (b64) => {
  const b = Buffer.from(b64, 'base64');
  const out = new Uint16Array(b.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = b.readUInt16LE(i * 2);
  return out;
};
const u8 = (b64) => new Uint8Array(Buffer.from(b64, 'base64'));

const pct = (arr, p) => {
  const s = Array.from(arr).filter(Number.isFinite).sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
};
const stat = (name, arr) => console.log(`${name.padEnd(10)} mean=${(arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(4)} p50=${pct(arr, 0.5).toFixed(4)} p95=${pct(arr, 0.95).toFixed(4)} max=${pct(arr, 1).toFixed(4)}`);

const rms = u16(a.rms);
const peak = u16(a.peak);
const centroid = u16(a.centroid);
const rolloff = u8(a.rolloff);
const onset = u8(a.onset);

// 还原成脚本里 a.xxx 看到的量
const loud = Float64Array.from(rms, (v) => v / 65535);
const peakV = Float64Array.from(peak, (v) => v / 65535);
const onsetV = Float64Array.from(onset, (v) => v / 255 * a.onsetMax);
const centroidV = Float64Array.from(centroid, (v) => v / 65535 * 22050);
const rolloffV = Float64Array.from(rolloff, (v) => v / 255 * 22050);

console.log('hopCount', a.hopCount, 'durMs', a.durMs, 'onsetMax', a.onsetMax, 'bpm', a.bpm);
stat('a.loud', loud);
stat('a.peak', peakV);
stat('a.onset', onsetV);
stat('a.centroid', centroidV);
stat('a.rolloff', rolloffV);

const bands = u8(a.bands);
console.log('\n16 个对数频带（0..1 平均幅度）：');
for (let b = 0; b < 16; b++) {
  const col = new Float64Array(a.hopCount);
  for (let i = 0; i < a.hopCount; i++) col[i] = bands[i * 16 + b] / 255;
  const s = Array.from(col).sort((x, y) => x - y);
  console.log(`band[${String(b).padStart(2)}] mean=${(col.reduce((x, y) => x + y, 0) / col.length).toFixed(4)} p50=${s[Math.floor(s.length * 0.5)].toFixed(4)} p95=${s[Math.floor(s.length * 0.95)].toFixed(4)} max=${s[s.length - 1].toFixed(4)}`);
}