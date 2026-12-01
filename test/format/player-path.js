// 跨仓门禁与测试共用播放端位置。显式设置优先，其次读取本地工作文档和同级仓库。
// 跨仓库测试共用；播放端不在本机时返回 null，调用方据此跳过而不是失败。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 仓库根 = 本文件往上两级（test/format/ → 根）；不用 process.cwd()，跑测试时的目录不影响结果
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FORMATS_MD = 'docs/work/formats.md';

/** 编辑器仓库根（测试里拼源文件路径用）。 */
export function editorRoot() { return ROOT; }

/** 从 formats.md 里取播放端仓库路径（路径里有空格，按文档的反引号取） */
export function playerRepoPath() {
  if (process.env.PDRAW_PLAYER_DIR) return path.resolve(process.env.PDRAW_PLAYER_DIR);
  const file = path.join(ROOT, FORMATS_MD);
  const md = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  for (const line of md.split(/\r?\n/)) {
    const m = line.match(/`([^`\r\n]*ParticleDrawing[^`\r\n]*)`/);
    if (m) return m[1];
  }
  const sibling = path.resolve(ROOT, '..', 'ParticleDrawing');
  return fs.existsSync(path.join(sibling, 'gradlew')) ? sibling : null;
}

/** 播放端仓库内的文件绝对路径；仓库不存在时返回 null。 */
export function playerFile(...segments) {
  const repo = playerRepoPath();
  if (!repo) return null;
  const original = path.join(repo, ...segments);
  if (fs.existsSync(original)) return original;
  const relative = segments.join('/').replaceAll('\\', '/');
  const roots = ['shared/core', 'platforms/neoforge-common', 'platforms/neoforge-26.3', 'platforms/neoforge-26.2'];
  for (const root of roots) {
    const candidate = path.join(repo, root, relative);
    if (fs.existsSync(candidate)) return candidate;
  }
  if (relative.startsWith('src/test/resources')) {
    return path.join(repo, 'shared/core/src/testFixtures/resources', relative.slice('src/test/resources'.length));
  }
  return original;
}

/** 播放端仓库内的测试夹具目录（.pdrawc / 程序对照文本都放这里）。 */
export function editorFixtureDir() {
  return playerFile('src', 'test', 'resources', 'editor-fixture');
}
