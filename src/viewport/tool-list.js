// 工具条：五种视口工具（框选/移动/旋转/缩放/变换）平铺显示，另加「待建图元」按钮。
// 添加图元只是切到「创建」工具：视口里拖动建底面→定高→点确认，点了不动就按默认尺寸建；Esc/右键/换工具取消。

import { t } from '../i18n/i18n.js';

// 工具注册表：id → { labelKey, icon, onPick? }。五项并排：前四个各显示一个操控件，transform 三件全显示。
// 左键点选在五个工具下都有效；摄像机/文字属于「添加物体」，不是工具。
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
    // 缩放：中心方块 + 两对外扩箭头
    id: 'scale',
    labelKey: 'tool.scale',
    icon: '<rect x="6.4" y="6.4" width="5.2" height="5.2" rx="1"/><path d="M14.5 3.5v3M14.5 3.5h-3M14.5 3.5l-3.9 3.9M3.5 14.5v-3M3.5 14.5h3M3.5 14.5l3.9-3.9"/>',
  },
  {
    // 变换：十字箭头 + 中心方块（三件操控件合一）
    id: 'transform',
    labelKey: 'tool.transform',
    icon: '<path d="M9 2.5v13M2.5 9h13"/><rect x="6.4" y="6.4" width="5.2" height="5.2" rx="1"/>',
  },
];

export const TOOL_IDS = TOOLS.map(x => x.id);
export function toolDef(id) { return TOOLS.find(x => x.id === id) || null; }

let host = null;
let onChange = null;        // 选中工具的回调（interaction 注入）
let getCurrent = () => 'select';

function svg(inner) {
  return '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" ' +
    'stroke-linecap="round" stroke-linejoin="round">' + inner + '</svg>';
}

/** 按当前工具刷新所有按钮高亮（避免图标与实际工具不一致）。 */
export function refreshToolButton() {
  if (!host) return;
  const cur = getCurrent();
  for (const b of host.querySelectorAll('.tool[data-tool]')) {
    const def = toolDef(b.dataset.tool);
    // 「框选」也要能亮（select 不能被排除）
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
 * 搭建工具条。
 * @param {{getCurrentTool:()=>string, onPickTool:(id:string)=>void}} opts
 */
export function initToolList(opts = {}) {
  host = document.getElementById('tool-row');
  if (!host) return;
  if (opts.getCurrentTool) getCurrent = opts.getCurrentTool;
  if (opts.onPickTool) onChange = opts.onPickTool;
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

  host.addEventListener('click', (ev) => {
    const btn = ev.target.closest('.tool');
    if (!btn || !host.contains(btn)) return;
    const id = btn.dataset.tool;
    if (!id) return;
    if (typeof onChange === 'function') onChange(id);
    refreshToolButton();
  });

  refreshToolButton();
}
