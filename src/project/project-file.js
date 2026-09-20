// 工程文件容器：STORE-only ZIP（`project.json` + `audio/<id>.<fmt>` 原始字节）。
//
// 为什么不把音频 base64 塞进 JSON：示波器这类工程要放无损整曲（96kHz 立体声 5:56 ≈ 130MB），
// base64 会涨到 175MB —— 打开时先整段读成 JS 字符串再 JSON.parse，白等几秒、白占几百 MB。
// 拆成 zip 条目后：JSON 只有几百 KB（解析瞬间完成），音频按条目原样读，不解码、不膨胀。
// 读端同时兼容老格式（纯 JSON，音频在 audioData 里），所以旧工程照常打开。

import { buildZip, parseZip } from '../export/zip.js';

const td = new TextDecoder();

export const PROJECT_ENTRY = 'project.json';
export const AUDIO_DIR = 'audio/';

/** zip 魔数（本地文件头）：'PK\x03\x04' */
export function isProjectZip(bytes) {
  return !!bytes && bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

const extOf = (a) => (a.fmt === 'wav' ? 'wav' : 'ogg');

/**
 * 打包工程：doc 里的 `audioData` 丢掉，音频改存独立条目。
 * @param {object} doc exportProject() 的结果
 * @param {Array<{id:string,name:string,fmt:string,data:Uint8Array}>} audios 资产（带原始字节）
 * @returns {Uint8Array}
 */
export function packProject(doc, audios) {
  const clean = { ...doc };
  const list = (audios || []).filter(a => a && a.data && a.data.length);
  clean.audioFiles = list.map(a => `${a.id}.${extOf(a)}`);   // 清单：读端按 id 找条目，不靠猜名字
  delete clean.audioData;
  const entries = { [PROJECT_ENTRY]: JSON.stringify(clean) };
  for (const a of list) entries[AUDIO_DIR + a.id + '.' + extOf(a)] = a.data;
  return buildZip(entries);
}

/**
 * 解包：zip → { doc, audio }；老的纯 JSON → { doc, audio: null }（音频仍在 doc.audioData 里）。
 * audio 是 Map<资产id, Uint8Array>，条目是原字节的视图（不复制）。
 * @returns {{doc: object, audio: Map<string, Uint8Array>|null}}
 */
export function unpackProject(bytes) {
  if (!isProjectZip(bytes)) return { doc: JSON.parse(td.decode(bytes)), audio: null };
  const entries = parseZip(bytes, { copy: false });
  const json = entries.get(PROJECT_ENTRY);
  if (!json) throw new Error('工程文件里没有 ' + PROJECT_ENTRY);
  const doc = JSON.parse(td.decode(json));
  const audio = new Map();
  for (const a of doc.audios || []) {
    for (const ext of ['wav', 'ogg']) {
      const b = entries.get(AUDIO_DIR + a.id + '.' + ext);
      if (b) { audio.set(a.id, b); break; }
    }
  }
  return { doc, audio };
}
