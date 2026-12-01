// 在 JDK 25 下离线执行平台和核心测试。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { playerRepoPath } from '../test/format/player-path.js';

const which = process.argv[2] || '';
const PLAYER = playerRepoPath();

if (which === 'player') {
  if (!PLAYER) { console.error('请用 PDRAW_PLAYER_DIR 指定播放端仓库，或将 ParticleDrawing 检出到编辑器的同级目录'); process.exit(1); }
  if (!fs.existsSync(PLAYER)) { console.error('播放端仓库不在：' + PLAYER); process.exit(1); }
  // JDK 25：系统默认 java 是 21，build.gradle 要 25 —— 找得到就自动指过去，找不到就报清楚
  const jdk = ['C:\\Program Files\\Zulu\\zulu-25', process.env.JAVA_HOME].filter(Boolean)
    .find(p => p && fs.existsSync(p));
  if (!jdk) { console.error('找不到 JDK 25：请设 JAVA_HOME（例：C:\\Program Files\\Zulu\\zulu-25）'); process.exit(1); }
  console.log('播放端:', PLAYER);
  console.log('JAVA_HOME:', jdk);
  const args = ['--offline', '--no-build-cache', '-Pkotlin.incremental=false', 'cleanTest', 'test'];
  const win = process.platform === 'win32';
  execFileSync(win ? 'cmd.exe' : './gradlew', win ? ['/d', '/c', 'gradlew.bat', ...args] : args, {
    cwd: PLAYER, stdio: 'inherit',
    env: { ...process.env, JAVA_HOME: jdk },
  });
  let total = 0, failed = 0;
  const build = path.join(PLAYER, 'build');
  for (const moduleBuild of [build, path.join(build, 'pdraw-core')]) {
    const dir = path.join(moduleBuild, 'test-results', 'test');
    const files = fs.readdirSync(dir).filter(x => x.endsWith('.xml'));
    if (!files.length) throw new Error('缺少播放端测试结果：' + dir);
    for (const f of files) {
      const xml = fs.readFileSync(path.join(dir, f), 'utf8');
      total += Number((xml.match(/tests="(\d+)"/) || [])[1] || 0);
      failed += Number((xml.match(/failures="(\d+)"/) || [])[1] || 0) + Number((xml.match(/errors="(\d+)"/) || [])[1] || 0);
    }
  }
  console.log(`播放端测试汇总：${total} 项、失败 ${failed}`);
  process.exit(total > 0 && failed === 0 ? 0 : 1);
}

console.log('用法：');
console.log('  node scripts/cross-repo.mjs player    在播放端跑测试（离线，自动指 JDK 25）');
console.log('播放端路径：', PLAYER || '(没找到)');
process.exit(which ? 1 : 0);
