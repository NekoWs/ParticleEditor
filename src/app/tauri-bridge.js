// Tauri 桌面/安卓客户端与 Web 之间的文件读写桥（浏览器里没有 Tauri 运行时，isTauri() 返回 false）。

import { open, save } from '@tauri-apps/plugin-dialog';
import { readFile, writeTextFile, writeFile } from '@tauri-apps/plugin-fs';

import { state } from '../state/constants.js';

export function isTauri() {
  // noinspection JSUnresolvedVariable
  return typeof window !== 'undefined' && !!window.__TAURI_INTERNALS__;
}

export function lastPath() { return state.projectFile.path; }
export function setLastPath(path) { state.projectFile.path = path; }

// 弹出系统文件选择器，按二进制读工程（容器可能是 zip）。取消返回 null。
export async function openProjectPicker() {
  const picked = await open({
    multiple: false,
    filters: [{ name: 'ParticleDrawing', extensions: ['pdraw', 'json'] }],
  });
  const path = Array.isArray(picked) ? picked[0] : picked;
  if (!path) return null;
  const bytes = await readFile(path);
  const name = path.split(/[\\/]/).pop() || 'project.pdraw';
  return { name, bytes, path };
}

// 弹出系统保存对话框并写入 data（字符串或 Uint8Array）。取消返回 null。
export async function saveFilePicker(suggestedName, ext, data) {
  const cleanExt = ext.replace('.', '');
  const picked = await save({
    defaultPath: suggestedName,
    filters: [{ name: cleanExt.toUpperCase(), extensions: [cleanExt] }],
  });
  if (!picked) return null;
  if (typeof data === 'string') await writeTextFile(picked, data);
  else await writeFile(picked, data instanceof Uint8Array ? data : new Uint8Array(data));
  return picked;
}

// 直接覆盖写入已知路径（Ctrl+S 保存到上次选的文件）。
export async function writeProjectBytes(path, bytes) {
  await writeFile(path, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
}

// 桌面端原生关窗不触发 beforeunload，所以在这里拦截做未保存确认；无此 API 时悄悄跳过。
export async function installCloseGuard(confirmClose) {
  if (!isTauri()) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const appWindow = getCurrentWindow();
    await appWindow.onCloseRequested(async (event) => {
      if (!state.dirty) return;
      event.preventDefault();
      const r = await confirmClose();
      if (r === 'cancel') return;
      await appWindow.destroy();
    });
  } catch (e) { /* 忽略：非桌面端或无该 API */ }
}
