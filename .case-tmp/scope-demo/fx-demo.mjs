// 「示波器原理演示（节选 55s）」的函数对象：栅格 + 主光束（两种风格）+ 等权帧积分对照束。
//
// 这个工程演示两套显示模型，面板变量都能一眼对上手边的实物：
//
// ① **AU 莉萨如（X/Y）模式**（Adobe Audition 的显示，主力档）：
//    面板上就四项 —— 模式=莉萨如(X/Y)、样本=16384、声道=声道2、比较=声道1、[ ] 标准化。
//    画法是「把固定 N 个采样点连成一条折线，均匀亮度」：没有余辉、没有触发、
//    「标准化」勾上就是自动撑满（≈ 成品工程的 autoGain），不勾就是固定量程。
//    对应变量：samples（样本）、normalize（标准化）、chX/chY（声道/比较）、gain（不勾标准化时的量程）。
//
// ② **真示波器**（对照档）：
//    光点位置=瞬时电压、余辉=荧光粉指数衰减 exp(-年龄/τ)、亮度∝停留时间（快的笔画暗）、
//    偏转因数固定、AC/DC 耦合。对应变量：tauMs / ageMix / velPow / cutExp / gain / dcBlock。
//
// 两套的**几何画法完全一样**（相邻采样连成定向线段），差别只在亮度策略：
//    AU：所有段同亮（velPow=0）+ 窗口内等权（ageMix=0）→ 「瞬移」的跳跃笔画是明显的直线；
//    真机：按停留时间压暗（velPow=1）+ 指数余辉（ageMix=1）→ 那些跳跃线几乎看不见。
//
// 量纲（与成品工程一致）：粒子位置写「采样单位」的归一化几何，上屏时乘函数对象级视图变换
// this.viewScale（= 增益）；尺寸也乘 viewScale，所以脚本里的线宽要除以它才是常量屏宽。

/** 音频对象名（.pdraw 里 audio 的 name，this.get 的查找键） */
export const AUDIO_NAME = 'Primer';
export const SECTIONS = [AUDIO_NAME];

/**
 * 预设档（面板变量照这套数值拖就是对应风格；工具脚本出对照图也用这份清单）：
 *   original  —— **原视频风格（工程默认）**：有效余辉约 12ms（τ=6ms，窗口 cutExp×τ = 12ms）、
 *                按停留时间给亮度（有速度压暗，所以亮部会随笔尖移动在帧间轮换）、固定量程。
 *                τ 取 6ms 是为了与成品工程对齐到同一条有效余辉：成品是等权固定窗 12ms，平均年龄
 *                = 窗长/2 = 6ms，而指数余辉的平均年龄就是 τ，所以两边都按 6ms 的平均年龄标。
 *                逐帧看原片（276.320/.370/.410）就是这样：单帧署名残缺、亮部一批一批换，
 *                靠视觉暂留才看成完整一句。
 *   auDiag    —— AU 诊断风格：样本 16384 的固定长度折线 + 均匀亮度。这是**诊断视图**，
 *                一次把整句画完所以又全又干净 —— 它不等于原视频，两者别混。
 *   auNorm    —— 同上，勾上 AU 的「标准化」（自动撑满）。
 *   longPersist —— 真机长余辉：τ=150ms，看"同一句话叠很多遍发糊"是什么样。
 */
export const PRESETS = {
  original: { samples: 0, winMs: 0, tauMs: 6, cutExp: 2, ageMix: 1, velPow: 1, normalize: 0, dcBlock: 1 },
  auDiag: { samples: 16384, sampPerSeg: 1, normalize: 0, velPow: 0, ageMix: 0, dcBlock: 0 },
  auNorm: { samples: 16384, sampPerSeg: 1, normalize: 1, velPow: 0, ageMix: 0, dcBlock: 0 },
  longPersist: { samples: 0, winMs: 0, tauMs: 150, cutExp: 4, ageMix: 1, velPow: 1, normalize: 0, dcBlock: 1 },
};

/**
 * 出对照图/实测用的辅助档（不是给人手滑的主档，所以单独一份）：
 *   au4k / au8k / au32k —— AU 诊断视图换样本档，看"一次画多少采样"对画面的影响。
 *   au110              —— 均匀亮度换 110ms 长窗（= 成品工程那一档窗口），长窗才看得全整句。
 *   tau100full / tau100cap —— τ=100ms 的完整分辨率 vs 默认段数闸门（看折线变粗长什么样）。
 */
export const TOOL_PRESETS = {
  au4k: { samples: 4096, sampPerSeg: 1, normalize: 0, velPow: 0, ageMix: 0, dcBlock: 0 },
  au8k: { samples: 8192, sampPerSeg: 1, normalize: 0, velPow: 0, ageMix: 0, dcBlock: 0 },
  au32k: { samples: 32768, sampPerSeg: 1, normalize: 0, velPow: 0, ageMix: 0, dcBlock: 0 },
  au110: { samples: 0, winMs: 110, normalize: 0, velPow: 0, ageMix: 0, dcBlock: 0, tauMs: 20 },
  tau100full: { samples: 0, winMs: 0, normalize: 0, velPow: 1, ageMix: 1, dcBlock: 1, tauMs: 100, segsMax: 20000 },
  tau100cap: { samples: 0, winMs: 0, normalize: 0, velPow: 1, ageMix: 1, dcBlock: 1, tauMs: 100, segsMax: 4000 },
};

/** 按名字取预设（先主档后工具档），给工具脚本用 */
export function presetOf(name) {
  return PRESETS[name] || TOOL_PRESETS[name] || null;
}

// —— ① 栅格（与成品工程同一份定义，暗绿刻蚀线，不发光）——
//noinspection DuplicatedCode —— 这份栅格是刻意从成品工程的 fx.mjs 抄过来的：两边用同一个屏面定义，
// 对照图才有可比性；要改就两边一起改。
const GRID = [
  '// CRT 刻蚀栅格：暗绿点阵 + 中轴亮线 + 外框。静态图形，位置在 setup 里算好。',
  '// 不发光（glow 关）：刻蚀线是印在屏上的，不该有磷光辉光。',
  'func setup() {',
  '  let nx = divsX',
  '  let ny = divsY',
  '  let i = 0',
  '  while (i <= nx) {',
  '    let x = -halfW + (2 * halfW) * i / nx',
  '    let role = 0',
  '    if (i * 2 == nx) { role = 1 }',
  '    if (i == 0 || i == nx) { role = 2 }',
  '    let stp = gridStep',
  '    if (role == 1) { stp = axisStep }',
  '    let n = int(2 * halfH / stp)',
  '    let j = 0',
  '    while (j <= n) {',
  '      let p = this.spawn()',
  '      p.role = role',
  '      p.px = x',
  '      p.py = -halfH + j * stp',
  '      p.scale = dotGrid',
  '      if (role == 1) { p.scale = dotAxis }',
  '      j = j + 1',
  '    }',
  '    i = i + 1',
  '  }',
  '  let i2 = 0',
  '  while (i2 <= ny) {',
  '    let y = -halfH + (2 * halfH) * i2 / ny',
  '    let role2 = 0',
  '    if (i2 * 2 == ny) { role2 = 1 }',
  '    if (i2 == 0 || i2 == ny) { role2 = 2 }',
  '    let stp2 = gridStep',
  '    if (role2 == 1) { stp2 = axisStep }',
  '    let n2 = int(2 * halfW / stp2)',
  '    let j2 = 0',
  '    while (j2 <= n2) {',
  '      let p2 = this.spawn()',
  '      p2.role = role2',
  '      p2.px = -halfW + j2 * stp2',
  '      p2.py = y',
  '      p2.scale = dotGrid',
  '      if (role2 == 1) { p2.scale = dotAxis }',
  '      j2 = j2 + 1',
  '    }',
  '    i2 = i2 + 1',
  '  }',
  '}',
  '',
  'func process() {',
  '  for (const p of this.particles) {',
  '    p.position = [p.px, p.py, 0]',
  '    p.color = color(0.06, 0.62, 0.24, dimGrid)',
  '    if (p.role == 1) { p.color = color(0.10, 0.95, 0.38, dimAxis) }',
  '    if (p.role == 2) { p.color = color(0.08, 0.80, 0.30, dimFrame) }',
  '  }',
  '}',
];

// —— ② 主光束（AU 莉萨如 / 真示波器两套亮度策略）——
// 环的约定：粒子 k 画「采样 k → 采样 k+1」这一段。
//   rx/ry   槽里的采样值（音频单位，默认 X=左声道、Y=右声道）
//   mx/my   段中点、lk 段长（都存成粒子下标，写段时不用再开方）
//   dw      这一段出生时的「停留亮度」（velPow=0 时全是 1）
//   we      年龄因子 exp(-出生以来的时间/τ)（每帧乘一次衰减）
//   wt      dw × we（真机档只维护这一个，每帧一次乘法）
// 逐帧两件事：① 有按龄权重时把已填的段乘衰减并重写颜色 ② 把新进来的采样补成段。
const BEAM = [
  '// 主光束：X = 左声道、Y = 右声道，光点位置就是瞬时电压。',
  '// 亮度 = 停留时间（velPow，AU 要不要压暗）× 年龄权重（ageMix 等权 / exp(-年龄/τ) 余辉）。',
  '// 没有触发、没有周期搜索 —— AU 和真机都没有这两样。',
  '',
  'let rx = []',       // 槽里的采样 X
  'let ry = []',       // 槽里的采样 Y
  'let mx = []',       // 段中点 X（存在「画这一段的粒子」自己的下标里）
  'let my = []',       // 段中点 Y
  'let lk = []',       // 段长（音频单位；上屏由视图变换放大）
  'let dw = []',       // 这一段的停留亮度（出生时定，之后不变）
  'let we = []',       // 这一段的年龄因子 exp(-出生以来的时间/τ)（每帧乘一次衰减）
  'let wt = []',       // dw × we（真机档只维护这一个）
  'let wn = 0',        // 下一个写入槽
  'let nt = -1',       // 下一个要读的采样时刻（内容毫秒）；<0 = 环还没建起来
  'let lx = 0',        // 上一个读到的采样（算笔尖速度用）
  'let ly = 0',
  'let have = 0',      // lx/ly 有没有效
  'let filled = 0',    // 环里已经填了 0..filled-1 这些槽
  'let sumX = 0',      // 环内采样和（增量维护，算直流分量用）
  'let sumY = 0',
  'let pkX = 0',       // 窗口内的峰值跟随（标准化用：时间常数≈一个窗口）
  'let pkY = 0',
  'let lastProg = -1', // 上一帧的播放头（内容毫秒）：余辉按内容时间衰减
  'let segs = 8',      // 环的槽数（在 setup 里由变量算出）
  'let stp = 0.026',   // 相邻采样的时间间隔（ms，在 setup 里由变量算出）
  'let spanMs = 80',   // 窗口长度（ms，在 setup 里由变量算出）',
  '',
  'func setup() {',
  '  let a = this.get("Primer")',
  '  let sr = a.sampleRate',
  '  assert(sr > 0, "音频 PCM 还没就绪（a.sampleRate=0）：等音频解码好再重建这个函数对象")',
  '  assert(segMs > 0 || samples > 0, "segMs（每段多少毫秒）必须大于 0")',
  '  assert(segsMax >= 8, "segsMax（段数上限）至少 8")',
  '  assert(cutExp > 0, "cutExp（窗口取几个 τ）必须大于 0")',
  '  assert(gain > 0, "gain（固定偏转因数）必须大于 0")',
  '  // 窗口长度：',
  '  //   AU 模式（samples>0）：窗口 = 样本数 / 采样率，一段 = 一个采样间隔 —— 这就是 AU 面板上',
  '  //     「样本 16384」的含义（192kHz 下 85.3ms），与图形周期、触发都无关。',
  '  //   真机模式（samples=0）：窗口 = cutExp × τ（更老的段只剩 exp(-cutExp)，扔掉看不出来）；',
  '  //     winMs > 0 时改用 winMs —— 等权风格下窗口长度就是「曝光时间」。',
  '  spanMs = cutExp * tauMs',
  '  if (winMs > 0) { spanMs = winMs }',
  '  if (samples > 0) { spanMs = samples * 1000 / sr }',
  '  segs = int(spanMs / segMs) + 2',
  '  if (samples > 0) { segs = int(samples / sampPerSeg) + 1 }   // AU：一段连 sampPerSeg 个采样（AU 原样是 1）',
  '  // 成本闸门：只有「按龄权重」那条路才每帧重写每一段，所以只有它需要限段数。',
  '  // 等权（AU）只需要每帧写新进来的段，段数给足也没关系（AU 最大档 32768 放得过）。',
  '  let cap = 40000',
  '  if (ageMix > 0.001) { cap = segsMax }',
  '  if (segs > cap) { segs = int(cap) }',
  '  if (segs < 8) { segs = 8 }',
  '  stp = spanMs / segs',
  '  let i = 0',
  '  while (i < segs) {',
  '    rx.push(0)',
  '    ry.push(0)',
  '    mx.push(0)',
  '    my.push(0)',
  '    lk.push(0)',
  '    dw.push(0)',
  '    we.push(0)',
  '    wt.push(0)',
  '    let p = this.spawn()',
  '    p.billboard = false',   // 关掉广告牌，rotation 才是「在 XY 平面里转线段」',
  '    p.scale = 0',           // 环没填满前先藏起来',
  '    i = i + 1',
  '  }',
  '}',
  '',
  'func process() {',
  '  let a = this.get("Primer")',
  '  // 声道/比较：AU 面板上就是这两项。0 = 左声道、1 = 右声道；单声道素材两轴都用 0。',
  '  let cx = int(chX)',
  '  let cy = int(chY)',
  '  if (a.channels < 2) {',
  '    cx = 0',
  '    cy = 0',
  '  }',
  '  let prog = a.progress',
  '',
  '  // ① 耦合：真机面板上的 AC/DC 开关。AC = 把窗口内的平均值当成直流减掉；',
  '  //    DC = 原样显示（有直流偏置时图形会整体偏离屏心）。AU 那两个轴是直连的，没有这一环。',
  '  let nf = filled',
  '  if (nf < 1) { nf = 1 }',
  '  let ox = 0',
  '  let oy = 0',
  '  if (dcBlock > 0.5) {',
  '    ox = sumX / nf',
  '    oy = sumY / nf',
  '  }',
  '  // ② 增益：',
  '  //    normalize=0（AU 不勾标准化 / 真机固定偏转因数）：量程标定死，不随时间变。',
  '  //    normalize=1（AU 勾标准化 ≈ 成品工程的 autoGain）：按窗口峰值撑到画幅 fill。',
  '  //    峰值用「跟随器」近似窗口最大值（每次进来一个采样衰减一点点），不做逐帧全环扫描。',
  '  let gainEff = gain',
  '  if (normalize > 0.5) {',
  '    let pk = pkX',
  '    if (pkY > pk) { pk = pkY }',
  '    if (pk > 0.000001) { gainEff = fill / pk }',
  '  }',
  '  this.viewScale = gainEff',
  '  this.viewOffset = vec2(0 - ox * gainEff, 0 - oy * gainEff)',
  '',
  '  // ③ 首帧、往回拖、改面板变量都会走到这里：环从「现在」往回铺，分几帧补满。',
  '  if (nt < 0) {',
  '    nt = prog - (segs - 1) * stp',
  '    wn = 0',
  '    filled = 0',
  '    sumX = 0',
  '    sumY = 0',
  '    pkX = 0',
  '    pkY = 0',
  '    have = 0',
  '    lastProg = prog',
  '  }',
  '  let dProg = prog - lastProg',
  '  if (dProg < 0) { dProg = 0 }',
  '  lastProg = prog',
  '  // 跳太远（seek/卡顿）：直接对齐到当前窗口，中间读不到的采样丢了不影响画面',
  '  if (nt < prog - segs * stp) { nt = prog - (segs - 1) * stp }',
  '',
  '  // ④ 亮度：这一步是「AU 莉萨如」和「真机」的分界。',
  '  //    ageMix=1（真机余辉）：所有段的年龄都长了 dProg，权重统一乘 exp(-dProg/τ)，逐段重写颜色',
  '  //      （wt 就是「停留亮度 × 年龄因子」，一次乘法就够，最省）。',
  '  //    0<ageMix<1：混合档，dw（出生亮度）不变、we（年龄因子）逐帧衰减。',
  '  //    ageMix=0（AU：窗口内等权）：亮度不随年龄变，出生时写一次就够，这一步整块跳过。',
  '  if (ageMix > 0.999) {',
  '    let decay = exp(0 - dProg / tauMs)',
  '    let k = 0',
  '    while (k < filled) {',
  '      let w = wt[k] * decay',
  '      wt[k] = w',
  '      this.particles[k].color = color(0.30, 1.0, 0.50, bright * w)',
  '      k = k + 1',
  '    }',
  '  } else if (ageMix > 0.001) {',
  '    let decay = exp(0 - dProg / tauMs)',
  '    let eq = 1 - ageMix',
  '    let k = 0',
  '    while (k < filled) {',
  '      let w = we[k] * decay',
  '      we[k] = w',
  '      this.particles[k].color = color(0.30, 1.0, 0.50, bright * dw[k] * (eq + ageMix * w))',
  '      k = k + 1',
  '    }',
  '  }',
  '',
  '  // ⑤ 补充新采样：每帧只补这一小段（环形增量刷新），旧段的几何没变、永远不用重算。',
  '  //    每帧最多补这么多：稳态下是「这一帧该补的 + 一点余量」，首帧补环/卡顿追帧时把活摊到多帧。',
  '  let maxApp = int(this.delta / stp) + int(segs / fillFrames) + 2',
  '  let nNew = 0',
  '  let firstSeg = 0',
  '  let speedRef = slopeRef * stp',   // 参考笔速（每段的位移）：等于它时亮度打满',
  '  let pkDecay = exp(0 - stp / (spanMs * 0.5))',
  '  while (nt <= prog && nNew < maxApp) {',
  '    let x = a.sampleAt(nt, cx)',
  '    let y = a.sampleAt(nt, cy)',
  '    let v = 0',
  '    let dwell = 1',
  '    if (have > 0) {',
  '      let dx = x - lx',
  '      let dy = y - ly',
  '      v = sqrt(dx * dx + dy * dy)',
  '      // 停留时间定律：同样的时间摊在更短的一段上就更亮。AU 不压暗（velPow=0）→ 整条不生效。',
  '      // 笔尖停住时 v=0，亮度封顶在 1（真机上荧光粉会饱和，不会真的无限亮）。',
  '      if (velPow > 0.001 && v > speedRef) { dwell = pow(speedRef / v, velPow) }',
  '    }',
  '    // 年龄因子：这段出生在 nt，出生时是 1，之后每帧乘 exp(-dProg/τ)。ageMix=0 时不参与亮度。',
  '    let age = prog - nt',
  '    if (age < 0) { age = 0 }',
  '    let pm = wn - 1',        // 这一段（上一个采样 → 这个采样）归给粒子 wn-1',
  '    if (pm < 0) { pm = segs - 1 }',
  '    if (nNew == 0) { firstSeg = pm }',
  '    // 峰值跟随（标准化用）：先让旧峰值衰减一点，再让新采样顶上去',
  '    pkX = pkX * pkDecay',
  '    pkY = pkY * pkDecay',
  '    if (x > pkX) { pkX = x }',
  '    if (0 - x > pkX) { pkX = 0 - x }',
  '    if (y > pkY) { pkY = y }',
  '    if (0 - y > pkY) { pkY = 0 - y }',
  '    // AC 耦合的均值跟着环增量维护：加上新采样、减掉被顶掉的那个',
  '    sumX = sumX + x - rx[wn]',
  '    sumY = sumY + y - ry[wn]',
  '    rx[wn] = x',
  '    ry[wn] = y',
  '    mx[pm] = (x + lx) * 0.5',
  '    my[pm] = (y + ly) * 0.5',
  '    if (have > 0) {',
  '      lk[pm] = v',
  '      dw[pm] = dwell',
  '      we[pm] = exp(0 - age / tauMs)',
  '      wt[pm] = dwell * we[pm]',
  '    } else {',
  '      // 环里的第一段没有「上一个采样」，是条从原点接过来的假线：亮度给 0，看不见',
  '      lk[pm] = 0',
  '      dw[pm] = 0',
  '      we[pm] = 0',
  '      wt[pm] = 0',
  '    }',
  '    lx = x',
  '    ly = y',
  '    have = 1',
  '    if (filled < segs) { filled = filled + 1 }',
  '    nNew = nNew + 1',
  '    wn = wn + 1',
  '    if (wn >= segs) { wn = 0 }',
  '    nt = nt + stp',
  '  }',
  '',
  '  // ⑥ 写粒子：只写本帧新追加的那几段。位置是归一化几何、增益与偏移在渲染端按对象套。',
  '  //    线宽要除以 viewScale：渲染端尺寸会跟着它放大，屏上才是常量线宽。',
  '  let vs = this.viewScale',
  '  if (vs < 0.000001) { vs = 0.000001 }',
  '  let ovlL = overlap / 0.2',
  '  let widL = lineW / vs / 0.2',
  '  let eq2 = 1 - ageMix',
  '  let i = 0',
  '  while (i < nNew) {',
  '    let k = firstSeg + i',
  '    if (k >= segs) { k = k - segs }',
  '    let p = this.particles[k]',
  '    let k1 = k + 1',
  '    if (k1 >= segs) { k1 = 0 }',
  '    let len = lk[k]',
  '    if (len < lineW / vs) { len = lineW / vs }   // 采样挤成一点时给最小长度：笔尖停住留个方点',
  '    p.position = vec3(mx[k], my[k], 0)',
  '    p.rotation = vec3(0, 0, atan2(ry[k1] - ry[k], rx[k1] - rx[k]) * RAD2DEG)',
  '    p.scale = vec2(len * ovlL, widL)',
  '    p.color = color(0.30, 1.0, 0.50, bright * dw[k] * (eq2 + ageMix * we[k]))',
  '    i = i + 1',
  '  }',
  '  // 环上「最新 → 最老」那一段不是迹线的一部分（它是把现在接回最老采样的假线），藏掉。',
  '  // 本帧补过采样才会有新的假线；没补（暂停）时上一帧那条还藏着。',
  '  if (nNew > 0) {',
  '    let seam = wn - 1',
  '    if (seam < 0) { seam = segs - 1 }',
  '    this.particles[seam].scale = 0',
  '  }',
  '}',
];

// —— ③ 等权帧积分对照束 ——
// 摄像机曝光：整帧 frameMs 内的笔迹等权累积（快门开着的时候来者不拒，关了一刀切）。
// 和指数余辉的差别正好是这条演示要看的：等权没有「越老越暗」的尾巴，边界是硬切。
// 环长正好等于一帧，所以环本身就是曝光窗口：槽被顶掉时那段自动出了窗口，不需要逐帧调亮度。
// 开关 on 默认 0（关）：关着的时候一个粒子都不碰。
const FRAME_BEAM = [
  '// 对照束：视频帧积分（等权）。环长 = 一帧 frameMs，环本身就是曝光窗口。',
  '// 权重只有 0 和 1（快门），没有指数尾巴 —— 用来和主光束的 exp(-年龄/τ) 对照。',
  '',
  'let rx = []',
  'let ry = []',
  'let mx = []',
  'let my = []',
  'let lk = []',
  'let wn = 0',
  'let nt = -1',
  'let lx = 0',
  'let ly = 0',
  'let have = 0',
  'let filled = 0',
  'let sumX = 0',
  'let sumY = 0',
  'let segs = 8',
  'let stp = 0.026',
  '',
  'func setup() {',
  '  assert(frameMs > 0, "frameMs（一帧曝光多少毫秒）必须大于 0")',
  '  assert(segMs > 0, "segMs（每段代表多少毫秒）必须大于 0")',
  '  assert(gain > 0, "gain（固定偏转因数）必须大于 0")',
  '  segs = int(frameMs / segMs) + 2',
  '  if (segs < 8) { segs = 8 }',
  '  stp = frameMs / segs',
  '  let i = 0',
  '  while (i < segs) {',
  '    rx.push(0)',
  '    ry.push(0)',
  '    mx.push(0)',
  '    my.push(0)',
  '    lk.push(0)',
  '    let p = this.spawn()',
  '    p.billboard = false',
  '    p.scale = 0',
  '    i = i + 1',
  '  }',
  '}',
  '',
  'func process() {',
  '  // 关着就什么都不做（连采样都不读），默认关。',
  '  if (on < 0.5) {',
  '    return',
  '  }',
  '  let a = this.get("Primer")',
  '  let chR = 0',
  '  if (a.channels > 1) { chR = 1 }',
  '  let prog = a.progress',
  '',
  '  let nf = filled',
  '  if (nf < 1) { nf = 1 }',
  '  let ox = 0',
  '  let oy = 0',
  '  if (dcBlock > 0.5) {',
  '    ox = sumX / nf',
  '    oy = sumY / nf',
  '  }',
  '  this.viewScale = gain',
  '  this.viewOffset = vec2(0 - ox * gain, 0 - oy * gain)',
  '',
  '  if (nt < 0) {',
  '    nt = prog - (segs - 1) * stp',
  '    wn = 0',
  '    filled = 0',
  '    sumX = 0',
  '    sumY = 0',
  '    have = 0',
  '  }',
  '  if (nt < prog - segs * stp) { nt = prog - (segs - 1) * stp }',
  '',
  '  let maxApp = int(this.delta / stp) + int(segs / fillFrames) + 2',
  '  let nNew = 0',
  '  let speedRef = slopeRef * stp',
  '  while (nt <= prog && nNew < maxApp) {',
  '    let x = a.sampleAt(nt, 0)',
  '    let y = a.sampleAt(nt, chR)',
  '    let v = 0',
  '    let dwell = 1',
  '    if (have > 0) {',
  '      let dx = x - lx',
  '      let dy = y - ly',
  '      v = sqrt(dx * dx + dy * dy)',
  '      // 停留时间定律：这一段曝光期间笔走得越慢，单位长度上越亮。velPow=0 时同亮（软件风格）。',
  '      if (velPow > 0.001 && v > speedRef) { dwell = pow(speedRef / v, velPow) }',
  '    } else {',
  '      dwell = 0',              // 环里的第一段是条从原点接过来的假线，不显示',
  '    }',
  '    let pm = wn - 1',
  '    if (pm < 0) { pm = segs - 1 }',
  '    sumX = sumX + x - rx[wn]',
  '    sumY = sumY + y - ry[wn]',
  '    rx[wn] = x',
  '    ry[wn] = y',
  '    mx[pm] = (x + lx) * 0.5',
  '    my[pm] = (y + ly) * 0.5',
  '    lk[pm] = v',
  '    lx = x',
  '    ly = y',
  '    have = 1',
  '    if (filled < segs) { filled = filled + 1 }',
  '    nNew = nNew + 1',
  '    wn = wn + 1',
  '    if (wn >= segs) { wn = 0 }',
  '    nt = nt + stp',
  '    // 这一段刚进曝光窗口，权重就是 1（等权）：亮度只由停留时间决定。',
  '    // 它出窗口时会被下一圈的新采样顶掉（环长正好一帧），所以不需要逐帧改亮度。',
  '    let p = this.particles[pm]',
  '    let p1 = pm + 1',
  '    if (p1 >= segs) { p1 = 0 }',
  '    let len = lk[pm]',
  '    if (len < lineW / gain) { len = lineW / gain }',
  '    p.position = vec3(mx[pm], my[pm], 0)',
  '    p.rotation = vec3(0, 0, atan2(ry[p1] - ry[pm], rx[p1] - rx[pm]) * RAD2DEG)',
  '    p.scale = vec2(len * overlap / 0.2, lineW / gain / 0.2)',
  '    p.color = color(1.0, 0.62, 0.15, bright * dwell)',
  '  }',
  '  if (nNew > 0) {',
  '    let seam = wn - 1',
  '    if (seam < 0) { seam = segs - 1 }',
  '    this.particles[seam].scale = 0',
  '  }',
  '}',
];

export const FX = [
  {
    id: 'fx0', name: '示波器栅格（绿）', center: [0, 0, 0], seed: 0,
    vars: {
      halfW: 3.3, halfH: 2.45, divsX: 10, divsY: 8,
      gridStep: 0.11, axisStep: 0.03,
      dotGrid: 0.05, dotAxis: 0.06,
      dimGrid: 0.10, dimFrame: 0.14, dimAxis: 0.18,
    },
    source: GRID.join('\n'),
  },
  {
    id: 'fx1', name: '主光束（AU 莉萨如 / 真机余辉）', center: [0, 0, 0], seed: 1,
    vars: {
      // —— AU 莉萨如（X/Y）面板上那几项，变量名与注释一一对上，方便拿 AU 当参照手动对齐 ——
      // samples：AU 的「样本」下拉（4096 / 8192 / 16384 / 32768）。
      //   窗口长度 = samples ÷ 采样率（本工程 192kHz：16384 → 85.3ms），一段连一个采样。
      //   0 = 不用 AU 模式（工程默认就是 0，走原视频/真机那条路）。
      samples: 0,
      // normalize：AU 的「标准化」复选框。1 = 自动撑满（按窗口峰值定增益，≈ 成品工程的 autoGain）；
      //   0 = 固定量程，用下面的 gain。
      normalize: 0,
      // chX / chY：AU 的「声道 / 比较」两项 —— 横轴、纵轴各读哪个声道（0 = 左、1 = 右）。
      //   真机常规接法是 X=左、Y=右；要是 AU 那张图看着轴反了，把这两个值对调即可。
      chX: 0,
      chY: 1,
      // —— 原视频 / 真机风格（工程默认档）——
      // velPow：停留时间压暗强度。1 = 按停留时间给亮度（真机、也是原片的样子：笔慢则亮、笔快则暗，
      //   所以亮部会随笔尖走到哪儿就在帧间轮换）；0 = 所有段同亮 —— 那是 AU 诊断视图的画法。
      velPow: 1,
      // ageMix：年龄权重。1 = 纯 exp(-年龄/τ)（真机荧光粉余辉，越老越暗）；0 = 窗口内等权（AU / 固定曝光）。
      ageMix: 1,
      // tauMs：余辉时间常数（ms）。既决定亮度怎么随年龄衰减，也决定窗口（cutExp×τ）。
      //   默认 6ms（窗口 12ms）：与成品工程对齐到**同一条有效余辉**。成品是等权固定窗 12ms，
      //   它的平均年龄 = 窗长/2 = 6ms；指数余辉的平均年龄就是 τ 本身，所以 τ 取 6ms。
      //   窗口再配 cutExp=2 让它也是 12ms，两边的可见范围与平均年龄就都对齐了。
      //   建议档位（手滑）：5 / 10 / 15 / 25 / 43 ms（窗口 = 2τ，跟着一起变）；
      //   τ≈150ms 是"叠很多遍发糊"的长余辉对照档。
      tauMs: 6,
      // winMs：窗口长度（ms）的覆盖值。>0 时窗口取它（与 τ 无关）；0 = 用 cutExp×τ。
      winMs: 0,
      // segMs：真机模式下「一段代表多少毫秒」。0.026ms = 192kHz 下 5 个采样（指数余辉要逐帧重写段色，
      //   为塞进预算才放到 5 个采样；成品工程走等权固定窗，段色出生写死，用的是 0.0104166667 = 2 个采样）。
      segMs: 0.026,
      // segsMax：真机模式的段数上限（成本闸门）。192kHz 下 16384 采样 ≈ 85ms。
      //   指数余辉要每帧把每一段的亮度重写一遍，实测每段约 0.44µs，再加环形增量约 1.1ms 的固定开销：
      //   4000 段 ≈ 3.0ms，正好是 160fps 的预算。顶到上限时窗口不变、时间步被放大（折线变粗）。
      //   AU 模式（ageMix=0）没有逐帧重写，不受这个闸门限制（另有一个 40000 段的兜底）。
      segsMax: 4000,
      // sampPerSeg：AU 模式下一颗粒子连几个采样（**AU 面板上没有这一项**，AU 诊断视图是 1）。
      //   1 = 原样：192kHz 下每帧要连 1200 段，实测 5.7ms（超 160fps 的 3ms 预算）；
      //   2 = 每 2 个采样连一段（折线变粗一点），每帧 600 段，实测 ~3.0ms，回到预算边内。
      sampPerSeg: 1,
      // cutExp：真机模式窗口取几个 τ。2 → 窗口 12ms（= 成品工程那个等权窗的长度），最老的段
      //   还剩 exp(-2)=13.5% 的亮度；硬切的边比 cutExp=4（1.8%）略明显一点，换来的窗口长度与
      //   成品一致。想要更软的长尾就当长余辉对照档用（τ 调大，窗口 = 2τ 跟着变长）。
      cutExp: 2,
      // fill：normalize=1 时图形撑到多大（世界单位的半径）。
      fill: 1.85,
      // gain：不勾标准化时的固定偏转因数（量程）。8.0 的标定依据见本工程文档：
      // 20s 蝴蝶结峰值 0.1064 × 8 = 0.85 世界单位 = 画幅半宽的 26%，与原片占比相称。
      gain: 8.0,
      // dcBlock：耦合开关。1 = AC（减掉窗口均值，真机的 AC 档）；0 = DC（原样）。
      //   默认 1（原视频/真机档）；AU 诊断视图两轴直连、没有耦合这一环（预设里给 0）。
      dcBlock: 1,
      lineW: 0.012, overlap: 1.15,
      // bright：最亮处的 alpha（停留亮度与年龄权重都为 1 时）。
      bright: 0.35,
      // slopeRef：参考笔速（归一化单位/ms）。笔以这个速度走时亮度打满，更快就按 velPow 压暗。
      // 0.74 与成品工程同值：20s 蝴蝶结处的中位笔速正好在这一档。
      slopeRef: 0.74,
      fillFrames: 64,
    },
    source: BEAM.join('\n'),
  },
  {
    id: 'fx2', name: '对照束（视频帧积分·等权）', center: [0, 0, 0], seed: 2,
    vars: {
      on: 0,           // 开关：默认关（0）。开了才会读音频、写粒子。
      frameMs: 16.7,   // 一帧曝光多长时间（ms）：真机录像就是这一档把迹线连起来的。
      velPow: 1,       // 停留时间压暗强度：0 = 同亮、1 = 真机（和主光束同一个含义）
      segMs: 0.026,
      gain: 8.0,
      dcBlock: 1,
      lineW: 0.012, overlap: 1.15,
      bright: 0.35,
      slopeRef: 0.74,
      fillFrames: 64,
    },
    source: FRAME_BEAM.join('\n'),
  },
];
