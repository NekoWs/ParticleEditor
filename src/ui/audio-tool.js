// 音频资产 UI：「导入」菜单入口、时间轴音频行右键菜单（重命名/删除）。
// 资产操作走撤销栈：存档只复制元数据与取整后的特征列，原始音频字节共享引用不复制。

import { t, tf } from '../i18n/i18n.js';
import { state, setDirty } from '../state/constants.js';
import { pushUndo } from '../state/undo.js';
import { importAudioFile, deleteAudioAsset, findAudioAssetByName } from '../objects/audio-assets.js';
import { modalPrompt, modalAlert, modalConfirm } from './ui.js';
import { refreshTimelineTree } from './timeline-tree.js';
import { refreshAllPanelsLight } from './timeline-layers.js';
import { refreshPropPanel } from './prop-panel.js';

export function initAudioImportMenu() {
  const menu = document.getElementById('menu-import');
  if (!menu || document.getElementById('btn-import-audio')) return;
  const btn = document.createElement('button');
  btn.id = 'btn-import-audio';
  btn.className = 'dd-item';
  const span = document.createElement('span');
  span.textContent = t('audioObj.import');
  btn.appendChild(span);
  menu.appendChild(btn);

  const fileEl = document.createElement('input');
  fileEl.type = 'file';
  fileEl.accept = '.ogg,.wav,audio/ogg,audio/wav';
  fileEl.hidden = true;
  document.body.appendChild(fileEl);
  btn.addEventListener('click', () => {
    document.querySelectorAll('.menu').forEach(m => m.classList.remove('open'));
    fileEl.click();
  });
  fileEl.addEventListener('change', async () => {
    const file = fileEl.files && fileEl.files[0];
    fileEl.value = '';
    if (!file) return;
    try {
      const asset = await importAudioFile(file);
      let name = asset.name, k = 1;
      while (findAudioAssetByName(name)) name = asset.name + '_' + (k++);
      asset.name = name;
      pushUndo();
      state.audios.push(asset);
      setDirty(true);
      refreshTimelineTree();
      refreshAllPanelsLight();
      refreshPropPanel();   // 选中面板若停在音频上，信息行（长度/BPM 等）要跟着更新
    } catch (e) {
      await modalAlert(t('audioObj.errTitle'), e.message || String(e));
    }
  });
}

export async function renameAudioAsset(a) {
  const name = await modalPrompt(t('audioObj.renameTitle'), a.name, t('audioObj.namePlaceholder'), {
    validate: v => {
      const n = (v || '').trim();
      if (!n) return { ok: false, message: t('audioObj.nameEmpty') };
      const dup = findAudioAssetByName(n);
      if (dup && dup !== a) return { ok: false, message: tf('audioObj.nameTaken', n) };
      return { ok: true };
    },
  });
  if (!name) return;
  const n = name.trim();
  if (n === a.name) return;
  pushUndo();
  a.name = n;
  setDirty(true);
  refreshTimelineTree(true);
}

// 时间轴行内双击重命名（树侧调用）
export function renameAudioAssetDirect(a, raw) {
  const nn = (raw || '').trim();
  if (!nn || nn === a.name) { refreshTimelineTree(true); return false; }
  const dup = findAudioAssetByName(nn);
  if (dup && dup !== a) {
    void modalAlert(t('audioObj.renameTitle'), tf('audioObj.nameTaken', nn));
    refreshTimelineTree(true);
    return false;
  }
  pushUndo();
  a.name = nn;
  setDirty(true);
  refreshTimelineTree(true);
  return true;
}

export async function deleteAudioAssetUI(a) {
  const ok = await modalConfirm(t('audioObj.deleteTitle'), tf('audioObj.deleteMsg', a.name));
  if (!ok) return;
  pushUndo();
  deleteAudioAsset(a);
  setDirty(true);
  refreshTimelineTree(true);
  refreshAllPanelsLight();
  refreshPropPanel();
}

// 时间轴音频行右键菜单
export function showAudioContextMenu(x, y, a) {
  import('./object-tree.js').then(({ showContextMenu }) => {
    showContextMenu(x, y, [
      { label: t('common.rename'), action: () => renameAudioAsset(a) },
      { label: t('common.delete'), danger: true, action: () => deleteAudioAssetUI(a) },
    ]);
  });
}