// 量 onset（谱通量）列的实际范围：真实音乐 + 两个案例工程里存着的那份列。
// 用途：文档（pdraw-format.md / pdrawc-format.md / script-lang-spec.md）里写分位值时以本脚本的输出为准；
// 案例工程重烘焙前后也用它核对「列里到底是不是新版算法」。
//
// 依赖（不进 package.json）：npm install --no-save node-web-audio-api；用后 npm prune。
// 用法：node .case-tmp/onset-range.mjs [音频路径]
//noinspection DuplicatedCode
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
//noinspection NpmUsedModulesInstalled
import { AudioContext, OfflineAudioContext } from 'node-web-audio-api';

globalThis.window = { AudioContext, webkitAudioContext: AudioContext };
globalThis.OfflineAudioContext = OfflineAudioContext;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => pathToFileURL(path.join(root, 'src', p)).href;
const { decodeToMono44100, analyzeSamples } = await import(src('objects/audio-analysis.js'));
const { unpackProject } = await import(src('project/project-file.js'));
const { base64ToBytes } = await import(src('export/crypto.js'));

function pct(sorted, p) { return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]; }
function report(name, arr) {
  const s = Array.from(arr).filter(Number.isFinite).sort((a, b) => a - b);
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  const f = (x) => x.toFixed(4);
  console.log(`${name.padEnd(28)} n=${String(s.length).padStart(6)}  p50=${f(pct(s, 0.5))}  p90=${f(pct(s, 0.9))}  p99=${f(pct(s, 0.99))}  max=${f(pct(s, 1))}  mean=${f(mean)}`);
}

// 案例工程里存着的 onset 列（u8 → ×onsetMax 还原成脚本里 a.onset 读到的值）
function storedOnset(file) {
  const { doc } = unpackProject(new Uint8Array(fs.readFileSync(file)));
  const a = doc.audios[0];
  const bytes = base64ToBytes(a.onset);
  const scale = a.onsetMax || 1;
  return { name: a.name, onsetMax: a.onsetMax, bpm: a.bpm, hopCount: a.hopCount, values: Array.from(bytes, (b) => (b / 255) * scale) };
}

console.log('=== 案例工程里存着的 onset 列（旧标定时 max 是几十上百）===');
for (const label of ['音频调用解析案例.pdraw', '示波器（示波器音乐冠军）.pdraw']) {
  const file = path.join(root, 'cases', label);
  if (!fs.existsSync(file)) { console.log(label, '（不存在）'); continue; }
  const s = storedOnset(file);
  console.log(`${label}  资产「${s.name}」 bpm=${s.bpm} hopCount=${s.hopCount} onsetMax=${s.onsetMax}`);
  report('  列内容', s.values);
}

// 真实音乐：跑一遍当前 src 的分析（案例一那首）
const track = process.argv[2] || path.join(os.homedir(), 'Downloads', 'Taishi - Strayer.ogg');
if (fs.existsSync(track)) {
  console.log(`\n=== 真实音乐 ${path.basename(track)}（当前 src 算法，44.1kHz 单声道）===`);
  const samples = await decodeToMono44100(new Uint8Array(fs.readFileSync(track)));
  const t0 = Date.now();
  const cols = await analyzeSamples(samples);
  report('谱通量 onset', cols.onset);
  console.log(`  （时长 ${(samples.length / 44100).toFixed(1)}s，hop ${cols.onset.length}，分析用时 ${Date.now() - t0}ms）`);
} else {
  console.log('\n（跳过整曲分析：找不到音频', track, '）');
}
process.exit(0);
