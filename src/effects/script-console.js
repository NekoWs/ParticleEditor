// 脚本层控制台：print(...) 输出与脚本错误的会话内缓冲。
// 只是 UI 状态，不进工程数据（换工程时 clearAllConsoles 清空）。
// 预览每帧重跑同一段脚本会反复打印同一行，相邻同文本合并计数（xN），否则缓冲瞬间被冲爆。

const MAX_LINES = 250;   // 单层最多留这么多行（超了丢最旧的）
const MAX_TEXT = 200;    // 单行超长截断，避免一行把面板撑爆
const EMPTY = [];

const store = new Map();   // key → { lines: [{kind,text,count}], rev }

/** 控制台归属键：一条脚本层一个（效果 id + 层下标） */
export function consoleKey(effectId, layerIndex) {
  return String(effectId == null ? '' : effectId) + ':' + (Number.isInteger(layerIndex) ? layerIndex : 0);
}

function bucketOf(key) {
  let b = store.get(key);
  if (!b) { b = { lines: [], rev: 0 }; store.set(key, b); }
  return b;
}

/** 追加输出：按行拆分，相邻同文本（同级别）合并计数，超过上限丢最旧的。 */
export function consolePush(key, line, kind = 'info') {
  const k = kind === 'error' ? 'error' : 'info';
  const text = String(line == null ? '' : line);
  const b = bucketOf(key);
  for (const part of text.split('\n')) {
    const clipped = part.length > MAX_TEXT ? part.slice(0, MAX_TEXT) + '…' : part;
    const last = b.lines[b.lines.length - 1];
    if (last && last.kind === k && last.text === clipped) last.count += 1;
    else b.lines.push({ kind: k, text: clipped, count: 1 });
  }
  if (b.lines.length > MAX_LINES) b.lines.splice(0, b.lines.length - MAX_LINES);
  b.rev += 1;
}

/** 该层的输出行（只读；没有输出时返回空数组） */
export function consoleLines(key) {
  const b = store.get(key);
  return b ? b.lines : EMPTY;
}

/** 版本号：变了才有必要重画 DOM */
export function consoleRev(key) {
  const b = store.get(key);
  return b ? b.rev : 0;
}

/** 该层最近一行是不是错误（头部标记用） */
export function consoleHasError(key) {
  const b = store.get(key);
  return !!b && b.lines.length > 0 && b.lines[b.lines.length - 1].kind === 'error';
}

export function consoleClear(key) {
  const b = bucketOf(key);
  b.lines = [];
  b.rev += 1;
}

/** 换工程/新建时清空全部缓冲（效果 id 会重复使用，留着会张冠李戴） */
export function clearAllConsoles() {
  store.clear();
}