// 文字工具：视口点按立即创建文字对象（默认文本、时长 3s）并生成粒子，无弹窗。
// 样式编辑全部在属性面板（panels.js 的文字区）进行，改样式即时重新生成粒子。
// 重新生成保留对象级 't:' 轨道（位置/旋转等动画），对象级广告牌设置沿用。

import { t, tf } from '../core/i18n.js';
import { state } from '../core/constants.js';
import { modalPrompt, modalConfirm, modalAlert } from './ui.js';
import { pushUndo, beginContinuous, endContinuous } from '../state/undo.js';
import { rebuildPoints } from '../core/animation.js';
import {
  buildTextObject, generateTextParticles, removeTextParticles, deleteTextObject,
  ensureTextFonts, findTextObjectByName, textMembersHaveKeyframes,
} from '../core/text-objects.js';
import { refreshTimelineTree } from './timeline-tree.js';
import { refreshAllPanelsLight } from './timeline-layers.js';
import { ensurePanelOpen } from './workspace.js';
import { selectTextObject } from '../interaction/interaction.js';

// 文字样式连续编辑会话令牌（applyTextStyle 与 endTextStyleEdit 共用）
let _styleTok = null;

// 工具栏「文字」工具：在视口点按处立即新建文字对象并生成粒子，选中并切到属性页。
export async function openTextCreate(pos) {
  await ensureTextFonts();
  pushUndo();
  const tx = buildTextObject({ st: Math.round(state.time), life: 3000 });
  tx.plane = 'XZ';
  try {
    generateTextParticles(tx, { pos, plane: tx.plane });
  } catch (e) {
    state.texts = state.texts.filter(x => x !== tx);
    console.warn('[text] generate failed:', e);
    await modalAlert(t('textObj.createTitle'), t('textObj.genFailed'));
    return;
  }
  selectTextObject(tx.id);
  rebuildPoints();
  refreshTimelineTree();
  refreshAllPanelsLight();
  ensurePanelOpen('props');
  return tx;
}

// 重生成前记录当前字符质心（样式变化后整体不漂移）
function textCenterNow(tx) {
  const c = [0, 0, 0];
  let n = 0;
  for (const ch of tx.chars || []) {
    c[0] += ch.pos[0]; c[1] += ch.pos[1]; c[2] += ch.pos[2];
    n++;
  }
  if (n > 0) return [c[0] / n, c[1] / n, c[2] / n];
  return [0, 0, 0];
}

// 样式实时编辑：写入样式字段并立即重新生成粒子（保留 't:' 轨道）。
// continuous=true 表示连续编辑（输入过程），撤销只在第一次推。
// 成员粒子带关键帧时先确认一次：只在一次连续编辑会话里问第一次，避免改字号时逐字弹窗。
let kfLossOkFor = null;
let kfLossPrompting = false;

export function applyTextStyle(tx, patch, continuous = false) {
  if (kfLossOkFor !== tx.id && textMembersHaveKeyframes(tx)) {
    if (kfLossPrompting) return;
    kfLossPrompting = true;
    void modalConfirm(t('textObj.regenTitle'), t('textObj.regenWarn')).then(ok => {
      kfLossPrompting = false;
      // 拒绝时不重生成，输入框会由属性面板的每帧回显还原成原值
      if (!ok) return;
      kfLossOkFor = tx.id;
      applyTextStyle(tx, patch, continuous);
    });
    return;
  }
  if (continuous) _styleTok = beginContinuous(_styleTok); else pushUndo();
  const center = textCenterNow(tx);
  removeTextParticles(tx);
  Object.assign(tx, patch);
  try {
    generateTextParticles(tx, { pos: center, plane: tx.plane || 'XZ' });
  } catch (e) {
    // 生成失败（过大/无可见像素）：保留空记录，提示
    tx.chars = [];
    void modalAlert(t('textObj.createTitle'), t('textObj.genFailed'));
  }
  rebuildPoints();
  refreshTimelineTree();
  refreshAllPanelsLight();
}

// 结束连续样式编辑（输入框 change 调用）
export function endTextStyleEdit() { kfLossOkFor = null; endContinuous(_styleTok); _styleTok = null; }

// 对象级广告牌批量设置：应用到文字全部成员粒子
export function setTextBillboard(tx, on) {
  pushUndo();
  tx.billboard = !!on;
  for (const c of tx.chars || []) {
    for (const id of c.particles || []) {
      const p = state.particles.find(q => q.id === id);
      if (p) p.billboard = !!on;
    }
  }
  rebuildPoints();
}

// 文字对象自转/公转空间切换（属性面板 W/L 按钮）
export function toggleTextSpinSpace(tx) {
  pushUndo();
  tx.spinSpace = tx.spinSpace === 'world' ? 'local' : 'world';
  rebuildPoints();
}
export function toggleTextRotSpace(tx) {
  pushUndo();
  tx.rotSpace = tx.rotSpace === 'world' ? 'local' : 'world';
  rebuildPoints();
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
    void modalAlert(t('textObj.renameTitle'), tf('textObj.nameTaken', nn));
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
      { label: t('textObj.editStyle'), action: () => { selectTextObject(tx.id); rebuildPoints(); refreshTimelineTree(); ensurePanelOpen('props'); } },
      { label: t('common.rename'), action: () => renameTextObject(tx) },
      { label: t('common.delete'), danger: true, action: () => deleteTextObjectUI(tx) },
    ]);
  });
}