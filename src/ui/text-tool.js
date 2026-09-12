// 文字工具：视口点按放置文字（弹窗填文本与样式）→ 光栅化生成粒子 + 自动建组。
// 时间轴文字行右键菜单：编辑样式（重新生成）/ 重命名 / 删除。
// 重新生成会删除旧粒子及其关键帧（弹窗提示），文字源记录与 st/life 保留。

import { t, tf } from '../core/i18n.js';
import { state } from '../core/constants.js';
import { buildModal, modalPrompt, modalConfirm, modalAlert, rgbaToHex, hexToRgba } from './ui.js';
import { pushUndo } from '../state/undo.js';
import { rebuildPoints } from '../core/animation.js';
import {
  buildTextObject, generateTextParticles, removeTextParticles, deleteTextObject,
  ensureTextFonts, findTextObjectByName, FONT_STACKS, ALIGNS, WEIGHTS,
} from '../core/text-objects.js';
import { refreshTimelineTree } from './timeline-tree.js';
import { refreshAllPanelsLight } from './timeline-layers.js';

const FONT_CUSTOM = '__custom__';

// 表单行：标签 + 输入控件
function formRow(labelText, ctrl) {
  const row = document.createElement('label');
  row.className = 'text-form-row';
  const lab = document.createElement('span');
  lab.textContent = labelText;
  row.appendChild(lab);
  row.appendChild(ctrl);
  return row;
}
function mkInput(type, value, props = {}) {
  const inp = document.createElement('input');
  inp.type = type;
  inp.className = 'text-form-input';
  inp.value = value;
  for (const k in props) inp[k] = props[k];
  return inp;
}
function mkSelect(options, value) {
  const sel = document.createElement('select');
  sel.className = 'text-form-input';
  for (const [v, label] of options) {
    const op = document.createElement('option');
    op.value = v;
    op.textContent = label;
    if (v === value) op.selected = true;
    sel.appendChild(op);
  }
  return sel;
}

// 样式编辑弹窗：opts.initial 为现有样式（编辑模式）或默认样式（新建）；onOk(style) 回调。
function openTextStyleModal({ title, initial, onOk }) {
  const content = document.createElement('div');
  content.className = 'text-form';

  const textInp = mkInput('text', initial.text);
  textInp.classList.add('text-form-textarea');
  textInp.placeholder = t('textObj.textPlaceholder');
  textInp.maxLength = 2000;

  const fontSel = mkSelect([
    ...FONT_STACKS.map(f => [f.family, t(f.key)]),
    [FONT_CUSTOM, t('textObj.fontCustom')],
  ], initial.font);
  const customFont = mkInput('text', '');
  customFont.placeholder = t('textObj.fontCustomPlaceholder');
  const isCustom = !FONT_STACKS.some(f => f.family === initial.font);
  if (isCustom) customFont.value = initial.font;
  customFont.style.display = isCustom ? '' : 'none';
  fontSel.addEventListener('change', () => {
    customFont.style.display = fontSel.value === FONT_CUSTOM ? '' : 'none';
  });

  const sizeInp = mkInput('number', String(initial.fontSize), { min: 4, max: 256, step: 1 });
  const weightSel = mkSelect(WEIGHTS.map(w => [w, t(w === 'bold' ? 'textObj.weightBold' : 'textObj.weightNormal')]), initial.weight);
  const italicInp = mkInput('checkbox', '', {});
  italicInp.checked = !!initial.italic;
  italicInp.className = 'text-form-check';

  const colorInp = mkInput('text', rgbaToHex(initial.color[0], initial.color[1], initial.color[2], initial.color[3]), { maxlength: 9, spellcheck: false });

  const strokeInp = mkInput('checkbox', '', {});
  strokeInp.checked = !!(initial.strokeColor && initial.strokeWidth > 0);
  strokeInp.className = 'text-form-check';
  const strokeWidthInp = mkInput('number', String(initial.strokeWidth > 0 ? initial.strokeWidth : 2), { min: 1, max: 32, step: 1 });
  const strokeColorInp = mkInput('text', initial.strokeColor ? rgbaToHex(...initial.strokeColor) : '#ffffffff', { maxlength: 9, spellcheck: false });
  strokeWidthInp.disabled = !strokeInp.checked;
  strokeColorInp.disabled = !strokeInp.checked;
  strokeInp.addEventListener('change', () => {
    strokeWidthInp.disabled = !strokeInp.checked;
    strokeColorInp.disabled = !strokeInp.checked;
  });

  const alignSel = mkSelect(ALIGNS.map(a => [a, t('textObj.align' + a[0].toUpperCase() + a.slice(1))]), initial.align);
  const lineHeightInp = mkInput('number', String(initial.lineHeight), { min: 0.5, max: 4, step: 0.1 });
  const letterSpacingInp = mkInput('number', String(initial.letterSpacing), { min: -8, max: 64, step: 1 });

  content.appendChild(formRow(t('textObj.text'), textInp));
  content.appendChild(formRow(t('textObj.font'), fontSel));
  content.appendChild(formRow(t('textObj.fontCustom'), customFont));
  content.appendChild(formRow(t('textObj.fontSize'), sizeInp));
  content.appendChild(formRow(t('textObj.weight'), weightSel));
  content.appendChild(formRow(t('textObj.italic'), italicInp));
  content.appendChild(formRow(t('textObj.color'), colorInp));
  content.appendChild(formRow(t('textObj.stroke'), strokeInp));
  content.appendChild(formRow(t('textObj.strokeWidth'), strokeWidthInp));
  content.appendChild(formRow(t('textObj.strokeColor'), strokeColorInp));
  content.appendChild(formRow(t('textObj.align'), alignSel));
  content.appendChild(formRow(t('textObj.lineHeight'), lineHeightInp));
  content.appendChild(formRow(t('textObj.letterSpacing'), letterSpacingInp));

  const read = () => {
    let font = fontSel.value;
    if (font === FONT_CUSTOM) font = (customFont.value || '').trim() || initial.font;
    const color = hexToRgba(colorInp.value) || [1, 1, 1, 1];
    let strokeColor = null, strokeWidth = 0;
    if (strokeInp.checked) {
      strokeColor = hexToRgba(strokeColorInp.value) || [1, 1, 1, 1];
      strokeWidth = parseFloat(strokeWidthInp.value);
    }
    return {
      text: textInp.value,
      font,
      fontSize: parseFloat(sizeInp.value),
      weight: weightSel.value,
      italic: italicInp.checked,
      color,
      strokeColor,
      strokeWidth,
      align: alignSel.value,
      lineHeight: parseFloat(lineHeightInp.value),
      letterSpacing: parseFloat(letterSpacingInp.value),
    };
  };

  return buildModal({
    title,
    content,
    buttons: [
      { label: t('common.cancel'), value: 'cancel' },
      { label: t('common.ok'), value: 'ok', primary: true },
    ],
  }).then(v => {
    if (v !== 'ok') return null;
    const style = read();
    if (!String(style.text).trim()) {
      return modalAlert(t('textObj.errTitle'), t('textObj.textEmpty')).then(() => null);
    }
    if (!isFinite(style.fontSize) || style.fontSize < 4) style.fontSize = 24;
    if (!isFinite(style.lineHeight) || style.lineHeight < 0.5) style.lineHeight = 1;
    if (!isFinite(style.letterSpacing)) style.letterSpacing = 0;
    if (!isFinite(style.strokeWidth)) style.strokeWidth = 0;
    return onOk(style);
  });
}

// 工具栏「文字」工具：在视口点按处新建文字对象并生成粒子。
export async function openTextCreate(pos) {
  await ensureTextFonts();
  return openTextStyleModal({
    title: t('textObj.createTitle'),
    initial: {
      text: '', font: FONT_STACKS[0].family, fontSize: 24, weight: 'normal', italic: false,
      color: [1, 1, 1, 1], strokeColor: null, strokeWidth: 0,
      align: 'left', lineHeight: 1, letterSpacing: 0,
    },
    onOk: (s) => {
      pushUndo();
      const tx = buildTextObject({ ...s, st: Math.round(state.time), life: -1 });
      tx.plane = state.drawPlane === 'XY' || state.drawPlane === 'YZ' ? state.drawPlane : 'XZ';
      generateTextParticles(tx, { pos, plane: tx.plane });
      rebuildPoints();
      refreshTimelineTree();
      refreshAllPanelsLight();
      return true;
    },
  });
}

// 编辑样式：先删旧粒子再按新样式重新生成（st/life 保留；中心取旧字符包围盒质心）。
export async function openTextEdit(tx) {
  await ensureTextFonts();
  const style = await openTextStyleModal({
    title: t('textObj.editTitle'),
    initial: {
      text: tx.text, font: tx.font, fontSize: tx.fontSize, weight: tx.weight, italic: tx.italic,
      color: tx.color, strokeColor: tx.strokeColor, strokeWidth: tx.strokeWidth,
      align: tx.align, lineHeight: tx.lineHeight, letterSpacing: tx.letterSpacing,
    },
    onOk: (s) => {
      pushUndo();
      // 中心取当前字符质心，避免样式变化后整体漂移
      const center = [0, 0, 0];
      let n = 0;
      for (const c of tx.chars || []) {
        center[0] += c.pos[0]; center[1] += c.pos[1]; center[2] += c.pos[2];
        n++;
      }
      if (n > 0) { center[0] /= n; center[1] /= n; center[2] /= n; }
      removeTextParticles(tx);
      Object.assign(tx, s);
      generateTextParticles(tx, { pos: center, plane: tx.plane || 'XZ' });
      rebuildPoints();
      refreshTimelineTree();
      refreshAllPanelsLight();
      return true;
    },
  });
  return style;
}

export async function renameTextObject(tx) {
  const name = await modalPrompt(t('textObj.renameTitle'), tx.name, t('textObj.namePlaceholder'), {
    validate: v => {
      const n = (v || '').trim();
      if (!n) return { ok: false, message: t('textObj.nameEmpty') };
      const dup = findTextObjectByName(n);
      if (dup && dup !== tx) return { ok: false, message: tf('textObj.nameTaken', n) };
      return { ok: true };
    },
  });
  if (!name) return;
  const n = name.trim();
  if (n === tx.name) return;
  pushUndo();
  tx.name = n;
  refreshTimelineTree(true);
}

// 时间轴行内双击重命名（树侧调用）
export function renameTextObjectDirect(tx, raw) {
  const nn = (raw || '').trim();
  if (!nn || nn === tx.name) { refreshTimelineTree(true); return false; }
  const dup = findTextObjectByName(nn);
  if (dup && dup !== tx) {
    modalAlert(t('textObj.renameTitle'), tf('textObj.nameTaken', nn));
    refreshTimelineTree(true);
    return false;
  }
  pushUndo();
  tx.name = nn;
  refreshTimelineTree(true);
  return true;
}

export async function deleteTextObjectUI(tx) {
  const ok = await modalConfirm(t('textObj.deleteTitle'), tf('textObj.deleteMsg', tx.name));
  if (!ok) return;
  pushUndo();
  deleteTextObject(tx);
  rebuildPoints();
  refreshTimelineTree();
  refreshAllPanelsLight();
}

// 时间轴文字行右键菜单
export function showTextContextMenu(x, y, tx) {
  import('./tree.js').then(({ showContextMenu }) => {
    showContextMenu(x, y, [
      { label: t('textObj.editStyle'), action: () => openTextEdit(tx) },
      { label: t('common.rename'), action: () => renameTextObject(tx) },
      { label: t('common.delete'), danger: true, action: () => deleteTextObjectUI(tx) },
    ]);
  });
}