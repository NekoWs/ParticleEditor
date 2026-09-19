// 功能开关：暂停开发的功能集中在这里，代码保留、入口关闭。
import { describe, it, expect } from 'vitest';
import { GUIDE_ENABLED } from '../../src/state/features.js';

describe('功能开关', () => {
  it('GUIDE_ENABLED 是 boolean 且当前为 false（引导暂停开发）', () => {
    expect(typeof GUIDE_ENABLED).toBe('boolean');
    expect(GUIDE_ENABLED).toBe(false);
  });
});