/* 跨仓工作流的两个命令（把只写在文档/注释里的配方变成可执行的东西）：
 *   node scripts/cross-repo.mjs fixture   重新生成播放端侧的跨仓夹具
 *   node scripts/cross-repo.mjs player    在播放端跑测试（离线）
 *
 * 为什么要脚本化：这两件事各有坑，靠人记迟早出错——
 *   · 夹具**必须用全精度**写坐标（写 toFixed(6) 会让播放端的全精度值显出 3e-7 的假偏差）；
 *   · 播放端**必须** `JAVA_HOME` 指向 JDK 25（系统默认 java 是 21，不改直接挂）；
 *   · 播放端**必须**带 `cleanTest`（不然 Gradle 报 `:test UP-TO-DATE` 而根本没跑）。
 * 播放端路径从 `AGENT.md` 里读（文档是唯一权威，别把 D 盘路径硬编码进脚本）。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

function playerPath() {
  const md = fs.readFileSync(path.join(ROOT, 'AGENT.md'), 'utf8');
  for (const line of md.split(/\r?\n/)) {
    const m = line.match(/`([^`\r\n]*ParticleDrawing[^`\r\n]*)`/);
    if (m) return m[1];
  }
  return null;
}

const which = process.argv[2] || '';
const PLAYER = playerPath();

if (which === 'fixture') {
  console.log('重新生成跨仓夹具（写进播放端测试资源）…');
  execFileSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', 'test/editor-fixture.test.js'], {
    cwd: ROOT, stdio: 'inherit',
    env: { ...process.env, UPDATE_FIXTURE: '1' },
  });
  console.log('✓ 夹具已更新。若播放端仓库在，请接着跑 `node scripts/cross-repo.mjs player`。');
  process.exit(0);
}

if (which === 'player') {
  if (!PLAYER) { console.error('AGENT.md 里找不到播放端路径（含 ParticleDrawing）'); process.exit(1); }
  if (!fs.existsSync(PLAYER)) { console.error('播放端仓库不在：' + PLAYER); process.exit(1); }
  // JDK 25：系统默认 java 是 21，build.gradle 要 25 —— 找得到就自动指过去，找不到就报清楚
  const jdk = ['C:\\Program Files\\Zulu\\zulu-25', process.env.JAVA_HOME].filter(Boolean)
    .find(p => p && fs.existsSync(p));
  if (!jdk) { console.error('找不到 JDK 25：请设 JAVA_HOME（例：C:\\Program Files\\Zulu\\zulu-25）'); process.exit(1); }
  console.log('播放端:', PLAYER);
  console.log('JAVA_HOME:', jdk);
  const gradlew = path.join(PLAYER, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
  // `cleanTest` 不能省：不加时 Gradle 会报 :test UP-TO-DATE 而**不真的跑**
  // Windows 上 `.bat` 不能直接 spawn，必须过 shell；而**路径里有空格**（…\IDEA Projects\…），
  // 过 shell 就必须自己加引号（否则报 "'D:\Backup\IDEA' is not recognized"）。
  const line = `"${gradlew}" --offline cleanTest test`;
  execFileSync(line, {
    cwd: PLAYER, stdio: 'inherit', shell: true,
    env: { ...process.env, JAVA_HOME: jdk },
  });
  const dir = path.join(PLAYER, 'build', 'test-results', 'test');
  let total = 0, failed = 0;
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.xml'))) {
      const xml = fs.readFileSync(path.join(dir, f), 'utf8');
      total += Number((xml.match(/tests="(\d+)"/) || [])[1] || 0);
      failed += Number((xml.match(/failures="(\d+)"/) || [])[1] || 0) + Number((xml.match(/errors="(\d+)"/) || [])[1] || 0);
    }
  }
  console.log(`播放端测试汇总：${total} 项、失败 ${failed}`);
  process.exit(failed === 0 ? 0 : 1);
}

console.log('用法：');
console.log('  node scripts/cross-repo.mjs fixture   重新生成跨仓夹具（写进播放端测试资源）');
console.log('  node scripts/cross-repo.mjs player    在播放端跑测试（离线，自动指 JDK 25）');
console.log('播放端路径（从 AGENT.md 读）：', PLAYER || '(没找到)');
process.exit(which ? 1 : 0);
