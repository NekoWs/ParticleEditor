import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodePdrawc } from '../../src/export/pdrawc.js';
import { createPreviewRunner } from '../../src/script/preview-runtime.js';
import { editorFixtureDir, playerRepoPath } from './player-path.js';

const repo = playerRepoPath();
describe.skipIf(!repo || !existsSync(repo))('morph 的跨仓行为契约', () => {
  it('编辑器从同一份签名动画逐帧复现播放端夹具的粒子位置', async () => {
    const dir = editorFixtureDir();
    const animation = await decodePdrawc(readFileSync(path.join(dir, 'morph-preview.pdrawc')));
    const frames = JSON.parse(readFileSync(path.join(dir, 'morph-preview.json'), 'utf8'));
    const runners = animation.functions.map((fn) => createPreviewRunner(fn.source, fn));
    for (const { timeMs, positions } of frames) {
      const got = Object.fromEntries(animation.functions.flatMap((fn, i) => {
        if (timeMs < fn.st) return [];
        return runners[i].advanceTo(timeMs - fn.st).particles.map((p) => [`fx${i}:p${p.index}`, p.pos]);
      }));
      expect(Object.keys(got).sort(), `${timeMs}ms 粒子集合`).toEqual(Object.keys(positions).sort());
      for (const [id, pos] of Object.entries(positions)) {
        for (let axis = 0; axis < 3; axis++) {
          expect(got[id][axis], `${timeMs}ms ${id} axis ${axis}`).toBeCloseTo(pos[axis], 8);
        }
      }
    }
  });
});
