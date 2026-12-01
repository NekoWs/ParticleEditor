// 空白处右键的「新建」菜单：摄像机 / 文字对象 / 效果。
// 视口与时间轴左轨共用这一份。

import { addCameraAtViewCenter, addTextAtViewCenter } from '../viewport/interaction.js';
import { createBlankEffect, insertTemplateAtPlayhead } from './effect-panel.js';
import { t } from '../i18n/i18n.js';
import { showContextMenu } from './object-tree.js';
import { EFFECT_TEMPLATES } from '../effects/effect-templates.js';
import { buildModal } from './ui.js';

export async function chooseEffectTemplate() {
  const result = await buildModal({
    title: t('add.template'),
    fields: [{ id: 'id', label: t('add.effect'), value: EFFECT_TEMPLATES[0].id,
      options: EFFECT_TEMPLATES.map(tpl => ({ value: tpl.id, label: t(tpl.nameKey) })) }],
    buttons: [{ label: t('common.cancel') }, { label: t('common.ok'), primary: true, inputValue: true }],
  });
  if (!result) return;
  const template = EFFECT_TEMPLATES.find(tpl => tpl.id === result.id);
  insertTemplateAtPlayhead(template.id, t(template.nameKey));
}

export function showAddMenu(x, y) {
  showContextMenu(x, y, [
    {
      label: t('common.new'),
      submenu: [
        { label: t('add.camera'), action: addCameraAtViewCenter },
        { label: t('add.text'), action: addTextAtViewCenter },
        { label: t('add.effect'), action: createBlankEffect },
        { label: t('add.template'), action: chooseEffectTemplate },
      ],
    },
  ]);
}
