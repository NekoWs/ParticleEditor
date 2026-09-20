// 示波器工程（绿色）的函数对象：栅格 + X-Y 光束。整曲一个音频对象，不切段。
// 素材是示波器音乐（X=左声道、Y=右声道），画出来的图形就是音频本身。
//
// 目标是「和示波器录像一样干净」：一条等宽细实线、一个完整图形、不抖、不重影。要点：
//
// 1) **定向线段**：每相邻两个采样之间的一段由一颗粒子画 —— 位置取中点、rotation 取 atan2 角度、
//    scale 按轴给（[段长 / 0.2, 线宽 / 0.2]）。`billboard = false` 时四边形按 rotation 摆在 XY 平面里，
//    画出来就是恒定线宽的细实线。原先「点径跟着点距放大」那套补缝补偿不再需要。
// 2) **脚本算归一化几何**：迹线按采样自身的尺度写（不做增益/偏移），显示增益与直流偏移交给
//    函数对象级视图变换 `this.viewScale / this.viewOffset` —— 位置 = 采样 × viewScale + viewOffset、
//    尺寸也 × viewScale（均匀）。它们是 per-object uniform，怎么变都不用逐段重写。
// 3) **线宽必须是常量**：渲染端尺寸会跟着 viewScale 放大，所以脚本写宽度时要除以它
//    （宽度因子 = lineW / viewScale / 0.2），屏上线宽才是 lineW。改 viewScale 前务必记住这条。
//    实测核对（.case-tmp/scope/linew2.mjs）：viewScale 取 2.61 / 4 / 8.5 / 16 / 32，
//    屏上段宽恒为 lineW × 133px = 1.596px，补偿确实生效。
// 4) **环形缓冲**：窗口每帧只向前滑一点（160fps 下约 6ms），只有几百个新采样进入窗口，只需把这几个
//    读进来、写那几段；旧段的采样没变、位置也不该变，永远不需要整环重算。
// 5) **触发对齐**：找图形的重复周期 P（粗扫 1ms + 最佳处细扫 0.05ms），窗口取 P 的**整数倍**（≤ winMax）。
//    在环上这等于「相邻采样的间隔 = 整数个周期 / 段数」：每追加一个采样，环里的相位集合不变，
//    图形稳定、不重影。间隔变了不重排，旧采样的时间格略疏略密，环转一圈（约 0.1s）自己换齐。
// 6) **画不出周期时**（片尾署名那种一笔一笔写出来的）用固定短窗 winFallback：署名的笔画在 ~80ms 内
//    陆续扫完，给到 110ms 才够一句完整的话；再长就是同一句叠很多遍 → 发虚。实测 282s 处
//    「Released at Revision 2025」在 110ms 下清楚可读。
// 7) **停留时间决定亮度**：笔尖走得慢 = 亮，笔画之间的高速跳跃压暗（真示波器靠停留时间成像）。
// 8) **AC 耦合**：每帧减去环内采样均值（直流偏移），走 viewOffset，图形才居中。
// 9) **量程固定、不自动**：真示波器是艺术家按格标定死的，图形尺寸稳定。原先的自动量程
//    （每 8 帧按环内平均幅度重算增益，夹在 gainMin~gainMax）几乎整曲顶在 gainMax=16 上，
//    图形被撑到画幅 50~85%，而且从静音段到响段反复换挡 —— 观感就是「一大团、还会变形」。
//    现在改成固定 gain（见 vars.gain），图形占画幅的比例由 gain 唯一决定：
//    屏半宽 3.3、半高 2.45（世界单位），一个振幅 A 的采样上屏半径就是 A × gain。
//    取值依据见 vars.gain 的注释。
//
// 量纲：粒子位置与段长都是「采样单位」，上屏时乘视图变换。scale 是「四边形世界尺寸因子」，
// 世界尺寸 = scale × 0.2；屏面半宽 3.3 / 半高 2.45。

/** 音频对象名（.pdraw 里 audio 的 name，this.get 的查找键） */
export const AUDIO_NAME = 'Primer';
export const SECTIONS = [AUDIO_NAME];

// 挑资产 + 触发 + 量程（脚本之间不能共享代码，这段拼进 process 开头）
const PICK = [
  '  let a = this.get("Primer")',
  '  let chR = 0',
  '  if (a.channels > 1) { chR = 1 }',
  '  let prog = a.progress',
  '  frame = frame + 1',
  '',
  '  // 触发搜索（几百次 sampleAt）每 trigSearchEvery 帧跑一次。量程是固定的，不在这里更新。',
  '  if (frame >= nextSearch) {',
  '    nextSearch = frame + trigSearchEvery',
  '    // ① 粗扫周期：lagMin..lagMax 每 lagStep 一档，对位距离 = 当前位置与 lag 前位置的 RMS 差',
  '    let bestP = 0',
  '    let bestD = 99',
  '    let lag = lagMin',
  '    while (lag <= lagMax) {',
  '      let acc = 0',
  '      let j1 = 0',
  '      while (j1 < 4) {',
  '        let off = lag * j1 / 4',
  '        let d1x = a.sampleAt(prog - off, 0) - a.sampleAt(prog - lag - off, 0)',
  '        let d1y = a.sampleAt(prog - off, chR) - a.sampleAt(prog - lag - off, chR)',
  '        acc = acc + d1x * d1x + d1y * d1y',
  '        j1 = j1 + 1',
  '      }',
  '      let d1 = sqrt(acc / 4)',
  '      if (d1 < bestD) { bestD = d1; bestP = lag }',
  '      lag = lag + lagStep',
  '    }',
  '    // ①b 细扫：周期准了，整数倍窗口才不会与上一张图错开（错开就是重影）',
  '    let fineD = bestD',
  '    let fineP = bestP',
  '    let fl = max(lagMin, bestP - lagStep)',
  '    while (fl <= bestP + lagStep) {',
  '      let acc2 = 0',
  '      let j2 = 0',
  '      while (j2 < 4) {',
  '        let off2 = fl * j2 / 4',
  '        let d2x = a.sampleAt(prog - off2, 0) - a.sampleAt(prog - fl - off2, 0)',
  '        let d2y = a.sampleAt(prog - off2, chR) - a.sampleAt(prog - fl - off2, chR)',
  '        acc2 = acc2 + d2x * d2x + d2y * d2y',
  '        j2 = j2 + 1',
  '      }',
  '      let d2 = sqrt(acc2 / 4)',
  '      if (d2 < fineD) { fineD = d2; fineP = fl }',
  '      fl = fl + refineStep',
  '    }',
  '    // ② 窗口：有周期取整数倍（同一张图完全重合），没有就用固定短窗（一笔画出来的内容）',
  '    let win = winFallback',
  '    reps = 1',
  '    if (fineD < tol) {',
  '      reps = int(winMax / fineP)',
  '      if (reps < 1) { reps = 1 }',
  '      win = fineP * reps',
  '    }',
  '    dim = 1.0',
  '    if (dimReps > 0.5) { dim = 1 / sqrt(reps) }',
  '    // ⑤ 环的采样间隔：整数个周期摊到 segs 段上',
  '    stp = win / segs',
  '    if (nt < 0) {',
  '      // 首帧（或倒退重建后）：环从窗口最老的一端开始补，分几帧补满（见下面的 maxApp）',
  '      nt = prog - (segs - 1) * stp',
  '      wn = 0',
  '      filled = 0',
  '      sumX = 0',
  '      sumY = 0',
  '      have = 0',
  '    }',
  '  }',
  '  // ③ 直流（AC 耦合）：环内采样均值，跟着环增量维护，不用逐采样扫窗口',
  '  let nf = filled',
  '  if (nf < 1) { nf = 1 }',
  '  let tox = sumX / nf',
  '  let toy = sumY / nf',
  '  if (dcCut < 0.5) { tox = 0 }',
  '  if (dcCut < 0.5) { toy = 0 }',
  '  // ④ 量程固定：tg 只跟 vars.gain 有关（真示波器就是按格标定死的），图形尺寸不随时间变，',
  '  // 也就没有「同一张图被不同缩放叠成一条粗带」这回事。',
  '  let tg = gain * size',
  '  // 增益与直流是「整条迹线的一次全局变换」：写成视图变换按对象套，逐段不用重写。',
  '  this.viewScale = tg',
  '  this.viewOffset = vec2(0 - tox * tg, 0 - toy * tg)',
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
    source: [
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
    ].join('\n'),
  },
  {
    id: 'fx1', name: 'X-Y 光束（主迹线）', center: [0, 0, 0], seed: 1,
    vars: {
      segs: 5000, size: 1.0,
      halfW: 3.3, halfH: 2.45, fill: 1.85,
      lagMin: 6, lagMax: 140, lagStep: 1, refineStep: 0.05, tol: 0.05,
      // winMax：有周期时窗口取周期的整数倍，上限就是它。**不要为了「更干净」把它压小**：实测
      // （.case-tmp/scope/ab-win.mjs、hunt.mjs）同一时刻 12 / 20 / 40 / 109ms 窗口画出来的图
      // 完全一样（hitPerLit 1.33~1.48、包围盒不变），因为图形在一个周期内就闭合了；
      // 而压小窗口会让环上采样间隔 stp 变细、每帧要追加的段数成倍上涨 —— 实测 winMax 40 时
      // t=20s 每帧追加 916 段、稳态中位 2.57ms（基线 262 段 / 1.43ms）。所以保留 130。
      winMax: 130, winFallback: 110,
      // gain：固定量程（取代原来的 autoGain）。取值 8.0 的依据：
      //   · 蝴蝶结时刻（20s，X≙1172Hz / Y≙586Hz 的 2:1 李萨如图）采样峰值 0.1064，
      //     上屏半径 = 0.1064 × 8 = 0.85 世界单位，占画幅宽 2×0.85/6.6 ≈ 26%；
      //     原片那个蝴蝶结约占画幅两成，同一量级（原来自动量程顶在 gainMax=16 上，是 52%，撑满屏）。
      //   · 前几秒那条竖线（只有 Y 有信号，峰值 0.1558）高 2×0.1558×8/4.9 ≈ 51% 画幅 ——
      //     既明显又不撑满，和原片「一条竖线在屏上扫」的观感一致。
      //   · 片尾署名（276s，笔画峰值 ~0.33）宽 2×0.33×8/6.6 ≈ 80% 画幅，仍在画内、字迹可读。
      gain: 8.0, dcCut: 1,
      lineW: 0.012, overlap: 1.15,
      bright: 0.30, dimReps: 1,
      slopeRef: 0.74, velPow: 1.5, velMin: 0.05,
      // trigEvery：触发结果（周期/窗口/亮度补偿）的生效节流。cost.mjs 等工具按这个变量名找重扫帧，
      // 所以名字保留不变；量程已经不再跟着它更新了。
      trigEvery: 8, trigSearchEvery: 32, fillFrames: 64,
    },
    source: [
      '// 主迹线：环形缓冲 + 定向线段（画法与量纲见 fx.mjs 顶部说明）。',
      '// 位置写「采样单位」的归一化几何，增益/直流走 this.viewScale/this.viewOffset。',
      '',
      'let rx = []',           // 环上的原始采样 X（音频单位）
      'let ry = []',           // 环上的原始采样 Y
      'let mx = []',           // 每段的中点 X（音频单位）
      'let my = []',           // 每段的中点 Y
      'let lk = []',           // 每段的长度（音频单位；上屏由视图变换放大）
      'let rb = []',           // 每个采样的亮度（按写入时与上一个采样的距离算；段亮度用它自己的长度）
      'let wn = 0',            // 下一个写入槽
      'let nt = -1',           // 下一个要读的采样时刻（ms）；<0 表示环还没建起来
      'let stp = 0.03',        // 环上相邻采样的间隔（ms）
      'let lx = 0',            // 上一个读到的采样（算笔尖速度用）
      'let ly = 0',
      'let have = 0',          // lx/ly 是否有效
      'let filled = 0',        // 环里已填的槽数（起步阶段分帧补，直流均值按它归一化）
      'let sumX = 0',          // 环内采样和（增量维护，用来算直流偏移）
      'let sumY = 0',
      'let frame = 0',
      'let nextSearch = 1',    // 下一次跑触发搜索的帧号
      'let reps = 1',          // 窗口里能放下几个周期（触发搜索给出，用来做亮度补偿）
      'let dim = 1',           // 多条重叠加权（窗口含 reps 个周期时图形被叠 reps 遍）
      '',
      'func setup() {',
      '  let i = 0',
      '  while (i < segs) {',
      '    rx.push(0)',
      '    ry.push(0)',
      '    mx.push(0)',
      '    my.push(0)',
      '    lk.push(0)',
      '    rb.push(0)',
      '    let p = this.spawn({ glow: true })',
      '    p.billboard = false',   // 关掉广告牌，rotation 才是「在 XY 平面里转线段」',
      '    p.scale = 0',           // 环没填满前先藏起来',
      '    i = i + 1',
      '  }',
      '}',
      '',
      'func process() {',
      ...PICK,
      '',
      '  // 每帧抄一次视图变换：线宽要除以它才是常量（渲染端尺寸会跟着 viewScale 放大）。',
      '  let vs = this.viewScale',
      '  if (vs < 0.000001) { vs = 0.000001 }',
      '  let lwU = lineW / vs',      // 归一化几何里的线宽（上屏乘回来正好是 lineW）',
      '  // 追帧：把 (nt, prog] 上的采样按 stp 网格读进环。跳帧太大（seek/卡顿）就直接对齐到当前',
      '  // 窗口 —— 环只留最近 segs 个采样，读不到的历史丢了也不影响画面。',
      '  // 每帧最多补这么多：稳态下就是「这一帧该补的 + 一点余量」（永远咬不到），',
      '  // 但首帧补环、卡顿后追帧时把活儿摊到多帧，单帧成本有上限。',
      '  if (nt < prog - segs * stp) { nt = prog - (segs - 1) * stp }',
      '  let maxApp = int(this.delta / stp) + int(segs / fillFrames) + 2',
      '  let firstSeg = 0',
      '  let nNew = 0',
      '  let speedRef = slopeRef * stp',
      '  while (nt <= prog && nNew < maxApp) {',
      '    let x = a.sampleAt(nt, 0)',
      '    let y = a.sampleAt(nt, chR)',
      '    let dx = 0',
      '    let dy = 0',
      '    let v = 0',
      '    let b = 1.0',
      '    if (have > 0) {',
      '      dx = x - lx',
      '      dy = y - ly',
      '      v = sqrt(dx * dx + dy * dy)',
      '      let vv = v',
      '      if (vv < velMin * speedRef) { vv = velMin * speedRef }',
      '      b = bright * pow(speedRef / vv, velPow)',
      '      if (b > 1) { b = 1 }',
      '    }',
      '    have = 1',
      '    // 段的几何在写采样时一次算好存进环（中点/长度），写段时不用再开方',
      '    // 直流和跟着环增量维护：减去被顶掉的那个旧采样就是新窗口的和',
      '    sumX = sumX + x - rx[wn]',
      '    sumY = sumY + y - ry[wn]',
      '    rx[wn] = x',
      '    ry[wn] = y',
      '    mx[wn] = (x + lx) * 0.5',
      '    my[wn] = (y + ly) * 0.5',
      '    lk[wn] = v',
      '    rb[wn] = b',
      '    lx = x',
      '    ly = y',
      '    if (filled < segs) { filled = filled + 1 }',
      '    // 新采样让「它的前一段」变成有效线段（环上「最新 → 最老」那一段不是迹线的一部分）',
      '    if (nNew == 0) {',
      '      firstSeg = wn - 1',
      '      if (firstSeg < 0) { firstSeg = segs - 1 }',
      '    }',
      '    nNew = nNew + 1',
      '    wn = wn + 1',
      '    if (wn >= segs) { wn = 0 }',
      '    nt = nt + stp',
      '  }',
      '',
      '  // 写粒子：一段一颗粒子，只写本帧新追加的那几段（旧段的采样没变、位置也不该变）。',
      '  // 位置是归一化几何、增益与偏移在渲染端按对象套，所以这里永远不需要整环重写。',
      '  // 环上第 k 槽画的是「采样 k → k+1」这一段，它的中点/长度/亮度存在写 k+1 号采样时一起算的',
      '  // 槽里（mi = k+1），所以取几何要往后挪一格：段的亮度用它自己的长度算，跳跃段才会被压暗。',
      '  let ovlL = overlap / 0.2',
      '  let widL = lwU / 0.2',
      '  let dimL = dim',
      '  let seam = wn - 1',
      '  if (seam < 0) { seam = segs - 1 }',
      '  let i = 0',
      '  while (i < nNew) {',
      '    let k = firstSeg + i',
      '    if (k >= segs) { k = k - segs }',
      '    let p = this.particles[k]',
      '    if (k == seam) {',
      '      // 环上「最新 → 最老」那一段不是迹线的一部分（画不出周期时它是一条横穿图形的假线），藏掉',
      '      p.scale = 0',
      '    } else {',
      '      let mi = k + 1',
      '      if (mi >= segs) { mi = 0 }',
      '      let len = lk[mi]',
      '      if (len < lwU) { len = lwU }',   // 采样挤成一点时给最小长度：笔尖停住也留一个方点',
      '      p.position = vec3(mx[mi], my[mi], 0)',
      '      p.rotation = vec3(0, 0, atan2(ry[mi] - ry[k], rx[mi] - rx[k]) * RAD2DEG)',
      '      p.scale = vec2(len * ovlL, widL)',
      '      p.color = color(0.30, 1.0, 0.50, rb[mi] * dimL)',
      '    }',
      '    i = i + 1',
      '  }',
      '}',
    ].join('\n'),
  },
];
