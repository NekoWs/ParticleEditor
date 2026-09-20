// 空白处右键的「新建」菜单：摄像机 / 文字对象 / 效果 / 函数对象（按 FUNCTION_PRESETS 列预设子菜单）。
// 视口与时间轴左轨共用这一份；两个场景新建动作动态 import，避免与 viewport/interaction 成环。

import { t } from '../i18n/i18n.js';
import { FUNCTION_PRESETS } from '../state/constants.js';
import { showContextMenu } from './object-tree.js';

export function showAddMenu(x, y) {
  const presets = Object.keys(FUNCTION_PRESETS).map((id) => ({
    label: t('fx.preset.' + id),
    action: () => { void import('../objects/generators.js').then((m) => m.createFunctionObject(id)); },
  }));
  showContextMenu(x, y, [
    {
      label: t('common.new'),
      submenu: [
        { label: t('add.camera'), action: () => { void import('../viewport/interaction.js').then((m) => m.addCameraAtViewCenter()); } },
        { label: t('add.text'), action: () => { void import('../viewport/interaction.js').then((m) => m.addTextAtViewCenter()); } },
        { label: t('add.effect'), action: () => { void import('./effect-panel.js').then((m) => m.createBlankEffect()); } },
        null,
        { label: t('add.fx'), submenu: presets },
      ],
    },
  ]);
}
