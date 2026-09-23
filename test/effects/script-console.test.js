/* script-console.js：脚本层控制台缓冲（相邻合并、分级、上限、清空、按层分桶）。 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  consoleKey, consolePush, consoleLines, consoleRev, consoleClear, consoleHasError, clearAllConsoles,
} from '../../src/effects/script-console.js';

beforeEach(() => clearAllConsoles());

const texts = (k) => consoleLines(k).map(l => l.text);

describe('脚本层控制台缓冲', () => {
  it('相邻同文本合并计数（预览每帧重跑同一行不会堆成一片）', () => {
    const k = consoleKey('fx1', 0);
    consolePush(k, 'hello');
    consolePush(k, 'hello');
    consolePush(k, 'world');
    consolePush(k, 'hello');
    expect(consoleLines(k).map(l => [l.text, l.count])).toEqual([['hello', 2], ['world', 1], ['hello', 1]]);
  });

  it('多行文本按行拆分；级别不同不合并', () => {
    const k = consoleKey('fx1', 1);
    consolePush(k, 'a\nb', 'info');
    expect(texts(k)).toEqual(['a', 'b']);
    consolePush(k, 'b', 'error');
    expect(consoleLines(k).map(l => [l.text, l.kind])).toEqual([['a', 'info'], ['b', 'info'], ['b', 'error']]);
    expect(consoleHasError(k)).toBe(true);
  });

  it('不同层互不串（key = 效果 id + 层下标）', () => {
    consolePush(consoleKey('fx1', 0), 'zero');
    consolePush(consoleKey('fx1', 1), 'one');
    consolePush(consoleKey('fx2', 0), 'other');
    expect(texts(consoleKey('fx1', 0))).toEqual(['zero']);
    expect(texts(consoleKey('fx1', 1))).toEqual(['one']);
    expect(texts(consoleKey('fx2', 0))).toEqual(['other']);
    // 层下标缺省当 0（面板外的调用方可以只给效果 id）
    expect(consoleKey('fx9')).toBe('fx9:0');
  });

  it('版本号只在有变化时推进（面板按它短路重画）', () => {
    const k = consoleKey('fx1', 0);
    const r0 = consoleRev(k);
    consolePush(k, 'x');
    const r1 = consoleRev(k);
    expect(r1).toBeGreaterThan(r0);
    expect(consoleRev(k)).toBe(r1);
    consoleClear(k);
    expect(consoleRev(k)).toBeGreaterThan(r1);
    expect(consoleLines(k)).toEqual([]);
    expect(consoleHasError(k)).toBe(false);
  });

  it('超过上限丢最旧的；超长单行截断', () => {
    const k = consoleKey('fx1', 0);
    for (let i = 0; i < 300; i++) consolePush(k, 'line ' + i);
    const lines = consoleLines(k);
    expect(lines.length).toBe(250);
    expect(lines[lines.length - 1].text).toBe('line 299');

    const k2 = consoleKey('fx1', 1);
    consolePush(k2, 'y'.repeat(400));
    expect(consoleLines(k2)[0].text.length).toBeLessThanOrEqual(201);
  });

  it('clearAllConsoles 把全部层清掉（换工程用）', () => {
    consolePush(consoleKey('fx1', 0), 'a');
    consolePush(consoleKey('fx2', 3), 'b');
    clearAllConsoles();
    expect(consoleLines(consoleKey('fx1', 0))).toEqual([]);
    expect(consoleLines(consoleKey('fx2', 3))).toEqual([]);
  });
});