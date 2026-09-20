// 分量级轨道求值与索引缓存（纯逻辑，不碰 DOM / THREE）。
// 渲染缓冲见 render.js。

import { COMP_INDEX, compPr, DEG2RAD, RAD2DEG, state, getParticle, getFunction, particleIndexCache, setParticleIndex, setFunctionIndex, setPlainParticles } from '../state/constants.js';
import { easeVal } from '../script/easing.js';
import { scriptMatMul, scriptRotX, scriptRotY, scriptRotZ, scriptRotAxis } from '../script/script-lang.js';
import { rotateVector } from '../viewport/interaction.js';
import { audioContentMs, audioInContent, audioOwnerId, audioPropBase, audioSpeedOf } from './audio-props.js';

// 粒子基础分量值（无轨道）
export function baseComponent(p, prop, comp) {
  if (prop === 'pos') return p.pos[COMP_INDEX[comp]];
  if (prop === 'col') return p.color[COMP_INDEX[comp]];
  if (prop === 'vel') return (p.vel || [0, 0, 0])[COMP_INDEX[comp]];
  if (prop === 'scl') return (p.scale || [1, 1, 1])[COMP_INDEX[comp]];
  return 0;
}

// 粒子完整基础向量
export function baseValue(p, prop) {
  if (prop === 'pos') return p.pos.slice(0, 3);
  if (prop === 'col') return p.color.slice(0, 4);
  if (prop === 'vel') return (p.vel || [0, 0, 0]).slice(0, 3);
  if (prop === 'rot' || prop === 'spin' || prop === 'center') return [0, 0, 0];
  const s = p.scale || [1, 1, 1];
  return [s[0], s[1], s[2]];
}

// 零向量（按属性）
export function zeroArray(prop) {
  if (prop === 'pos' || prop === 'rot' || prop === 'spin' || prop === 'center' || prop === 'vel' || prop === 'scl') return [0, 0, 0];
  if (prop === 'col') return [0, 0, 0, 0];
  return [0];
}

// 轨道插值（标量）：b[2] 缓动含义（后一关键帧控制前一段）
// 带每轨道缓存：同一轨道在同一 T 下的值固定（组/函数轨道被多粒子共享时大幅加速）
export function trackValueAt(tr, T, fallback) {
  const kfs = tr.kf;
  if (!kfs || kfs.length === 0) return fallback;
  if (tr._t === T) return tr._v;
  let result;
  if (T <= kfs[0][0]) result = kfs[0][1];
  else if (T >= kfs[kfs.length - 1][0]) result = kfs[kfs.length - 1][1];
  else {
    for (let i = 0; i < kfs.length - 1; i++) {
      const a = kfs[i], b = kfs[i + 1];
      if (T >= a[0] && T <= b[0]) {
        const dur = b[0] - a[0];
        const e = easeVal(dur === 0 ? 1 : (T - a[0]) / dur, b[2]);
        result = a[1] + (b[1] - a[1]) * e;
        break;
      }
    }
    if (result === undefined) return fallback; // 异常（kf 无序）：不缓存
  }
  tr._t = T;
  tr._v = result;
  return result;
}

// 求值索引缓存（rebuildPoints 每次重建，避免 O(N) / O(N·M) 线性扫描）
export let trackIndexCache = null;        // Map: pr -> Map(id -> track)
export let opTracksCache = null;          // Array<track>（op 模式轨道）
export let groupSetCache = null;          // Map: gname -> Set<id>
export let groupMemberIndexCache = null;  // Map: particleId -> Set<gname>
export let groupCentroidPosCache = null;  // Map: gname -> [x,y,z]
export let groupOpDeltaCache = null;      // Map: gname -> Map(pr -> delta)：op 增量预计算（per 组）
export let fxOpDeltaCache = null;         // Map: fxId -> Map(pr -> delta)：op 增量预计算（per 函数对象）
// 「该帧该函数对象有没有自转/公转」的预计算表（per 帧，见 buildOpDeltaCache）。只有 T 对得上才用，
// 免得鼠标事件之类拿另一个时间的 T 来查表得出错的结果。
let fxOrientCache = null;                 // Map: fxId -> { spin, rot }（只含有自转/公转的那些）
let fxOrientCacheT = null;
export let groupXformCache = null;        // Map: gname -> { rotTr, setTr, op, pivot }：组变换预计算（组-only 粒子快路径）
export let fxSclTrackCache = null;        // Map: fxId -> scl 轨道（函数对象整体缩放，pr='scl'）

// 10 个分量轨道 pr 顺序（组变换预计算用，与 positions/colors 写入一致）
export const TRACK_COMP_ORDER = ['pos.x', 'pos.y', 'pos.z', 'col.r', 'col.g', 'col.b', 'col.a', 'scl.x', 'scl.y', 'scl.z'];
// pr -> 粒子分量轨道槽下标（p._tr 数组，13 槽：10 分量 + vel 3）
export const PR_TO_IDX = {
  'pos.x': 0, 'pos.y': 1, 'pos.z': 2,
  'col.r': 3, 'col.g': 4, 'col.b': 5, 'col.a': 6,
  'scl.x': 7, 'scl.y': 8, 'scl.z': 9,
  'vel.x': 10, 'vel.y': 11, 'vel.z': 12,
};

export let trVersion = 0; // 每次 buildParticleIndex 递增，配合 p._trVersion 判断 p._tr 是否过期
export function buildParticleIndex() {
  const map = new Map();
  const plain = [];
  for (const p of state.particles) {
    map.set(p.id, p);
    if (!p.fx) plain.push(p);
  }
  setParticleIndex(map);
  setPlainParticles(plain);
  const fm = new Map();
  for (const f of state.functions) fm.set(f.id, f);
  setFunctionIndex(fm);
  trVersion++;
}

export function buildTrackIndex() {
  const opTracks = [];
  const pidx = particleIndexCache;
  const tracks = state.tracks;
  for (let i = 0; i < tracks.length; i++) {
    const tr = tracks[i];
    tr._t = undefined; // 清空每轨道求值缓存（轨道内容可能已变，见 trackValueAt）
    if (tr.ids.length === 1) {
      const id = tr.ids[0];
      const c0 = id.charCodeAt(0);
      // 排除 'g:' 组 / 't:' 文字 / 'f:' 函数 / 'c:' 摄像机 / 'a:' 音频轨道（普通/派生粒子轨道）
      if (c0 !== 103 && c0 !== 116 && c0 !== 102 && c0 !== 99 && c0 !== 97) {
        let idx = tr._idx;
        if (idx === undefined) { idx = PR_TO_IDX[tr.pr]; tr._idx = (idx === undefined) ? -1 : idx; }
        if (idx >= 0) {
          const p = pidx.get(id);
          if (p) {
            if (p._trVersion !== trVersion) { p._tr = new Array(13); p._trVersion = trVersion; }
            p._tr[idx] = tr;
          }
        }
      }
    }
    if (tr.m === 'op') opTracks.push(tr);
  }
  trackIndexCache = null; // 置空：findTrackByPr 需要时再重建（见 buildTrackIndexMap）
  opTracksCache = opTracks;
}

// 用到时才重建 pr -> id -> track 两级索引（只有编辑类操作调用 findTrackByPr 时才构建）
export function buildTrackIndexMap() {
  const map = new Map();
  for (const tr of state.tracks) {
    if (tr.ids.length === 1) {
      let byId = map.get(tr.pr);
      if (!byId) { byId = new Map(); map.set(tr.pr, byId); }
      byId.set(tr.ids[0], tr);
    }
  }
  trackIndexCache = map;
}

// 属主索引（particleId -> 所属 owner 键集合）+ owner Set + owner 质心缓存。
// owner 键 = 'g:组名'（用户组）或 't:文字id'（文字对象，成员来自 chars[].particles）。
export function buildGroupIndex() {
  const memberIdx = new Map();
  const sets = new Map();
  const centroids = new Map();
  const addOwner = (key, members) => {
    const s = new Set(members);
    sets.set(key, s);
    for (const id of members) {
      let gs = memberIdx.get(id);
      if (!gs) { gs = new Set(); memberIdx.set(id, gs); }
      gs.add(key);
    }
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (const id of members) {
      const m = getParticle(id);
      if (!m) continue;
      sx += m.pos[0]; sy += m.pos[1]; sz += m.pos[2]; n++;
    }
    if (n > 0) centroids.set(key, [sx / n, sy / n, sz / n]);
  };
  for (const [gname, members] of Object.entries(state.groups)) addOwner('g:' + gname, members);
  for (const tx of state.texts) {
    const members = [];
    for (const c of tx.chars || []) for (const id of c.particles || []) members.push(id);
    if (members.length > 0) addOwner('t:' + tx.id, members);
  }
  rebuildTextById();
  groupMemberIndexCache = memberIdx;
  groupSetCache = sets;
  groupCentroidPosCache = centroids;
}

// 按 pr + id 精确查找轨道（O(1)；索引清空时用到再重建）
export function findTrackByPr(pr, id) {
  if (!trackIndexCache) buildTrackIndexMap();
  const byId = trackIndexCache.get(pr);
  return byId ? (byId.get(id) || null) : null;
}

// 文字对象 id 索引（buildGroupIndex 时重建，给 owner 空间/质心查询 O(1)）
export let textByIdCache = new Map();
function rebuildTextById() {
  const m = new Map();
  for (const tx of state.texts) m.set(tx.id, tx);
  textByIdCache = m;
}

// owner 键（'g:名' | 't:id'）的自转空间；缺省 local
export function ownerSpinSpace(okey) {
  if (okey.startsWith('g:')) return (state.groupSpinSpace && state.groupSpinSpace[okey.slice(2)] === 'world') ? 'world' : 'local';
  if (okey.startsWith('t:')) {
    const tx = textByIdCache.get(okey.slice(2));
    return (tx && tx.spinSpace === 'world') ? 'world' : 'local';
  }
  return 'local';
}
// owner 键的公转空间；缺省 local
export function ownerRotSpace(okey) {
  if (okey.startsWith('g:')) return (state.groupRotSpace && state.groupRotSpace[okey.slice(2)] === 'world') ? 'world' : 'local';
  if (okey.startsWith('t:')) {
    const tx = textByIdCache.get(okey.slice(2));
    return (tx && tx.rotSpace === 'world') ? 'world' : 'local';
  }
  return 'local';
}
// owner 键的成员列表（组或文字对象）
export function ownerMemberIds(okey) {
  if (okey.startsWith('g:')) return state.groups[okey.slice(2)] || [];
  if (okey.startsWith('t:')) {
    const tx = textByIdCache.get(okey.slice(2));
    const ids = [];
    if (tx) for (const c of tx.chars || []) for (const id of c.particles || []) ids.push(id);
    return ids;
  }
  return [];
}

// 某 id 在某分量的 set 轨道（优先级：自身 > 所属 owner（组/文字） > 函数对象）
export function findSetTrackFor(id, prop, comp) {
  const pr = compPr(prop, comp);
  const own = findTrackByPr(pr, id);
  if (own && own.m !== 'op') return own;
  const gs = groupMemberIndexCache && groupMemberIndexCache.get(id);
  if (gs && prop !== 'scl' && prop !== 'rot' && prop !== 'spin' && prop !== 'center') {
    // owner scl 只做成员位置的整体缩放，不覆盖粒子大小（粒子 scl 仍可取函数对象/自身轨道）；
    // 旋转类（rot/spin/center）不继承 owner/函数对象轨道，粒子行只显示自身值。
    for (const okey of gs) {
      const tr = findTrackByPr(pr, okey);
      if (tr && tr.m !== 'op') return tr;
    }
  }
  const p = getParticle(id);
  if (p && p.fx && prop !== 'rot' && prop !== 'spin' && prop !== 'center') {
    const tr = findTrackByPr(pr, 'f:' + p.fx);
    if (tr && tr.m !== 'op') return tr;
  }
  return null;
}

// 预计算 op 轨道在时间 T 的增量（按 owner/函数对象聚合到分量 pr），给 compOpDelta 直接查表用，
// 避免每个粒子重复遍历 opTracksCache 与 trackValueAt。
export function buildOpDeltaCache(T) {
  const gMap = new Map();
  const fMap = new Map();
  for (const tr of opTracksCache) {
    if (tr.kf.length === 0) continue;
    const v = trackValueAt(tr, T, 0);
    for (const id of tr.ids) {
      if (id.startsWith('g:') || id.startsWith('t:')) {
        let m = gMap.get(id);
        if (!m) { m = new Map(); gMap.set(id, m); }
        m.set(tr.pr, (m.get(tr.pr) || 0) + v);
      } else if (id.startsWith('f:')) {
        const fid = id.slice(2);
        let m = fMap.get(fid);
        if (!m) { m = new Map(); fMap.set(fid, m); }
        m.set(tr.pr, (m.get(tr.pr) || 0) + v);
      }
    }
  }
  groupOpDeltaCache = gMap;
  fxOpDeltaCache = fMap;
  // 「这个函数对象在这一帧有没有自转/公转」也按帧预计算：currentVisualDerived 每帧每颗粒子都要问一次，
  // 直算要拼字符串 + 建数组（每颗粒子 4 个短命对象）。只记非零的那些，没轨道就不进表。
  const oMap = new Map();
  for (const fx of state.functions) {
    const spin = trackVec3At('spin', 'f:' + fx.id, T).some(v => v !== 0);
    const rot = trackVec3At('rot', 'f:' + fx.id, T).some(v => v !== 0);
    if (spin || rot) oMap.set(fx.id, { spin, rot });
  }
  fxOrientCache = oMap;
  fxOrientCacheT = T;
}

// 3x3 行主序矩阵 → 扁平 9 元素数组（自转/公转矩阵共用）。
function mat3ToRow9(M) {
  return [M.m[0][0], M.m[0][1], M.m[0][2], M.m[1][0], M.m[1][1], M.m[1][2], M.m[2][0], M.m[2][1], M.m[2][2]];
}

// 预计算每个 owner（用户组 'g:名' / 文字对象 't:id'）的变换
// （rot 轨道引用 / set 轨道引用 / op 增量数组 / 质心），
// 单-owner 粒子（无自身轨道、只属一个 owner）走快路径，绕过 findSetTrackFor 的重复 Map 查询。
export function buildGroupXforms(T) {
  const xforms = new Map();
  const ownerKeys = [];
  for (const name of Object.keys(state.groups)) ownerKeys.push('g:' + name);
  for (const tx of state.texts) ownerKeys.push('t:' + tx.id);
  for (const okey of ownerKeys) {
    const setTr = TRACK_COMP_ORDER.map(pr => {
      const tr = findTrackByPr(pr, okey);
      return (tr && tr.m !== 'op' && tr.kf.length) ? tr : null;
    });
    const velTr = ['vel.x', 'vel.y', 'vel.z'].map(pr => {
      const tr = findTrackByPr(pr, okey);
      return (tr && tr.kf.length) ? tr : null;
    });
    // owner 自转/公转：预计算复合旋转矩阵。自转在前，局部公转时公转轴跟随自转姿态。
    const spin0 = (() => { const tr = findTrackByPr('spin.x', okey); return (tr && tr.m !== 'op' && tr.kf.length) ? trackValueAt(tr, T, 0) : 0; })();
    const spin1 = (() => { const tr = findTrackByPr('spin.y', okey); return (tr && tr.m !== 'op' && tr.kf.length) ? trackValueAt(tr, T, 0) : 0; })();
    const spin2 = (() => { const tr = findTrackByPr('spin.z', okey); return (tr && tr.m !== 'op' && tr.kf.length) ? trackValueAt(tr, T, 0) : 0; })();
    const spinSpace = ownerSpinSpace(okey);
    let spinMat = null;
    if (spin0 !== 0 || spin1 !== 0 || spin2 !== 0) {
      const M = spinMatrix([spin0, spin1, spin2], spinSpace);
      spinMat = mat3ToRow9(M);
    }
    const rot0 = (() => { const tr = findTrackByPr('rot.x', okey); return (tr && tr.m !== 'op' && tr.kf.length) ? trackValueAt(tr, T, 0) : 0; })();
    const rot1 = (() => { const tr = findTrackByPr('rot.y', okey); return (tr && tr.m !== 'op' && tr.kf.length) ? trackValueAt(tr, T, 0) : 0; })();
    const rot2 = (() => { const tr = findTrackByPr('rot.z', okey); return (tr && tr.m !== 'op' && tr.kf.length) ? trackValueAt(tr, T, 0) : 0; })();
    const rotSpace = ownerRotSpace(okey);
    let orbitMat = null;
    if (rot0 !== 0 || rot1 !== 0 || rot2 !== 0) {
      const M = rotSpace === 'local'
        ? orbitLocalMatrix([rot0, rot1, rot2], [spin0, spin1, spin2], spinSpace)
        : spinMatrix([rot0, rot1, rot2], 'world');
      orbitMat = mat3ToRow9(M);
    }
    const orbitCenter = [
      (() => { const tr = findTrackByPr('center.x', okey); return (tr && tr.m !== 'op' && tr.kf.length) ? trackValueAt(tr, T, 0) : 0; })(),
      (() => { const tr = findTrackByPr('center.y', okey); return (tr && tr.m !== 'op' && tr.kf.length) ? trackValueAt(tr, T, 0) : 0; })(),
      (() => { const tr = findTrackByPr('center.z', okey); return (tr && tr.m !== 'op' && tr.kf.length) ? trackValueAt(tr, T, 0) : 0; })(),
    ];
    const opMap = groupOpDeltaCache ? groupOpDeltaCache.get(okey) : null;
    const op = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    if (opMap) for (let i = 0; i < 10; i++) op[i] = opMap.get(TRACK_COMP_ORDER[i]) || 0;
    // owner 整体缩放（位置级）：set scl 覆盖默认 1，op scl 在 1 上叠加增量。
    const scale = [
      setTr[7] ? trackValueAt(setTr[7], T, 1) : 1,
      setTr[8] ? trackValueAt(setTr[8], T, 1) : 1,
      setTr[9] ? trackValueAt(setTr[9], T, 1) : 1,
    ];
    if (opMap) {
      scale[0] += opMap.get('scl.x') || 0;
      scale[1] += opMap.get('scl.y') || 0;
      scale[2] += opMap.get('scl.z') || 0;
    }
    xforms.set(okey, {
      setTr, velTr, op, spinMat, orbitMat, orbitCenter, pivot: groupCentroidPosCache.get(okey),
      scale, hasScale: scale[0] !== 1 || scale[1] !== 1 || scale[2] !== 1,
      hasSet: setTr.some(t => t !== null), hasSpin: spinMat !== null, hasRot: orbitMat !== null,
      hasOp: op.some(v => v !== 0), hasVel: velTr.some(t => t !== null),
    });
  }
  groupXformCache = xforms;
}

// 预计算函数对象的整体 scl 轨道（pr 为 scl.x/scl.y/scl.z），给 currentVisualDerived 快速路径查询用
export function buildFxSclTrackCache() {
  const map = new Map();
  for (const tr of state.tracks) {
    if (tr.ids.length === 1 && tr.ids[0].charCodeAt(0) === 102 && tr.m !== 'op' && tr.kf.length) {
      const fid = tr.ids[0].slice(2);
      let arr = map.get(fid);
      if (!arr) { arr = [null, null, null]; map.set(fid, arr); }
      if (tr.pr === 'scl.x') arr[0] = tr;
      else if (tr.pr === 'scl.y') arr[1] = tr;
      else if (tr.pr === 'scl.z') arr[2] = tr;
    }
  }
  fxSclTrackCache = map;
}

// 组/文字/函数对象在某分量的 op 增量（标量累加）
export function compOpDelta(p, prop, comp, T) {
  const pr = compPr(prop, comp);
  let delta = 0;
  if (groupOpDeltaCache) {
    const gs = groupMemberIndexCache && groupMemberIndexCache.get(p.id);
    if (gs) {
      for (const okey of gs) {
        const m = groupOpDeltaCache.get(okey);
        if (m) { const v = m.get(pr); if (v) delta += v; }
      }
    }
    if (p.fx) {
      const m = fxOpDeltaCache.get(p.fx);
      if (m) { const v = m.get(pr); if (v) delta += v; }
    }
    return delta;
  }
  for (const tr of opTracksCache) {
    if (tr.pr !== pr || tr.kf.length === 0) continue;
    for (const id of tr.ids) {
      if (id.startsWith('g:') || id.startsWith('t:')) {
        const members = groupSetCache.get(id);
        if (members && members.has(p.id)) delta += trackValueAt(tr, T, 0);
      } else if (id.startsWith('f:') && p.fx === id.slice(2)) {
        delta += trackValueAt(tr, T, 0);
      }
    }
  }
  return delta;
}

// 仅组/文字 op 增量（标量累加；与 compOpDelta 的 owner 部分一致）
export function compGroupOpDelta(p, prop, comp, T) {
  const pr = compPr(prop, comp);
  let delta = 0;
  if (groupOpDeltaCache) {
    const gs = groupMemberIndexCache && groupMemberIndexCache.get(p.id);
    if (gs) {
      for (const okey of gs) {
        const m = groupOpDeltaCache.get(okey);
        if (m) { const v = m.get(pr); if (v) delta += v; }
      }
    }
    return delta;
  }
  for (const tr of opTracksCache) {
    if (tr.pr !== pr || tr.kf.length === 0) continue;
    for (const id of tr.ids) {
      if (!id.startsWith('g:') && !id.startsWith('t:')) continue;
      const members = groupSetCache.get(id);
      if (members && members.has(p.id)) delta += trackValueAt(tr, T, 0);
    }
  }
  return delta;
}

// 仅函数对象 op 增量（标量累加；与 compOpDelta 的 fx 部分一致）
export function compFxOpDelta(p, prop, comp, T) {
  const pr = compPr(prop, comp);
  if (!p.fx) return 0;
  let delta = 0;
  if (fxOpDeltaCache) {
    const m = fxOpDeltaCache.get(p.fx);
    if (m) { const v = m.get(pr); if (v) delta += v; }
    return delta;
  }
  for (const tr of opTracksCache) {
    if (tr.pr !== pr || tr.kf.length === 0) continue;
    for (const id of tr.ids) {
      if (id.startsWith('f:') && p.fx === id.slice(2)) delta += trackValueAt(tr, T, 0);
    }
  }
  return delta;
}

// 某 id（'g:name' | 'f:fxId' | 'c:camId'）某三分量属性在 T 时刻的向量（无轨道分量取 0）。
function trackVec3At(prop, id, T) {
  return ['x', 'y', 'z'].map(c => {
    const tr = findTrackByPr(prop + '.' + c, id);
    return tr ? trackValueAt(tr, T, 0) : 0;
  });
}

// 某 id 的 rot（公转）向量（三个分量，度）
export function rotVectorAt(id, T) { return trackVec3At('rot', id, T); }

// 某 id 的自转向量（三个分量，度）
export function spinVectorAt(id, T) { return trackVec3At('spin', id, T); }

// 某 id 的公转中心（世界坐标；无 center 轨道时默认世界原点）
export function orbitCenterAt(id, T) { return trackVec3At('center', id, T); }

// 绕 pivot 按欧拉角 XYZ（度）旋转一个点。
export function rotatePointAround(value, pivot, rotDeg) {
  let r = [value[0] - pivot[0], value[1] - pivot[1], value[2] - pivot[2]];
  r = rotateVector(r, [1, 0, 0], rotDeg[0] * DEG2RAD);
  r = rotateVector(r, [0, 1, 0], rotDeg[1] * DEG2RAD);
  r = rotateVector(r, [0, 0, 1], rotDeg[2] * DEG2RAD);
  return [pivot[0] + r[0], pivot[1] + r[1], pivot[2] + r[2]];
}

// 把 3x3 矩阵（{m:[[...]]}）应用到数组向量 [x,y,z]。
export function mat3VecArray(M, v) {
  const m = M.m;
  return [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
  ];
}

// 自转旋转矩阵。world = extrinsic XYZ（Rz·Ry·Rx）；local = intrinsic XYZ（Rx·Ry·Rz）。
export function spinMatrix(rotDeg, space) {
  const rx = scriptRotX(rotDeg[0] * DEG2RAD);
  const ry = scriptRotY(rotDeg[1] * DEG2RAD);
  const rz = scriptRotZ(rotDeg[2] * DEG2RAD);
  return space === 'local' ? scriptMatMul(scriptMatMul(rx, ry), rz) : scriptMatMul(scriptMatMul(rz, ry), rx);
}

// 用矩阵绕 pivot 旋转一个点。
export function rotatePointByMatrix(value, pivot, M) {
  const r = [value[0] - pivot[0], value[1] - pivot[1], value[2] - pivot[2]];
  const q = mat3VecArray(M, r);
  return [pivot[0] + q[0], pivot[1] + q[1], pivot[2] + q[2]];
}

// intrinsic XYZ 旋转矩阵 → 欧拉角（度）。
export function eulerFromSpinMatrix(M) {
  const m = M.m;
  const b = Math.asin(Math.max(-1, Math.min(1, m[0][2])));
  const cb = Math.cos(b);
  let a, c;
  if (Math.abs(cb) > 1e-6) {
    a = Math.atan2(-m[1][2], m[2][2]);
    c = Math.atan2(-m[0][1], m[0][0]);
  } else {
    // gimbal lock：b = ±90°，令 a = 0，从矩阵反解 c
    a = 0;
    c = Math.atan2(m[1][0], m[1][1]);
  }
  return [a * RAD2DEG, b * RAD2DEG, c * RAD2DEG];
}

// 从一组欧拉角候选（同一个旋转的等价表示）中选出与 prev 最近的一个（度）。
// Tait-Bryan（intrinsic XYZ / extrinsic ZYX）的等价族：(x±π, π−y, z±π) 与 ±2π 回卷；
// 距离 = 各分量原始角度差的平方和（不用回卷距离，避免 ±360 等价体平分导致选出
// 观感奇怪的 -360 等值）。用于拖拽时保持数值连续，避免 y 越过 ±90° 时
// x/z 突然翻转 ±180（矩阵表示同一旋转，但数值跳变）。
export function eulerNearPrevDeg(deg, prevDeg) {
  const [x, y, z] = deg;
  const [px, py, pz] = prevDeg;
  let best = deg;
  let bestD = Infinity;
  const consider = (cand) => {
    const d = (cand[0] - px) * (cand[0] - px) + (cand[1] - py) * (cand[1] - py) + (cand[2] - pz) * (cand[2] - pz);
    if (d < bestD) { bestD = d; best = cand; }
  };
  for (const m of [-1, 0, 1]) for (const n of [-1, 0, 1]) for (const k of [-1, 0, 1]) {
    consider([x + m * 360, y + n * 360, z + k * 360]);
    for (const s of [1, -1]) {
      consider([x + s * 180 + m * 360, 180 - y + n * 360, z + s * 180 + k * 360]);
    }
  }
  return best;
}

// 同 eulerFromSpinMatrix，但选择与 prevDeg 数值连续的等价表示（拖拽不跳变）。
export function eulerFromSpinMatrixNear(M, prevDeg) {
  return eulerNearPrevDeg(eulerFromSpinMatrix(M), prevDeg);
}

// 在现有局部自转基础上绕局部轴 axis（'X'|'Y'|'Z'）旋转 angle（弧度），返回新欧拉（度）。
// 数值取与 baseDeg 连续的等价表示：越过 ±90° 时不再翻转其它分量 ±180。
export function applyLocalSpinRotation(baseDeg, axis, angle) {
  const M = spinMatrix(baseDeg, 'local');
  const R = axis === 'X' ? scriptRotX(angle) : axis === 'Y' ? scriptRotY(angle) : scriptRotZ(angle);
  return eulerFromSpinMatrixNear(scriptMatMul(M, R), baseDeg);
}

// 绕任意局部轴（数组单位向量）旋转 angle（弧度）的局部自转合成（数值连续）。
export function applyLocalSpinRotationVec(baseDeg, axisVec, angle) {
  const M = spinMatrix(baseDeg, 'local');
  const R = scriptRotAxis(axisVec, angle);
  return eulerFromSpinMatrixNear(scriptMatMul(M, R), baseDeg);
}

// 3x3 矩阵转置。
function mat3Transpose(M) {
  const m = M.m;
  return { t: 'mat3', m: [
    [m[0][0], m[1][0], m[2][0]],
    [m[0][1], m[1][1], m[2][1]],
    [m[0][2], m[1][2], m[2][2]],
  ] };
}

// 局部公转的世界旋转矩阵：M = M_spin · M_localOrbit · M_spinᵀ。
// 即公转轴跟随对象自转后的姿态（局部轴）。
export function orbitLocalMatrix(rotDeg, spinDeg, spinSpace) {
  const Ms = spinMatrix(spinDeg, spinSpace);
  const Mo = spinMatrix(rotDeg, 'local');
  return scriptMatMul(scriptMatMul(Ms, Mo), mat3Transpose(Ms));
}

// 局部公转合成：在现有局部公转基础上绕局部轴 axis 旋转 angle（弧度）。
// 与自转不同，公转拖拽是在局部帧左乘增量（等价世界轴旋转后写回局部公转欧拉）。
// 数值取与 baseRot 连续的等价表示：越过 ±90° 时不再翻转其它分量 ±180。
export function applyLocalOrbitRotation(baseRot, axis, angle) {
  const M = spinMatrix(baseRot, 'local');
  const R = axis === 'X' ? scriptRotX(angle) : axis === 'Y' ? scriptRotY(angle) : scriptRotZ(angle);
  return eulerFromSpinMatrixNear(scriptMatMul(R, M), baseRot);
}

export function applyLocalOrbitRotationVec(baseRot, axisVec, angle) {
  const M = spinMatrix(baseRot, 'local');
  const R = scriptRotAxis(axisVec, angle);
  return eulerFromSpinMatrixNear(scriptMatMul(R, M), baseRot);
}

// owner 变换 pivot（优先索引缓存，回退到质心重算）
export function groupPivot(okey) {
  return (groupCentroidPosCache && groupCentroidPosCache.get(okey)) || ownerCentroidValueFallback(okey);
}

// 质心回退（owner 无缓存时重算；编辑期调用）
export function ownerCentroidValueFallback(okey) {
  const members = ownerMemberIds(okey).map(getParticle).filter(Boolean);
  if (members.length === 0) return [0, 0, 0];
  const sum = [0, 0, 0];
  for (const m of members) { sum[0] += m.pos[0]; sum[1] += m.pos[1]; sum[2] += m.pos[2]; }
  return [sum[0] / members.length, sum[1] / members.length, sum[2] / members.length];
}

// 普通粒子的自身公转（只有 rot，无自转）：绕粒子自己的 center 轨道旋转。
export function applyParticleOrbit(p, value, T) {
  if (p.fx) return value; // 派生粒子没有独立公转轨道
  const rot = rotVectorAt(p.id, T);
  if (rot[0] === 0 && rot[1] === 0 && rot[2] === 0) return value;
  return rotatePointAround(value, orbitCenterAt(p.id, T), rot);
}

// 粒子四边形朝向（自转，度，仅非广告牌时可见）：
// 非派生粒子读自身 spin 轨道；派生粒子读脚本写入的 p.rotation / p.billboard / p.spinSpace。
export function particleOrientAt(p, T) {
  if (p.fx) {
    return {
      rot: Array.isArray(p.rotation) ? p.rotation.slice(0, 3) : [0, 0, 0],
      space: p.spinSpace === 'world' ? 'world' : 'local',
      billboard: p.billboard == null ? true : !!p.billboard,
    };
  }
  return {
    rot: spinVectorAt(p.id, T),
    space: p.spinSpace === 'world' ? 'world' : 'local',
    billboard: p.billboard == null ? true : !!p.billboard,
  };
}

// 自转：组/文字绕自身质心、函数对象绕自身 center 旋转（spin 轨道）。
// 粒子自身 spin 是四边形朝向（仅非广告牌可见），不改位置，由渲染端 particleOrientAt 读取。
// 空间：'world'（世界轴）或 'local'（局部轴，intrinsic XYZ）。
export function applySelfRotation(p, value, T) {
  const gs = groupMemberIndexCache && groupMemberIndexCache.get(p.id);
  if (gs) {
    for (const okey of gs) {
      const spin = spinVectorAt(okey, T);
      if (spin[0] === 0 && spin[1] === 0 && spin[2] === 0) continue;
      const space = ownerSpinSpace(okey);
      return rotatePointByMatrix(value, groupPivot(okey), spinMatrix(spin, space));
    }
  }
  if (p.fx) {
    const spin = spinVectorAt('f:' + p.fx, T);
    if (spin[0] === 0 && spin[1] === 0 && spin[2] === 0) return value;
    const fx = getFunction(p.fx);
    const space = (fx && fx.spinSpace === 'world') ? 'world' : 'local';
    return rotatePointByMatrix(value, fx ? fx.center.slice() : [0, 0, 0], spinMatrix(spin, space));
  }
  return value;
}

// 公转：组/文字/函数对象绕各自 center 轨道旋转（rot 轨道）。
export function applyOrbitRotation(p, value, T) {
  const gs = groupMemberIndexCache && groupMemberIndexCache.get(p.id);
  if (gs) {
    for (const okey of gs) {
      const rot = rotVectorAt(okey, T);
      if (rot[0] === 0 && rot[1] === 0 && rot[2] === 0) continue;
      const pivot = orbitCenterAt(okey, T);
      const space = ownerRotSpace(okey);
      if (space === 'local') {
        const spin = spinVectorAt(okey, T);
        const spinSpace = ownerSpinSpace(okey);
        return rotatePointByMatrix(value, pivot, orbitLocalMatrix(rot, spin, spinSpace));
      }
      return rotatePointAround(value, pivot, rot);
    }
  }
  if (p.fx) {
    const rot = rotVectorAt('f:' + p.fx, T);
    if (rot[0] === 0 && rot[1] === 0 && rot[2] === 0) return value;
    const fx = getFunction(p.fx);
    const pivot = orbitCenterAt('f:' + p.fx, T);
    const space = (fx && fx.rotSpace === 'world') ? 'world' : 'local';
    if (space === 'local') {
      const spin = spinVectorAt('f:' + p.fx, T);
      const spinSpace = (fx && fx.spinSpace === 'world') ? 'world' : 'local';
      return rotatePointByMatrix(value, pivot, orbitLocalMatrix(rot, spin, spinSpace));
    }
    return rotatePointAround(value, pivot, rot);
  }
  return value;
}

// 组/文字整体缩放向量（作用于成员相对 owner 中心的偏移，而非粒子大小）。默认 [1,1,1]。
export function groupScaleAt(okey, T) {
  return ['x', 'y', 'z'].map(c => {
    const tr = findTrackByPr('scl.' + c, okey);
    if (tr && tr.kf.length > 0) {
      if (tr.m === 'op') return 1 + trackValueAt(tr, T, 0);
      return trackValueAt(tr, T, 1);
    }
    return 1;
  });
}

// 把粒子位置按所属 owner 的整体缩放变换（围绕 owner 质心，使用相对坐标）。
export function applyGroupScale(p, value, T) {
  const gs = groupMemberIndexCache && groupMemberIndexCache.get(p.id);
  if (gs) {
    for (const okey of gs) {
      const s = groupScaleAt(okey, T);
      if (s[0] === 1 && s[1] === 1 && s[2] === 1) continue;
      const pivot = groupPivot(okey);
      return [
        pivot[0] + (value[0] - pivot[0]) * s[0],
        pivot[1] + (value[1] - pivot[1]) * s[1],
        pivot[2] + (value[2] - pivot[2]) * s[2],
      ];
    }
  }
  return value;
}

// 粒子位置：set 覆盖 → 组整体缩放 → 粒子公转 → 自转 → 公转 → op 增量
export function particlePosition(p, T) {
  let pos = ['x', 'y', 'z'].map(c => {
    let v = baseComponent(p, 'pos', c);
    const tr = findSetTrackFor(p.id, 'pos', c);
    if (tr && tr.kf.length > 0) v = trackValueAt(tr, T, v);
    return v;
  });
  pos = applyGroupScale(p, pos, T);
  pos = applyParticleOrbit(p, pos, T);
  pos = applySelfRotation(p, pos, T);
  pos = applyOrbitRotation(p, pos, T);
  pos = pos.map((v, i) => v + compOpDelta(p, 'pos', ['x', 'y', 'z'][i], T));
  return pos;
}

// 粒子某分量值：基础 → set 覆盖 → op 增量
// 注意：scl 不走 compOpDelta——组 scl op 只作用于成员位置的整体缩放，不缩放粒子大小。
export function componentValueAt(p, prop, comp, T) {
  let v = baseComponent(p, prop, comp);
  const tr = findSetTrackFor(p.id, prop, comp);
  if (tr && tr.kf.length > 0) v = trackValueAt(tr, T, v);
  if (prop !== 'scl') v += compOpDelta(p, prop, comp, T);
  return v;
}

// 粒子某属性完整向量（分量级拼装）
export function particleValueAt(p, prop, T) {
  if (prop === 'pos') return particlePosition(p, T);
  if (prop === 'col') return ['r', 'g', 'b', 'a'].map(c => componentValueAt(p, 'col', c, T));
  if (prop === 'vel') return ['x', 'y', 'z'].map(c => componentValueAt(p, 'vel', c, T));
  if (prop === 'rot') return [0, 0, 0]; // 粒子无自身 rot
  return ['x', 'y', 'z'].map(c => componentValueAt(p, 'scl', c, T));
}

export function currentVisual(p) {
  if (p.fx) return currentVisualDerived(p, state.time);
  return {
    pos: particleValueAt(p, 'pos', state.time),
    color: particleValueAt(p, 'col', state.time),
    scale: particleValueAt(p, 'scl', state.time),
  };
}

// 派生粒子的视觉分量：渲染主循环每帧每颗粒子都要取一次（5000 粒子 = 每帧 5000 次），返回的对象与
// 三个数组统一复用同一份 scratch，省掉每帧几万个短命对象。
// **约定**：消费方要么当帧读完（渲染主循环、框选判定），要么自己 slice；要跨帧存下来的地方（拖拽
// 起点快照）必须 slice —— 下一次调用就会覆写这三个数组。
const DERIVED_OUT = { pos: [0, 0, 0], color: [1, 1, 1, 1], scale: [1, 1, 1] };
const XYZ = ['x', 'y', 'z'];

// 派生粒子读取存储值（脚本在 tick/process 中已直接写入 p.pos/p.color/p.scale），
// 再按「组缩放 → 自转 → 函数对象 pos op → 公转 → 组 op」顺序叠加整体变换。
// 返回的 scale 为三分量数组 [sx,sy,sz]：粒子自己可按轴（脚本 p.scale 写向量），函数对象缩放轨道也能分轴。
export function currentVisualDerived(p, T) {
  const out = DERIVED_OUT;
  const op = out.pos, oc = out.color, os = out.scale;
  const fx = getFunction(p.fx);
  if (!fx) {
    op[0] = 0; op[1] = 0; op[2] = 0;
    oc[0] = 1; oc[1] = 1; oc[2] = 1; oc[3] = 1;
    os[0] = 1; os[1] = 1; os[2] = 1;
    return out;
  }
  // 函数对象级视图变换（脚本 this.viewScale/this.viewOffset）：整条迹线的一次全局变换，套在粒子的
  // 局部坐标上 —— 位置 = pos × scale + offset，尺寸同样 × scale（均匀，不分轴）。缺省 1 / 0 时无变化。
  const view = (fx._runtime && fx._runtime.view) || null;
  const vs = view && Number.isFinite(view.scale) ? view.scale : 1;
  const vo = view && Array.isArray(view.offset) ? view.offset : null;
  const vx = vo && Number.isFinite(vo[0]) ? vo[0] : 0;
  const vy = vo && Number.isFinite(vo[1]) ? vo[1] : 0;
  const vz = vo && Number.isFinite(vo[2]) ? vo[2] : 0;
  // 粒子自己的按轴尺寸先留住：函数对象的缩放轨道只覆盖有轨道的那一轴。
  const sc = Array.isArray(p.scale) ? p.scale : null;
  const b0 = sc && Number.isFinite(sc[0]) ? sc[0] : 1;
  const b1 = sc && Number.isFinite(sc[1]) ? sc[1] : b0;
  const b2 = sc && Number.isFinite(sc[2]) ? sc[2] : 1;
  const center = fx.center || [0, 0, 0];
  const pp = p.pos || null;
  op[0] = (pp ? pp[0] || 0 : 0) * vs + vx + center[0];
  op[1] = (pp ? pp[1] || 0 : 0) * vs + vy + center[1];
  op[2] = (pp ? pp[2] || 0 : 0) * vs + vz + center[2];
  const pc = p.color;
  if (pc) { oc[0] = pc[0]; oc[1] = pc[1]; oc[2] = pc[2]; oc[3] = pc[3]; }
  else { oc[0] = 1; oc[1] = 1; oc[2] = 1; oc[3] = 1; }
  const sclTrs = (fxSclTrackCache && fxSclTrackCache.get(p.fx)) || null;
  os[0] = (sclTrs && sclTrs[0] ? trackValueAt(sclTrs[0], T, b0) : b0) * vs;
  os[1] = (sclTrs && sclTrs[1] ? trackValueAt(sclTrs[1], T, b1) : b1) * vs;
  os[2] = (sclTrs && sclTrs[2] ? trackValueAt(sclTrs[2], T, b2) : b2) * vs;
  const gs = groupMemberIndexCache && groupMemberIndexCache.get(p.id);
  const hasFxOp = fxOpDeltaCache && fxOpDeltaCache.has(p.fx);
  // 自转/公转先查按帧预计算的表（每颗粒子问一次，直算要拼 key + 建数组）；T 对不上就退回直算。
  let hasFxSpin;
  let hasFxRot;
  if (fxOrientCacheT === T) {
    const o = fxOrientCache.get(p.fx);
    hasFxSpin = o ? o.spin : false;
    hasFxRot = o ? o.rot : false;
  } else {
    hasFxSpin = spinVectorAt('f:' + p.fx, T).some(v => v !== 0);
    hasFxRot = rotVectorAt('f:' + p.fx, T).some(v => v !== 0);
  }
  if (!gs && !hasFxOp && !hasFxSpin && !hasFxRot) {
    // 快速路径：无组关联、无函数 op / 自转 / 公转（这些 helper 无事可做时原样返回入参）
    return out;
  }
  let pos = applyGroupScale(p, op, T);
  pos = applySelfRotation(p, pos, T);
  // 函数对象整体 pos op 位移必须在公转之前生效：对象实际世界位置应绕公转中心旋转。
  // 组 op 位移仍保持公转之后（与组变换顺序一致）。
  for (let ci = 0; ci < 3; ci++) pos[ci] += compFxOpDelta(p, 'pos', XYZ[ci], T);
  pos = applyOrbitRotation(p, pos, T);
  for (let ci = 0; ci < 3; ci++) pos[ci] += compGroupOpDelta(p, 'pos', XYZ[ci], T);
  if (pos !== op) { op[0] = pos[0]; op[1] = pos[1]; op[2] = pos[2]; }
  return out;
}

/**
 * 派生粒子可见性判断（编辑器与播放器用同一套规则）：
 * - `T < fx.st`：未出场，隐藏；
 * - 对象整体时长 `fx.duration`（毫秒）：`duration > 0` 且 `T - fx.st >= duration` 时隐藏；
 *   `duration <= 0` 视为无时长上限。
 * 逐粒子寿命由运行时按经过毫秒递减并移除到期粒子（spawn 模型），此处不再二次判定。
 */
export function fxParticleVisible(fx, T) {
  const st = (fx && fx.st) || 0;
  if (T < st) return false;
  const dur = (fx && fx.duration) || 0;
  return !(dur > 0 && T - st >= dur);
}

// 结构变化（轨道/粒子/函数对象）时由 rebuildIndexes 失效；播放/拖动期间不失效。
let _maxMsCache = 0;
let _maxMsValid = false;

export function invalidateMaxMsCache() {
  _maxMsValid = false;
}

export function maxMs() {
  if (_maxMsValid) return _maxMsCache;
  let m = 0;
  for (const tr of state.tracks) for (const k of tr.kf) m = Math.max(m, k[0]);
  // 粒子起始时间与有限寿命计入时长；函数对象跨度 = st + extent（变量关键帧 或 依赖 t 时的 duration）
  for (const p of state.particles) {
    if (p.fx) continue;
    const s = p.st || 0;
    if (s > m) m = s;
    const life = typeof p.life === 'number' ? p.life : -1;
    if (life >= 0 && s + life > m) m = s + life;
  }
  for (const fx of state.functions) {
    // 函数对象跨度 = st + extent；extent = max(时长, 变量关键帧最大毫秒)（与图层区 rowSpan 一致）
    let extent = fx.duration || 0;
    for (const v of Object.values(fx.vars)) for (const k of (v.kf || [])) if (k[0] > extent) extent = k[0];
    const end = (fx.st || 0) + extent;
    if (end > m) m = end;
  }
  // 效果（效果线）：时间轴块 start + duration 计入动画总长
  for (const e of state.effects || []) {
    if (!e) continue;
    const s = Number(e.start) || 0;
    if (s > m) m = s;
    const end = s + (Number(e.duration) || 0);
    if (end > m) m = end;
  }
  // 文字对象与音频资产也计入动画总长（时间轴顶层资产行）
  for (const tx of state.texts) {
    const s = tx.st || 0;
    if (s > m) m = s;
    const life = typeof tx.life === 'number' ? tx.life : -1;
    if (life >= 0 && s + life > m) m = s + life;
  }
  for (const a of state.audios) {
    const s = a.st || 0;
    if (s > m) m = s;
    // 内容长度按基础倍速折算到时间轴（倍速 2 = 听完只需一半时间）；倍速打关键帧时不追，属近似
    const end = s + (a.durMs || 0) / audioSpeedOf(audioPropBase(a, 'speed'));
    if (end > m) m = end;
  }
  _maxMsCache = Math.ceil(m);
  _maxMsValid = true;
  return _maxMsCache;
}

// 音频对象的播放属性（轨道属主 'a:<资产id>'，pr = 属性名）：有轨道取轨道值，没有取基础值。
// 表里没有的属性名返回 0（调用方只应该问 audio-props.js 里列出的键）。
export function audioPropAt(a, key, ms) {
  if (!a) return 0;
  const base = audioPropBase(a, key);
  const tr = findTrackByPr(key, audioOwnerId(a.id));
  if (!tr || tr.kf.length === 0) return base;
  return trackValueAt(tr, ms, base);
}

// 播放头处的「内容本地毫秒」（倍速参与映射，钳到 [0, durMs]）：脚本 a.progress / 特征查表用。
export function audioContentMsAt(a, ms) {
  return audioContentMs(ms, a.st || 0, a.durMs || 0, audioPropAt(a, 'speed', ms));
}

// 播放头是否落在音频内容内（a.playing / 预览播放找当前音频用）。
export function audioActiveAt(a, ms) {
  return audioInContent(ms, a.st || 0, a.durMs || 0, audioPropAt(a, 'speed', ms));
}

// 轨道分段积分（线性近似，忽略缓动）：trackValueAt 的常数段 + 线性段面积
export function trackIntegral(tr, time) {
  const kfs = tr.kf;
  if (!kfs || kfs.length === 0) return 0;
  const first = kfs[0], last = kfs[kfs.length - 1];
  if (time <= first[0]) return first[1] * time;
  let acc = first[1] * Math.max(0, first[0]); // [0, first[0]] 常数段
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i], b = kfs[i + 1];
    if (a[0] >= time) break;
    const ts = Math.max(a[0], 0);
    const te = Math.min(b[0], time);
    if (te <= ts) continue;
    const dur = b[0] - a[0];
    if (dur <= 0) continue;
    const f0 = (ts - a[0]) / dur;
    const f1 = (te - a[0]) / dur;
    const v0 = a[1] + (b[1] - a[1]) * f0;
    const v1 = a[1] + (b[1] - a[1]) * f1;
    acc += (v0 + v1) * 0.5 * (te - ts);
  }
  if (time > last[0]) acc += last[1] * (time - last[0]);
  return acc;
}

// 速度从 0 到 time 的位移积分（恒定速度解析，轨道分段线性近似）
export function velOffsetAt(p, time) {
  if (time <= 0) return [0, 0, 0];
  if (p.fx) {
    // 派生粒子：活源初速（t=0 的 p.vel）恒定积分（散开等恒定速度效果精确）
    return ['x', 'y', 'z'].map(c => baseComponent(p, 'vel', c) * time);
  }
  return ['x', 'y', 'z'].map(c => {
    const tr = findSetTrackFor(p.id, 'vel', c);
    if (!tr || tr.kf.length === 0) return baseComponent(p, 'vel', c) * time;
    return trackIntegral(tr, time);
  });
}

