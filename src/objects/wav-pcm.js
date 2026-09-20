// WAV（PCM）直接读样本：不解码、不生成 Float32 数组，按需从原始字节里取。
//
// 为什么需要它：示波器音乐要靠逐采样画图，素材是 96kHz 无损（整曲 100MB+）。
// 走 decodeAudioData 会一次性生成几百 MB 的 Float32 PCM、还要几秒——打开工程就卡在那里。
// PCM WAV 本身只是交错的整数样本，直接按索引读即可：内存几乎为零、打开不用解码、也不失真。
// OGG 没有这种「直接寻址」的性质（要整段解码），所以那条路仍然走 decodeChannels。

/** WAV 块解析：返回 { channels, rate, bits, float, dataOffset, dataLength, frames }；不是 PCM WAV 时返回 null。 */
export function parseWav(bytes) {
  if (!bytes || bytes.length < 12) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  let channels = 0, rate = 0, bits = 0, float = false, dataOffset = 0, dataLength = 0;
  let o = 12;
  while (o + 8 <= bytes.length) {
    const id = tag(o);
    const size = dv.getUint32(o + 4, true);
    const body = o + 8;
    if (id === 'fmt ') {
      if (body + 16 > bytes.length) return null;
      const audioFormat = dv.getUint16(body, true);
      channels = dv.getUint16(body + 2, true);
      rate = dv.getUint32(body + 4, true);
      bits = dv.getUint16(body + 14, true);
      float = audioFormat === 3;
      if (float) bits = 32;
    } else if (id === 'data') {
      dataOffset = body;
      dataLength = Math.min(size, bytes.length - body);
    }
    o = body + size + (size & 1);
    if (channels && dataLength) break;
  }
  if (!channels || !rate || !dataOffset) return null;
  if (bits !== 16 && !(float && bits === 32)) return null;   // 只支持 16bit 整数与 32bit 浮点 PCM
  const bytesPerSample = bits / 8;
  const frames = Math.floor(dataLength / (bytesPerSample * channels));
  if (frames <= 0) return null;
  return { channels, rate, bits, float, dataOffset, dataLength, frames };
}

/** 某帧某声道的样本值（-1..1）。越界返回 0，与 pcmSampleAt 的静音约定一致。 */
export function wavSample(w, bytes, frame, ch) {
  if (frame < 0 || frame >= w.frames || ch < 0 || ch >= w.channels) return 0;
  const bps = w.bits / 8;
  const o = w.dataOffset + (frame * w.channels + ch) * bps;
  if (o + bps > bytes.length) return 0;
  // DataView 建一次就够：逐采样读波形时一帧几万次，每次 new 一个比读样本本身还贵，这些临时对象
  // 还会堆成 GC 尖峰。按 (wavInfo, bytes) 这一对缓存，换字节就重建。
  let dv = w._dv;
  if (dv === undefined || w._dvBytes !== bytes) {
    dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    w._dv = dv;
    w._dvBytes = bytes;
  }
  if (w.float) return dv.getFloat32(o, true);
  return dv.getInt16(o, true) / 32768;
}

/**
 * 取一段样本，拼成独立可解码的小 WAV（头部照抄、只改 RIFF/data 长度）。
 * 用途：整曲无损素材上百 MB，播放时按窗口解码几十秒就够，不必一次解出整首的 Float32 PCM。
 */
export function sliceWav(bytes, w, startFrame, frameCount) {
  const bps = (w.bits / 8) * w.channels;
  const from = Math.max(0, Math.min(w.frames, Math.floor(startFrame)));
  const count = Math.max(0, Math.min(Math.floor(frameCount), w.frames - from));
  const bodyLen = count * bps;
  const headLen = w.dataOffset;
  const out = new Uint8Array(headLen + bodyLen);
  out.set(bytes.subarray(0, headLen), 0);
  out.set(bytes.subarray(w.dataOffset + from * bps, w.dataOffset + from * bps + bodyLen), headLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(4, 4 + (headLen - 8) + bodyLen, true);          // RIFF size = 文件长度 − 8
  dv.setUint32(w.dataOffset - 4, bodyLen, true);               // data 块长度
  return out;
}
