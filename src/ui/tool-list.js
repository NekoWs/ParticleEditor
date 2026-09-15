// 工具条：五个视口工具**平铺显示**（框选/移动/旋转/缩放/变换），另加一个「待建图元」按钮。
//
// ## 为什么不再是「一个按钮 + 长按展开」
//
// 早先按 Blender 的「一组一个按钮」做了长按展开（§7.2），但这里有两点不同：
// 工具只有五项、又都是高频动作；而且展开是**长按**触发，每次换工具都要按住等 220ms。
// 用户明确要求「框选工具应该列出显示，不要再放折叠菜单」。现在五个图标平铺，
// 一眼看到当前工具与全部候选，点一下就切。
//
// ## 添加图元是「工具」而不是「立刻建物体」（用户要求，对齐 Blender 的 Add Cube 工具）
//
// 在添加菜单里选中图元 **不建任何物体**，只是把当前工具切成「创建 <图元>」：
// 工具栏末尾出现一个高亮的按钮、状态行写「拖动创建 长方体（Esc 取消）」。
// 真正建物体发生在视口里**左键按下**那一刻：
//   - 拖一个矩形 → 底面，松手后上下移动定高，再点一下确认（§7.3 的两相流程）；
//   - 点一下不动 → 就地按默认尺寸建好（Blender 的 Add Cube 工具同此）。
// 工具会一直留着（Blender 也是「用一次不自动换回」），Esc / 右键 / 点别的工具都取消它。

import { t } from '../core/i18n.js';
import { isEditableMode, onModeChanged } from '../core/modes.js';

// 工具注册表：id → { labelKey, icon, onPick? }
//
// ## 为什么是这五项（对齐 Blender 的视口工具，§13.1.3）
//
// `select`（框选）/`move`/`rotate`/`scale`/`transform` 是**同一层的五种视口工具**：
// 前四个各自只显示一件控制器，`transform` 是三件一起显示（Blender 里把 Move/Rotate/Scale
// 三个 gizmo 同时打开的形态）。左键点选在五个工具下都有效——Blender 也是这样，
// 工具体现的是「拖空白处/gizmo 时发生什么」，不是「能不能选中」。
//
// 「新建摄像机」「放置文字」**不是工具**：它们属于「添加物体」（Shift+A），
// 与 Blender 一致。所以这里不再有 camera/text 两项。
const TOOLS = [
  {
    id: 'select',
    labelKey: 'tool.select',
    icon: '<rect x="3.25" y="3.25" width="11.5" height="11.5" rx="1.5" stroke-dasharray="3 2"/>',
  },
  {
    id: 'move',
    labelKey: 'tool.move',
    icon: '<path d="M9 2.5v13M2.5 9h13"/><path d="M6.6 4.9L9 2.5l2.4 2.4M6.6 13.1L9 15.5l2.4-2.4M4.9 6.6L2.5 9l2.4 2.4M13.1 6.6L15.5 9l-2.4 2.4"/>',
  },
  {
    id: 'rotate',
    labelKey: 'tool.rotate',
    icon: '<path d="M14.5 9a5.5 5.5 0 1 1-1.7-3.9"/><path d="M13.6 1.6v3.6H10"/>',
  },
  {
    // 缩放：中心的方块 + 两对外扩箭头（与「拖动小方块沿轴缩放」同一形状）
    id: 'scale',
    labelKey: 'tool.scale',
    icon: '<rect x="6.4" y="6.4" width="5.2" height="5.2" rx="1"/><path d="M14.5 3.5v3M14.5 3.5h-3M14.5 3.5l-3.9 3.9M3.5 14.5v-3M3.5 14.5h3M3.5 14.5l3.9-3.9"/>',
  },
  {
    // 变换：十字箭头 + 中心方块（三件控制器合一的简写）
    id: 'transform',
    labelKey: 'tool.transform',
    icon: '<path d="M9 2.5v13M2.5 9h13"/><rect x="6.4" y="6.4" width="5.2" height="5.2" rx="1"/>',
  },
];

export const TOOL_IDS = TOOLS.map(x => x.id);
export function toolDef(id) { return TOOLS.find(x => x.id === id) || null; }

// 待建图元按钮的图标：一个盒子 + 右下角的「+」，与工具栏的添加按钮同源形状
const CREATE_ICON = '<path d="M9 3.4l4.6 2.6v5.2L9 13.8 4.4 11.2V6z"/>'
  + '<path d="M9 3.4v10.4M4.4 6l4.6 2.6L13.6 6"/>'
  + '<path d="M13.4 12.2v3.4M11.7 13.9h3.4"/>';

let host = null;
let createBtn = null;
let onChange = null;        // 选中工具后的回调（由 interaction 注入）
let onCancelCreate = null;  // 取消「待建图元」的回调
let getCurrent = () => 'select';

function svg(inner) {
  return '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" ' +
    'stroke-linecap="round" stroke-linejoin="round">' + inner + '</svg>';
}

/** 按当前工具刷新高亮（所有按钮一起刷：散着改迟早出现「图标和实际工具不一致」） */
export function refreshToolButton() {
  if (!host) return;
  const cur = getCurrent();
  // 编辑模式下不许「添加物体」：新建的物体在编辑模式里没有明确的父级/目标，点了会出乱子
  const editing = isEditableMode();
  const addBtn = document.getElementById('btn-add-object');
  if (addBtn) { addBtn.disabled = editing; addBtn.title = editing ? t('tool.addDisabledInEdit') : t('tool.addObject'); }
  if (createBtn) createBtn.disabled = editing;
  for (const b of host.querySelectorAll('.tool[data-tool]')) {
    const def = toolDef(b.dataset.tool);
    // 「框选」也要能亮（用户报的「框选工具无法在工具栏里选中」就是这里把 select 排除掉了）
    b.classList.toggle('active', b.dataset.tool === cur);
    if (def) {
      const name = t(def.labelKey);
      b.title = name;
      b.setAttribute('aria-label', name);
      b.setAttribute('aria-pressed', b.dataset.tool === cur ? 'true' : 'false');
    }
  }
}

/**
 * 显示/隐藏「待建图元」按钮（`primitive` 为 null 时隐藏）。
 * 它显示的图元名是**当前工具**的一部分，所以切换工具、取消、建完都要调它。
 */
export function setCreateTool(primitive) {
  if (!createBtn) return;
  createBtn.hidden = !primitive;
  createBtn.classList.toggle('active', !!primitive);
  if (!primitive) return;
  const name = t('obj.primitive.' + primitive);
  createBtn.title = name + ' · ' + t('tool.createCancel');
  createBtn.setAttribute('aria-label', name + ' · ' + t('tool.createCancel'));
  createBtn.dataset.primitive = primitive;
}

/** 当前工具列里显示的工具 id（走查用） */
export function toolListItems() {
  return host ? [...host.querySelectorAll('.tool[data-tool]')]
    .filter(b => !b.hidden)
    .map(b => b.dataset.tool) : [];
}

/**
 * 装配工具条。
 * @param {{getCurrentTool:()=>string, onPickTool:(id:string)=>void, onCancelCreate?:()=>void}} opts
 */
export function initToolList(opts = {}) {
  host = document.getElementById('tool-row');
  if (!host) return;
  if (opts.getCurrentTool) getCurrent = opts.getCurrentTool;
  if (opts.onPickTool) onChange = opts.onPickTool;
  if (opts.onCancelCreate) onCancelCreate = opts.onCancelCreate;
  if (host.dataset.toolBound) { refreshToolButton(); return; }
  host.dataset.toolBound = '1';

  for (const def of TOOLS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tool';
    btn.dataset.tool = def.id;
    btn.innerHTML = svg(def.icon);
    host.appendChild(btn);
  }
  // 待建图元：同一个按钮，图元名换成标题；点它 = 取消（与 Esc、右键一致）
  createBtn = document.createElement('button');
  createBtn.type = 'button';
  createBtn.className = 'tool tool-create';
  createBtn.id = 'btn-tool-create';
  createBtn.dataset.tool = '__create';
  createBtn.hidden = true;
  createBtn.innerHTML = svg(CREATE_ICON);
  host.appendChild(createBtn);

  host.addEventListener('click', (ev) => {
    const btn = ev.target.closest('.tool');
    if (!btn || !host.contains(btn)) return;
    // 「待建图元」按钮：点它 = 取消
    if (btn.dataset.tool === '__create') {
      if (typeof onCancelCreate === 'function') onCancelCreate();
      return;
    }
    const id = btn.dataset.tool;
    if (!id) return;
    // 点的是**当前工具**也要通知一次：待建图元（创建工具）正亮着时，点「框选」必须能把它取消掉，
    // 否则工具栏上会同时亮两个（用户报的），而且创建的意图一直挂着。
    if (id === getCurrent()) { if (typeof onCancelCreate === 'function') onCancelCreate(); refreshToolButton(); return; }
    if (typeof onChange === 'function') onChange(id);
    refreshToolButton();
  });

  refreshToolButton();
  onModeChanged(() => refreshToolButton());
}
