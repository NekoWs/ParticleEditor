/* 面板提示：对象树「变量列表」顶部那条只读的「未走字节码」（_vmUnsupported）行。
 * 这条提示的存在意义就是「合法脚本的静默性能降级」——所以它的值必须和真跑时 runProcessFrame
 * 用的是同一个判定，绝不能是界面自己猜的。 */
import { describe, it, expect, vi } from 'vitest';

// timeline-tree 从 main.js 取刷新入口，测试里换成空实现，避免拉起整个应用。
vi.mock('../../src/main.js', () => ({ refreshCameraTabs: vi.fn() }));
vi.mock('../../src/ui/fx-panel.js', () => ({ refreshFunctionPanel: vi.fn(), refreshPropPanel: vi.fn(), commitFunctionRebuild: vi.fn() }));
vi.mock('../../src/ui/ui.js', () => ({ modalAlert: vi.fn(), modalConfirm: vi.fn() }));
vi.mock('../../src/state/undo.js', () => ({ pushUndo: vi.fn(), beginContinuous: vi.fn(), endContinuous: vi.fn() }));
vi.mock('../../src/objects/animation.js', () => ({ rebuildPoints: vi.fn() }));
vi.mock('../../src/viewport/gizmo.js', () => ({ updateGizmo: vi.fn() }));
vi.mock('../../src/objects/cameras.js', () => ({ camTrackId: (id) => id, unlockCamera: vi.fn() }));
vi.mock('../../src/ui/effect-panel.js', () => ({ refreshEffectPanel: vi.fn() }));
// 这些是被 timeline-tree 顺带拉进来的重模块（three / 编辑器 UI），这里只关心行模型，全部给空实现。
vi.mock('../../src/ui/object-tree.js', () => ({ targetComponentValue: vi.fn(), startRename: vi.fn(), showContextMenu: vi.fn(), deleteGroup: vi.fn() }));
vi.mock('../../src/objects/edit.js', () => ({
  editComponentValue: vi.fn(), addComponentKeyframe: vi.fn(), renameGroup: vi.fn(), renameParticle: vi.fn(),
  removeGroupAndTracks: vi.fn(), removePropTracks: vi.fn(), propHasKeyframes: () => false, keyframeForEdit: () => null,
}));
vi.mock('../../src/objects/text-objects.js', () => ({ getTextObject: () => null }));
vi.mock('../../src/ui/text-tool.js', () => ({ renameTextObjectDirect: vi.fn(), deleteTextObjectUI: vi.fn() }));
vi.mock('../../src/ui/audio-tool.js', () => ({ renameAudioAssetDirect: vi.fn(), deleteAudioAssetUI: vi.fn() }));
vi.mock('../../src/effects/effect-actions.js', () => ({ selectEffect: vi.fn(), renameEffect: vi.fn(), duplicateEffect: vi.fn(), removeEffect: vi.fn() }));
vi.mock('../../src/effects/effect-kf.js', () => ({ effTrackRemove: vi.fn(), layerTrackTargets: () => [], effectTrackTargets: () => [] }));

import { state } from '../../src/state/constants.js';
import { LANGS } from '../../src/i18n/langs.js';
import { tlTreeFlatRows, tlTreeState, refreshTimelineTree } from '../../src/ui/timeline-tree.js';
import { parseProgram, vmUnsupported } from '../../src/script/script-lang.js';

/** 造一个只有源码与变量的函数对象，并把「变量列表」展开，返回扁平行。 */
function rowsFor(source, vars = {}) {
  const fx = {
    id: 'fxVm', name: 'vm', center: [0, 0, 0], st: 0, duration: 100, seed: 0,
    source, vars, fastMath: false, spinSpace: 'local', rotSpace: 'local',
  };
  state.functions = [fx];
  state.effects = [];
  state.particles = [];
  state.tracks = [];
  state.cameras = [];
  state.texts = [];
  state.audios = [];
  state.groups = {};
  tlTreeState.expanded.clear();
  tlTreeState.expanded.add('f:fxVm');
  tlTreeState.expanded.add('f:fxVm|@vars');
  return tlTreeFlatRows();
}

describe('变量表里的「未走字节码」提示行', () => {
  it('就在变量列表顶部，值等于 vmUnsupported 的判定', () => {
    const rows = rowsFor('func process() { let p = this.spawn(); p.position.x = 1; }');
    const varsAt = rows.findIndex(r => r.kind === 'vars');
    expect(varsAt, '应当有变量列表行').toBeGreaterThanOrEqual(0);
    expect(rows[varsAt + 1].kind, '提示行应当是变量列表的第一条').toBe('vmflag');
    expect(rows[varsAt + 1].fallback).toBe(false);
  });

  it('process 里用 break/continue 回退 AST 时为「是」', () => {
    const source = 'func process() { for (let i = 0; i < 5; i = i + 1) { if (i == 2) { continue; } if (i > 3) { break; } } }';
    const rows = rowsFor(source);
    const row = rows.find(r => r.kind === 'vmflag');
    expect(row.fallback).toBe(true);
    // 与判定函数同一个值（这条提示不是界面自己猜的）
    expect(row.fallback).toBe(vmUnsupported(parseProgram(source)));
  });

  it('变量照常在提示行下面列出', () => {
    const rows = rowsFor('func process() { }', { v1: { base: 0, kf: [] } });
    const varsAt = rows.findIndex(r => r.kind === 'vars');
    expect(rows[varsAt + 1].kind).toBe('vmflag');
    expect(rows[varsAt + 2].kind).toBe('var');
    expect(rows[varsAt + 2].name).toBe('v1');
  });

  it('真渲染出来的行就是「未走字节码」+ 是/否', () => {
    // 时间轴树的根节点在测试环境里没有，自己挂一个（挂上后 getElementById 才找得到）
    const tree = document.createElement('div');
    tree.id = 'tl-tree';
    document.body.appendChild(tree);

    function render(source) {
      rowsFor(source);
      tree.children.length = 0;   // 假 DOM 的 innerHTML='' 不清 children，手动清，否则读到上一轮的行
      refreshTimelineTree(true);
      const row = tree.children.find(c => c.dataset && c.dataset.tlkey === 'f:fxVm|@vm');
      expect(row, '应当渲染出 VM 状态行').toBeTruthy();
      return { cls: row.className, texts: row.children.map(c => c.textContent) };
    }

    const ok = render('func process() { let p = this.spawn(); p.position.x = 1; }');
    expect(ok.cls).toBe('tt-row tt-vmflag');
    expect(ok.texts).toContain('未走字节码');
    expect(ok.texts).toContain('否');

    const fallback = render('func process() { for (let i = 0; i < 5; i = i + 1) { if (i == 2) { break; } } }');
    expect(fallback.texts).toContain('是');
  });

  it('显示名两套语言都有，且是「未走字节码」这种短文案', () => {
    expect(LANGS.zh['fx.vmFallback']).toBe('未走字节码');
    expect(LANGS.en['fx.vmFallback']).toBe('VM fallback');
    // 取值用的是通用的 是/否
    expect(LANGS.zh['common.yes']).toBe('是');
    expect(LANGS.zh['common.no']).toBe('否');
    expect(LANGS.en['common.yes']).toBe('Yes');
    expect(LANGS.en['common.no']).toBe('No');
  });
});
