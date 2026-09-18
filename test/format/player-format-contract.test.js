/* 编辑器与播放端保持一致（跨仓库自动核对）：这是「编辑器能导、游戏里读不了」唯一能被自动抓住的地方。
 * 播放端路径从 formats.md 里读；文档路径删掉或改错时这条测试会提醒。
 * 播放端不在本机时跳过而不是失败，绝不制造误报失败。 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { PDRAWC_MAGIC, PDRAWC_VERSION } from '../../src/export/pdrawc.js';
import { SCRIPT_FUNCTION_NAMES } from '../../src/script/script-lang.js';

const ROOT = process.cwd();

/** 从 formats.md 里取播放端仓库路径（以文档为准，别把路径硬编码进测试） */
function playerPathFromAgentMd() {
  const md = fs.readFileSync(path.join(ROOT, 'docs/work/formats.md'), 'utf8');
  for (const line of md.split(/\r?\n/)) {
    // 路径里有空格（IDEA Projects），按文档里的反引号取，别用「到空白为止」
    const m = line.match(/`([^`\r\n]*ParticleDrawing[^`\r\n]*)`/);
    if (m) return m[1];
  }
  return null;
}

const PLAYER = playerPathFromAgentMd();
const READER = PLAYER
  ? path.join(PLAYER, 'src', 'main', 'kotlin', 'work', 'nekow', 'particledrawing', 'animation', 'PdrawcReader.kt')
  : null;
const RUNTIME = PLAYER
  ? path.join(PLAYER, 'src', 'main', 'kotlin', 'work', 'nekow', 'particledrawing', 'animation', 'script', 'ScriptRuntime.kt')
  : null;
const havePlayer = !!(READER && fs.existsSync(READER) && RUNTIME && fs.existsSync(RUNTIME));

describe('formats.md 里记着播放端路径', () => {
  it('能解析出路径（路径以文档为准，改动它要同步测试）', () => {
    expect(PLAYER, 'formats.md 里应当写着播放端仓库路径（含 ParticleDrawing）').toBeTruthy();
  });
});

describe.skipIf(!havePlayer)('与播放端保持一致', () => {
  const reader = havePlayer ? fs.readFileSync(READER, 'utf8') : '';
  const runtime = havePlayer ? fs.readFileSync(RUNTIME, 'utf8') : '';

  it('魔数一致（PDC1）', () => {
    const m = reader.match(/MAGIC\s*=\s*byteArrayOf\(([^)]*)\)/);
    expect(m, '播放端应当固定魔数').toBeTruthy();
    const bytes = m[1].split(',').map(s => Number(s.trim())).filter(v => Number.isFinite(v));
    expect(bytes).toEqual([...PDRAWC_MAGIC]);
  });

  it('可接受的版本范围比播放端宽：播放端还是严格相等（A3 未做的那半，这里记着）', () => {
    // 编辑器已按版本范围（高于当前照读、低于下限报错）；播放端仍是严格相等，于是新包在旧播放端整包失败。
    // 直接读源码判定；播放端改成范围后这条会失败，提示改成两边都要一致的检查。
    const strictEquality = /if \(version != VERSION\)/.test(reader);
    expect(
      strictEquality,
      '播放端的版本检查看起来已经不再是硬相等了——很好，但那意味着这条测试该改成「两端窗口一致」的双向断言，请更新它',
    ).toBe(true);
    // 顺带把两端的常量摆在一起，改任何一个都能从失败信息里直接看到
    const playerVersion = Number((reader.match(/const val VERSION\s*=\s*(\d+)/) || [])[1]);
    expect(playerVersion).toBe(PDRAWC_VERSION);
    expect(PDRAWC_VERSION).toBeGreaterThan(0);
  });

  it('格式版本一致（改一个必须改另一个）', () => {
    const m = reader.match(/const val VERSION\s*=\s*(\d+)/);
    expect(m, '播放端应当固定 VERSION').toBeTruthy();
    expect(Number(m[1])).toBe(PDRAWC_VERSION);
  });

  it('内建函数名单逐个相同（「只用现有内建」这条硬约束的真凭据）', () => {
    const m = runtime.match(/BUILTINS\s*=\s*setOf\(([\s\S]*?)\r?\n\s*\)/);
    expect(m, '播放端应当有 BUILTINS 名单').toBeTruthy();
    const names = [...m[1].matchAll(/"([^"]+)"/g)].map(x => x[1]);
    expect(names.length).toBeGreaterThan(0);
    const editor = [...SCRIPT_FUNCTION_NAMES];
    const missingInPlayer = editor.filter(n => !names.includes(n));
    const missingInEditor = names.filter(n => !editor.includes(n));
    expect(missingInPlayer, `编辑器有、播放端没有：${missingInPlayer.join(', ')}`).toEqual([]);
    expect(missingInEditor, `播放端有、编辑器没有：${missingInEditor.join(', ')}`).toEqual([]);
  });

  it('body 段顺序一致（读端按固定顺序解析，顺序错=读不了）', () => {
    // 播放端按 varint 计数依次读：贴图 → 粒子 → 组 → 组 UV → 函数 → 摄像机 → 文字 → 音频
    const order = [];
    const kinds = [
      ['tex', /val texCount = br\.varint\(\)/],
      ['particle', /val particleCount = br\.varint\(\)/],
      ['group', /val groupCount = br\.varint\(\)/],
      ['groupUV', /val groupUVCount = br\.varint\(\)/],
      ['fx', /val fxCount = br\.varint\(\)/],
      ['camera', /val camCount = br\.varint\(\)/],
      ['text', /val textCount = br\.varint\(\)/],
    ];
    for (const [name, re] of kinds) {
      const i = reader.search(re);
      expect(i, `播放端读取顺序里找不到 ${name}`).toBeGreaterThan(-1);
      order.push([name, i]);
    }
    const sorted = [...order].sort((a, b) => a[1] - b[1]).map(x => x[0]);
    expect(sorted).toEqual(['tex', 'particle', 'group', 'groupUV', 'fx', 'camera', 'text']);

    // 编辑器写端：同一批段的数量 varint 必须按同一顺序出现
    const writer = fs.readFileSync(path.join(ROOT, 'src', 'export', 'pdrawc.js'), 'utf8');
    const wOrder = [
      ['tex', writer.indexOf('w.varint(texNames.length)')],
      ['particle', writer.indexOf('w.varint(particles.length)')],
      ['group', writer.indexOf('w.varint(groupNames.length)')],
      ['groupUV', writer.indexOf('w.varint(groupUVEntries.length)')],
      ['camera', writer.indexOf('w.varint(cameras.length)')],
      ['text', writer.indexOf('w.varint(texts.length)')],
      ['audio', writer.indexOf('w.varint(audios.length)')],
    ];
    for (const [name, idx] of wOrder) expect(idx, `编辑器写端找不到 ${name} 段`).toBeGreaterThan(-1);
    const wSorted = [...wOrder].sort((a, b) => a[1] - b[1]).map(x => x[0]);
    expect(wSorted).toEqual(['tex', 'particle', 'group', 'groupUV', 'camera', 'text', 'audio']);
  });
});
