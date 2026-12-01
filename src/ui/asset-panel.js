// 资产库面板（工作区独立选项卡）：全工程共用的货架——签名状态 + 条目列表（名字/版本/规模标签/删除）。
// 样式复用属性面板的行类（.prow）。

import { refreshEffectPanel } from './effect-panel.js';
import { modalAlert } from './ui.js';
import { t, tf } from '../i18n/i18n.js';
import { state } from '../state/constants.js';
import { pushUndo } from '../state/undo.js';
import { compareVersions, itemStats } from '../project/asset-library.js';
import { renderPointSets } from './point-sets.js';

function el(tag, cls) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  return n;
}

export function refreshAssetPanel() {
  const host = document.getElementById('pane-assets');
  if (!host) return;
  host.textContent = '';
  const lib = state.assetLib || { items: [] };
  const items = Array.isArray(lib.items) ? lib.items : [];
  const body = host;
  renderPointSets(body, () => {
    refreshAssetPanel();
    refreshEffectPanel();
  });

  const head = el('p', 'hint');
  head.textContent = tf('lib.summary', items.length);

  // 签名状态：库是人分享的，「谁做的、有没有被改过」要一眼看见。
  // 校验是异步的（WebCrypto），所以先把行搭出来、验完再填字。
  const sigRow = el('div', 'prow pp-lib-sig pp-row-head');
  const sigHead = el('div', 'prow-head');
  const sigLab = el('span', 'prow-label');
  sigLab.textContent = t('lib.sigNone');
  sigHead.appendChild(sigLab);
  sigRow.appendChild(sigHead);
  const signBtn = el('button', 'pp-mini');
  signBtn.type = 'button';
  signBtn.textContent = t('lib.sign');
  if (!state.key || !state.key.private || !state.key.public) {
    signBtn.disabled = true;
    signBtn.title = t('lib.signNoKey');
  } else {
    signBtn.title = t('lib.signHint');
  }
  signBtn.addEventListener('click', async () => {
    const cur = state.assetLib || { items: [] };
    try {
      const libMod = await import('../export/library-sign.js');
      pushUndo();
      state.assetLib = await libMod.signLibrary(cur, state.key, { by: cur.author || '' });
      refreshAssetPanel();
    } catch (e) {
      await modalAlert(e && e.message ? e.message : String(e));
    }
  });
  sigRow.appendChild(signBtn);
  body.appendChild(sigRow);
  void (async () => {
    try {
      const libMod = await import('../export/library-sign.js');
      const res = await libMod.verifyLibrary(lib);
      sigLab.textContent = res.state === 'valid'
        ? tf('lib.sigValid', res.by || '?')
        : (res.state === 'invalid' ? t('lib.sigInvalid') : t('lib.sigNone'));
      sigLab.classList.toggle('pp-sig-bad', res.state === 'invalid');
    } catch { /* 环境不支持 WebCrypto 时保持「未签名」 */ }
  })();

  body.appendChild(head);
  if (!items.length) {
    const empty = el('p', 'hint');
    empty.textContent = t('lib.emptyHint');
    body.appendChild(empty);
    return;
  }
  // 同一 id 的最高版本：用来标「有更新」
  const newest = new Map();
  for (const it of items) {
    const cur = newest.get(it.id);
    if (!cur || compareVersions(it.version, cur) > 0) newest.set(it.id, it.version);
  }
  for (const it of items) {
    const row = el('div', 'prow pp-lib-item pp-row-head');
    const h = el('div', 'prow-head');
    const lab = el('span', 'prow-label');
    const st = itemStats(it);
    const bits = [it.name, it.version];
    if (st.hasEmitter) bits.push(t('lib.tagEmitter'));
    if (st.hasGraph) bits.push(t('lib.tagGraph'));
    if (st.meshVerts) bits.push(tf('lib.tagMesh', st.meshVerts));
    lab.textContent = bits.join(' · ');
    if (newest.get(it.id) !== it.version) {
      lab.classList.add('pp-lib-old');
      lab.title = tf('lib.outdated', newest.get(it.id));
    }
    h.appendChild(lab);
    row.appendChild(h);
    const del = el('button', 'pp-mini');
    del.type = 'button';
    del.textContent = '✕';
    del.title = t('lib.remove');
    del.addEventListener('click', () => {
      pushUndo();
      const i = state.assetLib.items.indexOf(it);
      if (i >= 0) state.assetLib.items.splice(i, 1);
      refreshAssetPanel();
    });
    row.appendChild(del);
    body.appendChild(row);
  }
}
