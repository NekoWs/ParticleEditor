// 「帮助 → 打开示例工程」：从 public/examples/ 载入内置案例。
// 案例是完整可打开的 .pdraw（v17），点开就能拆开看脚本与轨道。

import { t } from '../core/i18n.js';
import { buildModal, closeUIModal, modalAlert } from './ui.js';
import { loadFile, confirmDiscardChanges } from '../io/io.js';

export const EXAMPLES = [
  { file: '12-spherical-spiral.pdraw', name: 'guide.ex.spiral.name', desc: 'guide.ex.spiral.desc' },
  { file: '15-icosahedron.pdraw', name: 'guide.ex.icosa.name', desc: 'guide.ex.icosa.desc' },
  { file: '22-spectrum-wave.pdraw', name: 'guide.ex.spectrum.name', desc: 'guide.ex.spectrum.desc' },
  { file: '34-rgb-cube.pdraw', name: 'guide.ex.rgbcube.name', desc: 'guide.ex.rgbcube.desc' },
  { file: '38-wave-grid.pdraw', name: 'guide.ex.wavegrid.name', desc: 'guide.ex.wavegrid.desc' },
  { file: '40-fireworks.pdraw', name: 'guide.ex.fireworks.name', desc: 'guide.ex.fireworks.desc' },
];

async function loadExample(ex) {
  const r = await confirmDiscardChanges(t('guide.menuExample'));
  if (r === 'cancel') return;
  try {
    const url = new URL('examples/' + ex.file, document.baseURI).href;
    const res = await fetch(url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    // 走与「打开文件」同一条路径：版本检查、密钥补齐、标题刷新都在里面
    await loadFile({ name: ex.file, text: () => Promise.resolve(text) });
  } catch (e) {
    await modalAlert(t('guide.examplesTitle'), t('guide.exampleFail'));
  }
}

export function openExampleWindow() {
  const content = document.createElement('div');
  content.className = 'example-list';
  for (const ex of EXAMPLES) {
    const b = document.createElement('button');
    b.className = 'example-card';
    b.type = 'button';
    const name = document.createElement('div');
    name.className = 'example-name';
    name.textContent = t(ex.name);
    const desc = document.createElement('div');
    desc.className = 'example-desc';
    desc.textContent = t(ex.desc);
    b.appendChild(name);
    b.appendChild(desc);
    b.addEventListener('click', () => { closeUIModal(); void loadExample(ex); });
    content.appendChild(b);
  }
  buildModal({
    title: t('guide.examplesTitle'),
    content,
    buttons: [{ label: t('common.cancel'), value: null }],
  });
}
