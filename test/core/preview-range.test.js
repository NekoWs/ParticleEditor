import { it, expect } from 'vitest';
import { playbackTime, previewRange, setPreviewRange, adjacentKeyTime, filterActions } from '../../src/state/preview-range.js';

it('工作区间限于本工程，跨越边界保留多余的毫秒，工程缩短时退出', () => {
  const file = {};
  const r = setPreviewRange(file, 110, 380, 550);
  expect(previewRange(file, 550)).toEqual(r);
  expect(playbackTime(0, 15, 550, false, r)).toEqual({ time: 125, playing: true });
  expect(playbackTime(370, 570, 550, false, r)).toEqual({ time: 130, playing: true });
  expect(previewRange(file, 360)).toBeNull();
  expect(setPreviewRange(file, 110, 110, 550)).toBeNull();
  setPreviewRange(file, 110, 380, 550);
  expect(previewRange({}, 550)).toBeNull();
  expect(playbackTime(370, 15, 380, false)).toEqual({ time: 380, playing: false });
  expect(playbackTime(370, 15, 380, true)).toEqual({ time: 5, playing: true });
});

it('跳帧以效果的开始时间为基准，包含折叠的层并越过相同时间的帧', () => {
  const scene = { time: 800, tracks: [{ kf: [[400], [900]] }], effects: [
    { start: 600, tracks: { x: { kf: [[100], [200]] } }, layers: [{ tracks: { y: { kf: [[200], [250]] } } }] },
  ] };
  expect(adjacentKeyTime(scene, -1, 1600)).toBe(700);
  expect(adjacentKeyTime(scene, 1, 1600)).toBe(850);
  scene.time = 850;
  expect(adjacentKeyTime(scene, 1, 1600)).toBe(900);
  scene.time = 900;
  expect(adjacentKeyTime(scene, 1, 1600)).toBe(1600);
});

it('可跨动作名称、模板 ID 和分组查找命令', () => {
  const actions = [{ name: '光谱星环', group: '插入模板', detail: 'spectral-orbit' }, { name: '聚焦画面', group: '命令' }];
  expect(filterActions(actions, ' SPECTRAL  模板 ')).toEqual(actions.slice(0, 1));
  expect(filterActions(actions, ' ')).toEqual(actions);
  expect(filterActions(actions, '其它')).toEqual([]);
});
