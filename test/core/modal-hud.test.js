/* 模态 HUD 的纯计算层（§13.1.1）：吸附规则、圆盘几何、读数规格。
 * 约束：Ctrl 吸附到整数度；指针/弧与读数必须同一角度；读数不能出现 "-0" 或吸附前残留小数。 */
import { describe, it, expect } from 'vitest';

import {
  snapModifier, snapAngle, snapDistance, snapScale, normalizeDeg,
  dialPoint, dialTicks, dialLabels, dialArcPoints, dialNeedle, formatValue, hudSpec,
  SNAP_ROT_DEG, SNAP_ROT_COARSE_DEG, SNAP_MOVE_STEP, SNAP_SCALE_STEP,
  DIAL_RADIUS_PX, DIAL_TICK_MAJOR, DIAL_TICK_MINOR, DIAL_MAJOR_EVERY, DIAL_MINOR_EVERY,
} from '../../src/viewport/hud-math.js';

describe('吸附开关', () => {
  it('只有 Ctrl 起作用', () => {
    expect(snapModifier({}).active).toBe(false);
    expect(snapModifier({ shift: true }).active).toBe(false);
    expect(snapModifier({ ctrl: true }).active).toBe(true);
    expect(snapModifier({ ctrl: true, shift: true }).fine).toBe(true);
  });
});

describe('角度吸附（Ctrl → 整数度）', () => {
  it('Ctrl 把任意角度吸到整数度', () => {
    expect(snapAngle(37.4, { ctrl: true }).value).toBe(37);
    expect(snapAngle(37.6, { ctrl: true }).value).toBe(38);
    expect(snapAngle(-0.4, { ctrl: true }).value).toBe(-0);
    expect(SNAP_ROT_DEG).toBe(1);
  });

  it('不按 Ctrl 时原样返回，并标明未吸附', () => {
    const r = snapAngle(37.4, {});
    expect(r.value).toBe(37.4);
    expect(r.snapped).toBe(false);
    expect(snapAngle(37.4, { shift: true }).snapped).toBe(false);
  });

  it('Ctrl+Shift 用粗档（15°）', () => {
    expect(snapAngle(37.4, { ctrl: true, shift: true }).value).toBe(30);
    expect(snapAngle(38, { ctrl: true, shift: true }).value).toBe(45);
    expect(SNAP_ROT_COARSE_DEG).toBe(15);
  });

  it('同一值再吸附一遍结果不变（读数不会抖）', () => {
    const once = snapAngle(37.4, { ctrl: true }).value;
    expect(snapAngle(once, { ctrl: true }).value).toBe(once);
  });
});

describe('距离与缩放吸附', () => {
  it('位置吸附到 1 个世界单位；Ctrl+Shift 到 0.1', () => {
    expect(snapDistance(3.7, { ctrl: true }).value).toBe(4);
    expect(snapDistance(3.74, { ctrl: true, shift: true }).value).toBeCloseTo(3.7, 10);
    expect(SNAP_MOVE_STEP).toBe(1);
  });

  it('缩放吸附到 0.1；不会吸到 0 或负数', () => {
    expect(snapScale(1.24, { ctrl: true }).value).toBeCloseTo(1.2, 10);
    expect(snapScale(1.26, { ctrl: true }).value).toBeCloseTo(1.3, 10);
    expect(snapScale(0.01, { ctrl: true }).value).toBeCloseTo(SNAP_SCALE_STEP, 10);
    expect(snapScale(-5, { ctrl: true }).value).toBeGreaterThan(0);
  });

  it('不按 Ctrl 时不动', () => {
    expect(snapDistance(3.7, {}).value).toBe(3.7);
    expect(snapScale(1.234, {}).value).toBe(1.234);
  });
});

describe('角度折算到 (-180, 180]', () => {
  it('折到 (-180, 180]', () => {
    expect(normalizeDeg(0)).toBe(0);
    expect(normalizeDeg(90)).toBe(90);
    expect(normalizeDeg(180)).toBe(180);
    expect(normalizeDeg(190)).toBe(-170);
    expect(normalizeDeg(370)).toBe(10);
    expect(normalizeDeg(-370)).toBe(-10);
    expect(normalizeDeg(-180)).toBe(180);
  });

  it('没有 -0', () => {
    expect(Object.is(normalizeDeg(-0), 0)).toBe(true);
    expect(Object.is(normalizeDeg(360), 0)).toBe(true);
  });
});

describe('圆盘几何（画在旋转平面里的 3D 盘）', () => {
  it('0° 在局部 +X、逆时针为正 —— 与算角度用的 u/v 方向一致', () => {
    // 盘的局部 X 就是 u、局部 Y 就是 v，和 interaction.js 的 atan2(·v, ·u) 是同一套方向，不一致指针会指错方向
    const zero = dialPoint(0, 10);
    expect(zero.x).toBeCloseTo(10, 6);
    expect(zero.y).toBeCloseTo(0, 6);
    const ninety = dialPoint(90, 10);
    expect(ninety.x).toBeCloseTo(0, 6);
    expect(ninety.y).toBeCloseTo(10, 6);
  });

  it('刻度覆盖一整圈，主次分明且主刻度更长', () => {
    const ticks = dialTicks();
    expect(ticks.length).toBe(360 / DIAL_MINOR_EVERY);
    const majors = ticks.filter(t => t.major);
    expect(majors.length).toBe(360 / DIAL_MAJOR_EVERY);
    for (const t of ticks) {
      const len = Math.hypot(t.x1 - t.x2, t.y1 - t.y2);
      expect(len).toBeCloseTo(t.major ? DIAL_TICK_MAJOR : DIAL_TICK_MINOR, 6);
    }
    // 0° 必须是主刻度
    expect(ticks[0].deg).toBe(0);
    expect(ticks[0].major).toBe(true);
  });

  it('刻度从外缘向内画（不越过圆心）', () => {
    for (const t of dialTicks()) {
      const outer = Math.hypot(t.x1, t.y1);
      const inner = Math.hypot(t.x2, t.y2);
      expect(outer).toBeCloseTo(1, 6);
      expect(inner).toBeGreaterThan(0);
      expect(inner).toBeLessThan(outer);
    }
  });

  it('度数字标只在四个正方向、且在盘内侧', () => {
    const labels = dialLabels();
    expect(labels.length).toBe(360 / 90);
    expect(labels.map(l => l.text)).toEqual(['0', '90', '180', '270']);
    for (const l of labels) expect(Math.hypot(l.x, l.y)).toBeLessThan(1);
  });

  it('指针在角度处，内端留出圆心空隙', () => {
    const n = dialNeedle(0, 1);
    expect(n.x1).toBeGreaterThan(0);
    expect(n.y1).toBeCloseTo(0, 6);
    expect(n.x2).toBeGreaterThan(n.x1);
    expect(n.x2).toBeLessThan(1);
  });

  it('弧按**实际扫过的角**细分，跨度就是读数', () => {
    // 转 270° 就画 270° 的弧（不会改成短弧）
    const long = dialArcPoints(0, 270, 1);
    const short = dialArcPoints(0, -90, 1);
    expect(long.length).toBeGreaterThan(short.length);
    expect(long.length).toBeGreaterThan(270 / 6);
    // 首点与末点分别落在起点与终点角度上
    expect(long[0][0]).toBeCloseTo(1, 6);
    expect(long[0][1]).toBeCloseTo(0, 6);
    expect(long[long.length - 1][0]).toBeCloseTo(dialPoint(270, 1).x, 6);
    expect(long[long.length - 1][1]).toBeCloseTo(dialPoint(270, 1).y, 6);
  });

  it('角度为 0 或非法时不给弧（空点列让 Line 什么都不画）', () => {
    expect(dialArcPoints(0, 0, 1)).toEqual([]);
    expect(dialArcPoints(10, 10, 1)).toEqual([]);
    expect(dialArcPoints(0, NaN, 1)).toEqual([]);
  });

  it('屏幕半径目标是一个像素值（3D 盘按它折算世界缩放）', () => {
    expect(DIAL_RADIUS_PX).toBeGreaterThan(20);
    expect(DIAL_RADIUS_PX).toBeLessThan(200);
  });
});

describe('数值格式', () => {
  it('吸附时给整数/短小数（读数要稳），自由时给足精度', () => {
    expect(formatValue('rotate', 45, true)).toBe('45');
    expect(formatValue('rotate', 45.27, false)).toBe('45.3');
    expect(formatValue('move', 3, true)).toBe('3');
    expect(formatValue('move', 3.14159, false)).toBe('3.142');
    expect(formatValue('scale', 1.2, true)).toBe('1.20');
    expect(formatValue('scale', 1.23456, false)).toBe('1.235');
  });

  it('不出现 "-0" 这种看着像 bug 的读数', () => {
    expect(formatValue('rotate', -0, true)).toBe('0');
    expect(formatValue('rotate', -0.02, false)).toBe('0.0');
    expect(formatValue('move', -0, false)).toBe('0.000');
  });

  it('尺寸（交互式新建）两位小数就够，吸附后一位', () => {
    expect(formatValue('size', 1.23456, false)).toBe('1.23');
    expect(formatValue('size', 2, true)).toBe('2.0');
  });
});

describe('HUD 规格', () => {
  it('旋转：读数与轴向都进句子，几何不再由规格产出', () => {
    const s = hudSpec('rotate', { value: 37.4, mods: { ctrl: true }, axis: 'X' });
    expect(s.valueText).toBe('37');
    expect(s.snapped).toBe(true);
    expect(s.textKey).toBe('hud.rotateAxis');
    expect(s.textArgs).toEqual(['X', '37']);
    expect(s.value).toBe(37);
    expect(s.dial).toBeUndefined();
  });

  it('旋转：不按 Ctrl 时读数带小数、不给粗刻度', () => {
    const s = hudSpec('rotate', { value: 37.44, mods: {} });
    expect(s.valueText).toBe('37.4');
    expect(s.snapped).toBe(false);
    expect(s.textKey).toBe('hud.rotate');
    expect(s.textArgs).toEqual(['37.4']);
  });

  it('几何不再挂在读数规格上（盘已搬到场景里，规格只留数值）', () => {
    for (const kind of ['move', 'rotate', 'scale']) {
      expect(hudSpec(kind, { value: 10 }).dial).toBeUndefined();
    }
  });

  it('移动/缩放的键名与单位', () => {
    const mv = hudSpec('move', { value: 3.7, mods: { ctrl: true }, axis: 'Z' });
    expect(mv.textKey).toBe('hud.moveAxis');
    expect(mv.valueText).toBe('4');
    expect(mv.unitKey).toBe('hud.unitWorld');
    const sc = hudSpec('scale', { value: 1.24, mods: { ctrl: true } });
    expect(sc.textKey).toBe('hud.scale');
    expect(sc.valueText).toBe('1.20');
    expect(sc.unitKey).toBe('hud.unitTimes');
  });

  it('未知/缺失数值不产生 NaN 读数', () => {
    for (const kind of ['move', 'rotate', 'scale']) {
      const s = hudSpec(kind, { value: undefined });
      expect(s.valueText).not.toContain('NaN');
      expect(s.value).toBe(0);
    }
  });

  it('吸附标记会如实上报（UI 靠它显示「已吸附」）', () => {
    expect(hudSpec('rotate', { value: 12, mods: { ctrl: true } }).snapped).toBe(true);
    expect(hudSpec('rotate', { value: 12, mods: {} }).snapped).toBe(false);
  });
});

describe('模态中直接输入数值（Blender 的 R 4 5 回车）', () => {
  it('读数**原样显示输入的字符**，不替他格式化', () => {
    const s = hudSpec('rotate', { typed: '4.' });
    expect(s.valueText).toBe('4.');
    expect(s.typing).toBe(true);
    expect(hudSpec('rotate', { typed: '45' }).valueText).toBe('45');
    expect(hudSpec('move', { typed: '-12.5' }).valueText).toBe('-12.5');
  });

  it('输入的值不吸附（键盘输入本身就是精确值）', () => {
    const s = hudSpec('rotate', { typed: '37.4', mods: { ctrl: true } });
    expect(s.snapped).toBe(false);
    expect(s.value).toBe(37.4);
  });

  it('只输了一个负号时不产生 NaN', () => {
    for (const kind of ['move', 'rotate', 'scale']) {
      const s = hudSpec(kind, { typed: '-' });
      expect(s.value).toBe(0);
      expect(s.valueText).toBe('-');
      expect(s.valueText).not.toContain('NaN');
    }
  });

  it('typing 标记与 snapped 互斥（UI 靠它们决定边框颜色）', () => {
    expect(hudSpec('rotate', { typed: '45', mods: { ctrl: true } }).typing).toBe(true);
    expect(hudSpec('rotate', { value: 45, mods: { ctrl: true } }).typing).toBe(false);
  });

  it('输入态下取值就是输入的度数（盘按这个值转）', () => {
    const s = hudSpec('rotate', { typed: '90' });
    expect(s.value).toBe(90);
    expect(s.typing).toBe(true);
    const p = dialPoint(s.value, 1);
    expect(p.x).toBeCloseTo(0, 6);
    expect(p.y).toBeCloseTo(1, 6);
  });
});
