// 效果预览单测：多层合成、同样的输入给同样的结果、时刻取整、缓存取得到、坏层不拖垮好层。
import { describe, it, expect } from 'vitest';
import {
  previewEffect, previewEffectGrouped, previewEffectGroupedCached, previewEffectKey, previewEffectCached, clearEffectPreviewCache, PREVIEW_LAYER_CAP,
} from '../../src/effects/effect-preview.js';
import { normalizeEffect, defaultEffect, defaultEmitterLayer } from '../../src/effects/effect-model.js';
import { buildFromTemplate } from '../../src/effects/effect-templates.js';
import { consoleKey, consoleLines, clearAllConsoles } from '../../src/effects/script-console.js';

const circle = () => normalizeEffect(buildFromTemplate('magic-circle'));

it('逐刻绘制丝带和速度拉丝，回退时清掉前一段历史', () => {
  const fx = defaultEffect('轨迹', 'motion-preview');
  fx.layers = [{
    kind: 'script', name: '轨迹', enabled: true, vars: [],
    renderOptions: { alignVelocity: true, stretch: 2, trailTicks: 4 },
    source: 'func setup() { this.spawn(); } func process() { for (const p of this.particles) { p.position = [this.time / 50, 0, 0]; } }',
  }];
  const initial = previewEffectGroupedCached(fx, 0).normal;
  expect(initial.ribbonChunks).toHaveLength(0);
  const moving = previewEffectGroupedCached(fx, 50).normal;
  expect(moving.sizes[0]).toBeCloseTo(initial.sizes[0] * 3, 6);
  expect(moving.sizes[2]).toBe(0);
  expect(moving.ribbonChunks[0].widths).toHaveLength(6);
  expect(previewEffectGroupedCached(fx, 0).normal.ribbonChunks).toHaveLength(0);

  fx.layers[0].renderOptions.trailSides = 6;
  previewEffectGroupedCached(fx, 0);
  const tube = previewEffectGroupedCached(fx, 50).normal.ribbonChunks[0];
  expect(tube.widths).toHaveLength(36);
  expect(new Set(tube.positions.filter((_, i) => i % 3 === 1)).size).toBeGreaterThan(2);
});

describe('效果预览：形状与可复现性', () => {
  it('非零起始时间的脚本层在视口缓冲区插值形变位置', () => {
    const fx = defaultEffect('形变', 'morph-preview');
    fx.start = 75;
    fx.layers = [{
      kind: 'script', name: '形变', enabled: true, vars: [],
      source: 'func setup() { this.spawn(); morph([vec3(8, 0, 0)], {ticks: 4}); }',
    }];
    expect(previewEffect(fx, { timeMs: 74 }).count).toBe(0);
    expect([...previewEffect(fx, { timeMs: 100 }).positions]).toEqual([1, 0, 0]);
    expect([...previewEffect(fx, { timeMs: 275 }).positions]).toEqual([8, 0, 0]);
  });

  it('魔法阵模板在 t=0 之后能算出粒子（不是空预览）', () => {
    const r = previewEffect(circle(), { timeMs: 900 });
    expect(r.errors).toEqual([]);
    expect(r.count).toBeGreaterThan(0);
    expect(r.positions.length).toBe(r.count * 3);
    expect(r.colors.length).toBe(r.count * 4);
    expect(r.sizes.length).toBe(r.count * 3);
    expect(r.layers).toBe(2);        // 外环 + 内环
    expect(r.blend).toBe('additive');
    expect(r.time).toBe(900);
  });

  it('所有坐标都是有限数（预览里出现 NaN 会在视口里整片消失）', () => {
    const r = previewEffect(circle(), { timeMs: 1500 });
    expect(r.count).toBeGreaterThan(0);
    for (let i = 0; i < r.positions.length; i++) expect(Number.isFinite(r.positions[i])).toBe(true);
    for (let i = 0; i < r.sizes.length; i++) expect(Number.isFinite(r.sizes[i])).toBe(true);
  });

  it('同一参数 + 同一时刻两次结果完全一致（预览可复现）', () => {
    const a = previewEffect(circle(), { timeMs: 700 });
    const b = previewEffect(circle(), { timeMs: 700 });
    expect(a.count).toBe(b.count);
    expect(Array.from(a.positions)).toEqual(Array.from(b.positions));
  });

  it('时刻精确到毫秒（不再取整到 50ms 一档）：749 就是 749，且同档相邻时刻画面也在动', () => {
    expect(previewEffect(circle(), { timeMs: 749 }).time).toBe(749);
    expect(previewEffect(circle(), { timeMs: 750 }).time).toBe(750);
    // 50ms 同一档内两个时刻画面也变：这是「预览满帧」的前提（旧实现 700 与 720 同帧）
    const a = previewEffect(circle(), { timeMs: 700 });
    const b = previewEffect(circle(), { timeMs: 720 });
    expect(Array.from(a.positions)).not.toEqual(Array.from(b.positions));
  });

  it('时刻变了画面真的会变（spray 在推粒子，不是静止摆件）', () => {
    const a = previewEffect(circle(), { timeMs: 200 });
    const b = previewEffect(circle(), { timeMs: 2500 });   // 模板寿命 3s，别推到粒子过期之后
    expect(a.count).toBeGreaterThan(0);
    expect(b.count).toBeGreaterThan(0);
    expect(Array.from(a.positions)).not.toEqual(Array.from(b.positions));
  });
});

describe('效果预览：多层与开关', () => {
  it('多层合成：点数 = 各层之和，层序决定缓冲区顺序', () => {
    const fx = defaultEffect('两层', 'fx9');
    fx.layers = [defaultEmitterLayer('A'), defaultEmitterLayer('B')];
    const one = previewEffect({ ...fx, layers: [fx.layers[0]] }, { timeMs: 500 });
    const two = previewEffect(fx, { timeMs: 500 });
    expect(two.count).toBeGreaterThan(one.count);
    // 第一层的点必须还在前面（合成不能打乱层序）
    expect(Array.from(two.positions.subarray(0, one.count * 3))).toEqual(Array.from(one.positions));
  });

  it('关掉的层不参与预览', () => {
    const fx = defaultEffect('关掉的层', 'fxa');
    fx.layers = [defaultEmitterLayer('开'), { ...defaultEmitterLayer('关'), enabled: false }];
    const on = previewEffect({ ...fx, layers: [fx.layers[0]] }, { timeMs: 500 });
    const both = previewEffect(fx, { timeMs: 500 });
    expect(both.count).toBe(on.count);
    expect(both.layers).toBe(1);
  });

  it('脚本层（阶段 4 已接回）：空 setup 合法 = 0 粒子且无错误，不再被跳过', () => {
    const fx = defaultEffect('脚本层', 'fxb');
    fx.layers = [{ kind: 'script', name: '脚本', enabled: true, source: 'func setup() {\n}\n', vars: [] }];
    const r = previewEffect(fx, { timeMs: 500 });
    expect(r.count).toBe(0);
    expect(r.layers).toBe(1);      // 接回后脚本层计入层数
    expect(r.errors).toEqual([]);
  });

  it('坏层（mesh 排布编译不了）报错但不拖垮好层', () => {
    const fx = defaultEffect('一好一坏', 'fxc');
    fx.layers = [
      defaultEmitterLayer('好'),
      { ...defaultEmitterLayer('坏'), placement: { type: 'mesh', params: { meshId: 'm1', mode: 'surface', count: 10 } } },
    ];
    const r = previewEffect(fx, { timeMs: 500 });
    expect(r.errors.length).toBe(1);
    expect(r.errors[0]).toContain('坏');
    expect(r.count).toBeGreaterThan(0);      // 好层照常出点
  });

  it('完全不存在的效果 / 没有层：返回空预览而不是抛异常', () => {
    expect(previewEffect(null).count).toBe(0);
    expect(previewEffect({ id: 'x', layers: [] }).count).toBe(0);
  });
});

describe('效果预览：效果块的起止时间（与播放端同一套规则）', () => {
  const at = (start, duration, timeMs) => {
    const fx = circle();
    fx.start = start;
    fx.duration = duration;
    return previewEffect(fx, { timeMs });
  };

  it('起始之前是空的（播放端也按 fx.st 控制显隐）', () => {
    expect(at(1500, 4000, 900).count).toBe(0);
    expect(at(1500, 4000, 900).gated).toBe(true);
    expect(at(1500, 4000, 1500).count).toBeGreaterThan(0);   // 正好到起始点：开始出粒子
  });

  it('时长之后是空的（循环由播放端的 loop 负责，预览按单次播放算）', () => {
    // 时刻精确：局部时间一超过 duration 立即不显示（与播放端 t−st > duration 同规则）
    expect(at(0, 2000, 2000).count).toBeGreaterThan(0);   // 正好在终点：仍可见
    expect(at(0, 2000, 2026).count).toBe(0);
    expect(at(0, 2000, 2050).count).toBe(0);
    expect(at(0, 2000, 5000).count).toBe(0);
  });

  it('起始偏移用的是局部时间：起始 1500 时，t=1500 与起始 0 时 t=0 的画面一致', () => {
    const shifted = at(1500, 4000, 1500);
    const base = at(0, 4000, 0);
    expect(shifted.count).toBe(base.count);
    expect(Array.from(shifted.positions)).toEqual(Array.from(base.positions));
  });

  it('改起始会改画面（拖时间轴块真的有用）', () => {
    const a = at(0, 4000, 1600);
    const b = at(1500, 4000, 1600);
    expect(a.count).toBeGreaterThan(0);
    expect(Array.from(a.positions)).not.toEqual(Array.from(b.positions));
  });
});

describe('效果预览：混合模式上报（视口据此换材质）', () => {
  it('魔法阵模板（additive）上报 additive', () => {
    expect(previewEffect(circle(), { timeMs: 900 }).blend).toBe('additive');
  });

  it('普通层上报 normal', () => {
    const fx = circle();
    fx.layers.forEach(l => { l.blend = 'normal'; });   // 双层都改成普通
    expect(previewEffect(fx, { timeMs: 900 }).blend).toBe('normal');
  });

  it('多层里只要有一层 additive 就上报 additive（材质只有一份，按最亮的要求来）', () => {
    const fx = defaultEffect('混搭', 'fxm');
    fx.layers = [defaultEmitterLayer('A'), { ...defaultEmitterLayer('B'), blend: 'additive' }];
    expect(previewEffect(fx, { timeMs: 500 }).blend).toBe('additive');
  });

  it('没有效果 / 不在可播放时间时上报 normal（没有点可画，不该误报）', () => {
    expect(previewEffect(null, { timeMs: 0 }).blend).toBe('normal');
    const fx = circle();
    fx.start = 1500;
    expect(previewEffect(fx, { timeMs: 900 }).blend).toBe('normal');
    expect(previewEffect(fx, { timeMs: 900 }).count).toBe(0);
  });
});

describe('效果预览：脚本层（阶段 4 接回）', () => {
  const SPAWN_ONE = 'func setup() {\n  this.spawn({ position: [0, 1, 0], color: [1, 1, 1, 1], scale: 1, life: 1000 });\n}\n';

  it('脚本层真的跑：生成 1 个粒子并合成进预览', () => {
    const fx = defaultEffect('脚本', 'fxs');
    fx.layers = [{ ...defaultEmitterLayer('底'), enabled: false }, { kind: 'script', name: '脚本', enabled: true, source: SPAWN_ONE, vars: [] }];
    const r = previewEffect(fx, { timeMs: 500 });
    expect(r.errors).toEqual([]);
    expect(r.count).toBe(1);
    expect(r.layers).toBe(1);
    expect(r.blend).toBe('normal');
  });

  it('脚本层的加法混合也上报（材质跟随最亮的要求）', () => {
    const fx = defaultEffect('脚本', 'fxs');
    fx.layers = [{ kind: 'script', name: '脚本', enabled: true, source: SPAWN_ONE, vars: [], blend: 'additive' }];
    expect(previewEffect(fx, { timeMs: 500 }).blend).toBe('additive');
  });

  it('脚本层暴露变量的 base 值注入预览（setup/process 都读得到，与导出同一组数）', () => {
    const fx = defaultEffect('脚本变量', 'fxv');
    fx.duration = 2000;
    fx.layers = [{
      kind: 'script', name: 'V', enabled: true,
      source: [
        'func setup() {',
        '  repeat(2) { this.spawn({ position: [it * amp, 0, 0] }) }',
        '}',
        'func process() {',
        '  for (const p of this.particles) {',
        '    p.position = [p.position.x + spd, p.position.y, this.duration]',
        '  }',
        '}',
      ].join('\n'),
      vars: [{ name: 'amp', expose: true, base: 3 }, { name: 'spd', expose: true, base: 0 }],
    }];
    const r = previewEffect(fx, { timeMs: 150 });
    expect(r.errors).toEqual([]);
    expect(r.count).toBe(2);
    // setup 铺点用 amp：x = 0 与 3；process 写 this.duration：z = 效果时长
    expect(r.positions[0]).toBeCloseTo(0);
    expect(r.positions[3]).toBeCloseTo(3);
    expect(r.positions[2]).toBe(2000);
    expect(r.positions[5]).toBe(2000);
  });

  it('变量按名字注入预览（合法即注入）；非法名读不到就报 unknown variable，不悄悄按 0 跑', () => {
    const fx = defaultEffect('脚本变量', 'fxw');
    fx.layers = [{
      kind: 'script', name: 'W', enabled: true,
      source: 'func setup() {\n  this.spawn({ position: [amp, 0, 0] })\n}\n',
      vars: [{ name: 'amp', base: 3 }],
    }];
    const r = previewEffect(fx, { timeMs: 100 });
    expect(r.errors).toEqual([]);
    expect(r.count).toBe(1);
    expect(r.positions[0]).toBeCloseTo(3);
    // 非法名不注入：脚本读不到就报 unknown variable（不悄悄按 0 跑）
    fx.layers = [{
      kind: 'script', name: 'W', enabled: true,
      source: 'func setup() {\n  this.spawn({ position: [amp, 0, 0] })\n}\n',
      vars: [{ name: 'a-b', base: 3 }],
    }];
    const bad = previewEffect(fx, { timeMs: 100 });
    expect(bad.errors.some(e => e.includes('unknown variable'))).toBe(true);
  });

  it('变量关键帧在预览里按时间生效（base + 层轨道插值，与容器 vars {base,kf} 同规则）', () => {
    const fx = defaultEffect('变量关键帧', 'fxk');
    fx.layers = [{
      kind: 'script', name: 'W', enabled: true,
      // setup 铺一个点，process 每帧按变量当前值写位置：变量带轨道时 process 读到的应随时间插值
      source: [
        'func setup() {',
        '  this.spawn({ position: [0, 0, 0] })',
        '}',
        'func process() {',
        '  for (const p of this.particles) {',
        '    p.position = [amp, 0, 0]',
        '  }',
        '}',
      ].join('\n'),
      vars: [{ name: 'amp', base: 1 }],
      tracks: { 'vars.amp': { kf: [[0, 1], [1000, 3]] } },
    }];
    const a = previewEffect(fx, { timeMs: 500 });
    expect(a.errors).toEqual([]);
    expect(a.positions[0]).toBeCloseTo(2);
    const b = previewEffect(fx, { timeMs: 1000 });
    expect(b.errors).toEqual([]);
    expect(b.positions[0]).toBeCloseTo(3);
  });

  it('空脚本 → 错误条目（不是悄悄没点）；语法错 → 错误条目且不抛', () => {
    const fx = defaultEffect('脚本', 'fxs');
    fx.layers = [{ kind: 'script', name: 'A', enabled: true, source: '', vars: [] }];
    const empty = previewEffect(fx, { timeMs: 500 });
    expect(empty.errors.some(e => e.includes('脚本为空'))).toBe(true);
    fx.layers = [{ kind: 'script', name: 'B', enabled: true, source: 'func setup( {', vars: [] }];
    const bad = previewEffect(fx, { timeMs: 500 });
    expect(bad.errors.some(e => e.includes('脚本错误'))).toBe(true);
    expect(bad.count).toBe(0);
  });
});

describe('效果预览：尺寸缓冲与关掉的行为（用户实测踩过的坑）', () => {
  it('空白效果的发射器层可见：sizes = (宽, 高, 广告牌标志)，不发光的层高不能为 0', () => {
    // 实测 bug：新效果自带发射器但播放看不到——旧代码把 aSize.y（四边形高）写成 glow?1:0、
    // aSize.z（广告牌标志）写成 light，导致 glow=false 的层高为 0 整片隐形。
    const fx = defaultEffect('空白', 'fxv');
    const r = previewEffect(fx, { timeMs: 0 });
    expect(r.count).toBeGreaterThan(0);
    for (let i = 0; i < r.count; i++) {
      expect(r.sizes[i * 3]).toBeGreaterThan(0);
      expect(r.sizes[i * 3 + 1]).toBe(r.sizes[i * 3]);   // 高 = 宽（正方形）
      expect(r.sizes[i * 3 + 2]).toBe(1);                // 广告牌标志
    }
  });

  it('关掉的行为（on:false）不参与预览（实测 bug：取消勾选后行为还生效）', () => {
    const fx = normalizeEffect(buildFromTemplate('magic-circle'));
    const layer = fx.layers[0];
    layer.behaviors.forEach(b => { b.on = false; });       // 全关 → 只剩静态环
    const off = previewEffect(fx, { timeMs: 2000 });
    layer.behaviors.forEach(b => { b.on = true; });
    const on = previewEffect(fx, { timeMs: 2000 });
    expect(off.count).toBeGreaterThan(0);
    expect(on.count).toBeGreaterThan(0);
    expect(Array.from(off.positions)).not.toEqual(Array.from(on.positions));   // 行为确实被关掉了
  });
});

describe('效果预览：点数上限与缓存', () => {
  it('上限被尊重（跑的是解释器，不能让它拖死视口）', () => {
    const layer = defaultEmitterLayer();
    layer.placement = { type: 'sphere', params: { count: 50000, radius: 2, place: 'hash', turns: 8 } };
    const fx = { id: 'big', name: '大量', start: 0, duration: 2000, layers: [layer] };
    const r = previewEffect(fx, { timeMs: 300, layerCap: 300 });
    expect(r.count).toBeLessThanOrEqual(300);   // 每层上限
    expect(PREVIEW_LAYER_CAP).toBeGreaterThan(0);
  });

  it('合法上限 4096 不被截断（用户实测：圆环数量拉到 2000 以上，部分粒子消失）', () => {
    const layer = defaultEmitterLayer();
    layer.placement = { type: 'ring', params: { count: 4096, radius: 2, y: 0 } };
    const fx = { id: 'ring-max', name: '满环', start: 0, duration: 2000, layers: [layer] };
    const r = previewEffect(fx, { timeMs: 300 });
    expect(r.errors).toEqual([]);
    expect(r.truncated).toBe(false);
    expect(r.count).toBe(4096);
  });

  it('全局上限 100000：数量拉满不截断（编辑器亮点是性能，上限给足）', () => {
    const layer = defaultEmitterLayer();
    layer.placement = { type: 'ring', params: { count: 100000, radius: 2, y: 0 } };
    const fx = { id: 'ring-max2', name: '满环十万', start: 0, duration: 2000, layers: [layer] };
    const r = previewEffect(fx, { timeMs: 0 });
    expect(r.errors).toEqual([]);
    expect(r.truncated).toBe(false);
    expect(r.count).toBe(100000);
    expect(r.positions.length).toBe(100000 * 3);
  });

  it('缓存：同一效果同一时刻返回同一个对象；时刻变了换新对象', () => {
    clearEffectPreviewCache();
    const fx = circle();
    const a = previewEffectCached(fx, 800);
    const b = previewEffectCached(fx, 800);
    expect(b).toBe(a);                       // 从缓存取到（引用相同）
    const c = previewEffectCached(fx, 2000);
    expect(c).not.toBe(a);
    expect(previewEffectCached(fx, 2000)).toBe(c);
  });

  it('参数变了立刻失效（不会显示上一版参数的结果）', () => {
    clearEffectPreviewCache();
    const fx = circle();
    const a = previewEffectCached(fx, 800);
    fx.layers[0].placement.params.radius = 6;
    const b = previewEffectCached(fx, 800);
    expect(b).not.toBe(a);
    expect(Array.from(b.positions)).not.toEqual(Array.from(a.positions));
  });

  it('效果级 center 轨道变了立刻失效（◆ 建轨只写 tracks、不碰 center）', () => {
    clearEffectPreviewCache();
    const fx = circle();
    const a = previewEffectCached(fx, 800);
    // 面板 ◆ 建轨路径：只写 fx.tracks，fx.center 保持 [0,0,0]——缓存键漏了 tracks 会取到旧结果
    fx.tracks = { 'center.x': { kf: [[0, 5]] } };
    const b = previewEffectCached(fx, 800);
    expect(b).not.toBe(a);
    expect(Array.from(b.positions)).not.toEqual(Array.from(a.positions));   // 中心真被轨道推走了
  });

  it('缓存键包含时刻与层数据', () => {
    const fx = circle();
    expect(previewEffectKey(fx, 800)).toBe(previewEffectKey(fx, 800));
    expect(previewEffectKey(fx, 800)).not.toBe(previewEffectKey(fx, 900));
    expect(previewEffectKey(null, 800)).toBe('none');
  });

  it('常驻槽逐帧推进：同一时刻序列、两个独立效果的结果完全相同（增量路径可复现）', () => {
    clearEffectPreviewCache();
    const fx1 = circle();
    const fx2 = normalizeEffect({ ...buildFromTemplate('magic-circle'), id: 'fx-d2' });
    const seq = [];
    for (let t = 16.7; t <= 800; t += 16.7) seq.push(t);
    for (const t of seq) previewEffectGroupedCached(fx1, t);
    for (const t of seq) previewEffectGroupedCached(fx2, t);
    const a = previewEffectGroupedCached(fx1, 800);
    const b = previewEffectGroupedCached(fx2, 800);
    expect(a.normal.count).toBe(b.normal.count);
    expect(a.additive.count).toBe(b.additive.count);
    expect(Array.from(a.normal.positions)).toEqual(Array.from(b.normal.positions));
    expect(Array.from(a.additive.positions)).toEqual(Array.from(b.additive.positions));
  });

  it('时间倒退（往回拖播放头）重建，结果与全新一次性求值一致', () => {
    clearEffectPreviewCache();
    const fx = circle();
    previewEffectGroupedCached(fx, 1200);
    const back = previewEffectGroupedCached(fx, 500);   // 倒退 → 槽内重建
    clearEffectPreviewCache();
    const fresh = previewEffectGrouped(circle(), { timeMs: 500 });
    expect(back.time).toBe(500);
    expect(Array.from(back.normal.positions)).toEqual(Array.from(fresh.normal.positions));
    expect(Array.from(back.additive.positions)).toEqual(Array.from(fresh.additive.positions));
  });

  it('倒退拖动不跳位：倒退 seek 的位置与「一路小步推进到同一时刻」逐点一致（实测：魔法阵倒退时粒子先向外跳再回收）', () => {
    clearEffectPreviewCache();
    const fx = circle();
    // 基准：50ms 网格小步推进到 1964（spray 按 dt 积分，逐帧推进是正确结果）
    for (let t = 0; t <= 1900; t += 50) previewEffectGroupedCached(fx, t);
    const base = previewEffectGroupedCached(fx, 1964);
    // 继续向前到 2000（粒子已展开），再往回拖到 1964
    previewEffectGroupedCached(fx, 2000);
    const back = previewEffectGroupedCached(fx, 1964);
    expect(back.count).toBe(base.count);
    expect(Array.from(back.normal.positions)).toEqual(Array.from(base.normal.positions));
    expect(Array.from(back.additive.positions)).toEqual(Array.from(base.additive.positions));
    // 一次性大跳（向前点按进度条）同样与逐帧推进一致，不整段按单个 dt 积分
    clearEffectPreviewCache();
    const jump = previewEffectGroupedCached(circle(), 1964);
    expect(Array.from(jump.additive.positions)).toEqual(Array.from(base.additive.positions));
  });
});

describe('脚本层控制台接线', () => {
  it('脚本层 print 进该层控制台；语法/运行错误也进（key = 效果 id + 层下标）', () => {
    clearAllConsoles();
    const fx = normalizeEffect({
      id: 'fxC', name: '控制台', duration: 1000, start: 0,
      layers: [
        { kind: 'script', name: '打点', source: 'func setup() {\n  print("hello", 2)\n}', vars: [] },
        { kind: 'script', name: '语法坏', source: 'func setup() {\n', vars: [] },
        { kind: 'script', name: '运行坏', source: 'func setup() {\n  boom(1)\n}', vars: [] },
      ],
    });
    previewEffect(fx, { timeMs: 0 });

    expect(consoleLines(consoleKey(fx.id, 0)).map(l => l.text)).toEqual(['hello 2']);
    const syntax = consoleLines(consoleKey(fx.id, 1));
    expect(syntax.length).toBe(1);
    expect(syntax[0].kind).toBe('error');
    expect(syntax[0].text).toContain('脚本');
    const runtime = consoleLines(consoleKey(fx.id, 2));
    expect(runtime.length).toBe(1);
    expect(runtime[0].kind).toBe('error');
  });

  it('没打印的层控制台是空的（不会把别的层的输出算到自己头上）', () => {
    clearAllConsoles();
    const fx = normalizeEffect({
      id: 'fxD', name: '静默', duration: 500, start: 0,
      layers: [{ kind: 'script', name: '不打印', source: 'func setup() {\n  this.spawn({ position: [0, 0, 0] })\n}', vars: [] }],
    });
    const r = previewEffect(fx, { timeMs: 0 });
    expect(r.errors).toEqual([]);
    expect(consoleLines(consoleKey(fx.id, 0))).toEqual([]);
  });
});
