// 示波器工程（绿色）的函数对象：栅格 + X-Y 光束。整曲一个音频对象，不切段。
// 素材是示波器音乐（X=左声道、Y=右声道），画出来的图形就是音频本身。
//
// 目标是「和 Adobe Audition 的相位分析（莉萨如 X/Y）面板一样干净锐利」：等宽细实线、不抽稀、
// 不抖、无刺状杂线。同时原片（真示波器录像）那种「亮部在字上移动」的观感也要保住。
//
// 要点：
//
// 1) **定向线段**：每相邻两个采样之间的一段由一颗粒子画 —— 位置取中点、rotation 取 atan2 角度、
//    scale 按轴给（[段长 / 0.2, 线宽 / 0.2]）。`billboard = false` 时四边形按 rotation 摆在 XY 平面里，
//    画出来就是恒定线宽的细实线。
// 2) **别抽稀**（毛刺的主因就在这里）：片尾署名那种「一笔一笔写出来的字」是靠笔尖在 2~8kHz 上
//    密集来回蹭出来的 —— 笔迹的**净位移只有路径长的 1%**（实测见 jag-structure.mjs）。隔几个采样
//    取一个点，等于把这些来回蹭的笔迹换成一堆横跨字形的长弦，视觉上就是「刺状杂线 / 毛边」。
//    实测（jag-raw.mjs，同一段音频 85ms）：每个采样一段时三行字完整实心；隔 4 个采样取一段，
//    同一段数据立刻碎成一团团带毛刺的斑块。所以 `segMs` 默认取 2 个采样（= 0.0104ms）——
//    在亮像素掩膜上与「每采样一段」完全重合（IoU 100%），再往上（隔 3 / 隔 4）就开始出毛边。
// 3) **窗口 = 固定时长**（`winMs`，默认 12ms）。窗口决定「这一帧看得到多长的一段笔迹」。
//    12ms 是两条独立判据交叉出来的：① 片尾署名的「亮部轮换」只在 10~30ms 窗里成立（上界 30ms，
//    只看"还转不转"，粗界）；② 开头竖线左扫时那根竖条的宽度 = 窗口内的水平漂移量，视频里量到
//    40~60px / 视频区 1280px，我们的漂移率 4.6~4.7 视频px/ms，反推窗口 8.6~13.1ms（下界 8.6ms，
//    定量界）。两条交集 10~13ms，取 12ms —— 与逐帧标定出来的 τ 同量级。
//    实测见 align.mjs（276.320 / 276.370 / 276.410 三帧上逐档对比轮换）与 bars.mjs（8.0s 竖条宽度）。
//    `winMs <= 0` 时改用 `cutExp × tauMs`——那是纯指数余辉档（见 PRESETS.real），代价是贵一倍多。
// 4) **亮度 = 停留时间**（`velPow`）：笔尖走得慢 = 那块亮，飞快掠过的连接线压暗。原片里
//    「亮部会移动」正是笔尖停留位置的体现；`velPow = 0` 是均匀亮度（AU 面板那种诊断视图的画法），
//    只作对照档 —— 它会让跳跃笔画当普通折线均亮显形、整句一直亮着。
// 5) **脚本算归一化几何**：迹线按采样自身的尺度写（不做增益/偏移），显示增益与直流偏移交给
//    函数对象级视图变换 `this.viewScale / this.viewOffset`。
// 6) **线宽必须是常量**：渲染端尺寸会跟着 viewScale 放大，所以脚本写宽度时要除以它
//    （宽度因子 = lineW / viewScale / 0.2），屏上线宽才是 lineW。实测核对见 linew2.mjs。
// 7) **环形缓冲**：窗口每帧只向前滑一点（160fps 下 6.25ms = 1200 个采样），只有这 1200 个新采样
//    要读进来、写那 1200 段；旧段的采样没变、位置也不该变，永远不需要整环重算。每帧成本因此
//    只跟「这一帧进了多少采样」有关，跟窗口长短几乎无关。
// 8) **没有触发、没有周期搜索**：AU 的相位分析也没有。周期性信号本来就画出闭合图形，
//    窗口取几个周期都一样；非周期内容（片尾署名）更没有周期可取。
// 9) **量程固定、不自动**：真示波器是艺术家按格标定死的，图形尺寸稳定。取值依据见 vars.gain。
//
// 量纲：粒子位置与段长都是「采样单位」，上屏时乘视图变换。scale 是「四边形世界尺寸因子」，
// 世界尺寸 = scale × 0.2；屏面半宽 3.3 / 半高 2.45。

/** 音频对象名（.pdraw 里 audio 的 name，this.get 的查找键） */
export const AUDIO_NAME = 'Primer';
export const SECTIONS = [AUDIO_NAME];

/**
 * 三档预设（面板变量照这套数值拖就是对应风格；工具脚本也用这份清单出对照图）。
 * 变量名与口径跟演示工程 `cases/示波器原理演示（节选55s）.pdraw` 的 fx-demo.mjs 对齐
 * （velPow / ageMix / tauMs / cutExp / segMs / lineW / bright / slopeRef 同名同义）。
 *   film 原片风格（**默认这一档**）—— 速度压暗（velPow=1）+ 固定曝光窗口 12ms（ageMix=0）：
 *        窗口内等权，一笔一笔扫过去，亮的是笔尖刚停留过的地方，所以「亮部会移动」。
 *        等权时亮度在段出生时写死，逐帧不用重算颜色，所以一段可以只占 2 个采样 —— 几何不打折。
 *   au   AU 风格 —— 均匀亮度（velPow=0）+ 窗口内等权（ageMix=0）+ 同样的固定时长窗口：
 *        整窗一样亮，跳跃笔画会当普通折线均亮显形，跟 AU 相位分析面板的观感一致。对照档。
 *   real 真机风格 —— 停留时间压暗（velPow=1）+ 纯指数余辉（ageMix=1，τ=6ms）+ 窗口 cutExp×τ = 12ms：
 *        指数余辉要每帧把看得见的段重写一遍颜色，代价 ≈ 0.35µs × 窗口段数；为了塞进预算，
 *        一段只代表 3 个采样（segMs=0.015625）。τ=6ms / 窗口 12ms 与默认档平均年龄（6ms）、
 *        窗口长度（12ms）都对齐，是"同一条有效余辉"的另一种写法，只是尾部形状不同（渐隐 vs 硬切）。
 */
export const PRESETS = {
  film: { velPow: 1, ageMix: 0, winMs: 12, segMs: 0.0104166667 },
  au: { velPow: 0, ageMix: 0, winMs: 12, segMs: 0.0104166667 },
  real: { velPow: 1, ageMix: 1, winMs: 0, tauMs: 6, cutExp: 2, segMs: 0.015625 },
};

// 挑资产（脚本之间不能共享代码，这段拼进 process 开头）
const PICK = [
  '  let a = this.get("Primer")',
  '  let chR = 0',
  '  if (a.channels > 1) { chR = 1 }',
  '  let prog = a.progress',
];

export const FX = [
  {
    id: 'fx0', name: '示波器栅格（绿）', center: [0, 0, 0], seed: 0,
    vars: {
      halfW: 3.3, halfH: 2.45, divsX: 10, divsY: 8,
      gridStep: 0.11, axisStep: 0.03,
      dotGrid: 0.05, dotAxis: 0.06,
      dimGrid: 0.10, dimFrame: 0.14, dimAxis: 0.18,
      // ±45° 对角线（矢示波器的「同相 / 反相」标记）：+45° = 左右声道同相（L = R），
      // −45° = 反相（L = −R）。AU 的相位分析面板里就是这两条对角线。
      // 亮度比中轴再暗一档：它是「刻度」不是「内容」，不能抢主迹线。
      diagStep: 0.06, dimDiagSame: 0.28, dimDiagOpp: 0.28,
    },
    source: [
      '// CRT 刻蚀栅格：暗绿点阵 + 中轴亮线 + 外框 + 两条 ±45° 相位对角线。静态图形，位置在 setup 里算好。',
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
      '  // 两条对角线：栅格左下到右上（+45°，同相）、左上到右下（−45°，反相）。',
      '  // 按「每 diagStep 一个点」铺，点数跟着网格尺寸走，换 halfW/halfH 不用改这里。',
      '  let nUp = int(sqrt(4 * halfW * halfW + 4 * halfH * halfH) / diagStep)',
      '  let k = 0',
      '  while (k <= nUp) {',
      '    let f = k / nUp',
      '    let pd = this.spawn()',
      '    pd.role = 3',
      '    pd.px = -halfW + 2 * halfW * f',
      '    pd.py = -halfH + 2 * halfH * f',
      '    pd.scale = dotAxis',
      '    let pe = this.spawn()',
      '    pe.role = 4',
      '    pe.px = -halfW + 2 * halfW * f',
      '    pe.py = halfH - 2 * halfH * f',
      '    pe.scale = dotAxis',
      '    k = k + 1',
      '  }',
      '}',
      '',
      'func process() {',
      '  for (const p of this.particles) {',
      '    p.position = [p.px, p.py, 0]',
      '    p.color = color(0.06, 0.62, 0.24, dimGrid)',
      '    if (p.role == 1) { p.color = color(0.10, 0.95, 0.38, dimAxis) }',
      '    if (p.role == 2) { p.color = color(0.08, 0.80, 0.30, dimFrame) }',
      '    if (p.role == 3) { p.color = color(0.10, 0.55, 0.24, dimDiagSame) }',
      '    if (p.role == 4) { p.color = color(0.62, 0.16, 0.16, dimDiagOpp) }',
      '  }',
      '}',
    ].join('\n'),
  },
  {
    id: 'fx1', name: 'X-Y 光束（主迹线）', center: [0, 0, 0], seed: 1,
    vars: {
      // —— 窗口：一段一个采样，窗口 = winMs 毫秒（= winMs/segMs 个采样）——
      // winMs：窗口长度（ms）。默认 12 —— 两条独立判据交叉出来的（实测见 bars.mjs 与 align.mjs）：
      //   ① 片尾署名的「亮部轮换」只在 10~30ms 窗里成立（上界 30ms；只看"还转不转"，是粗界）；
      //   ② 开头竖线左扫那根竖条的宽度 = 窗口内的水平漂移量：视频里量到 40~60px/视频区 1280px，
      //      我们的漂移率 4.6~4.7 视频px/ms，反推窗口 8.6~13.1ms（下界 8.6ms，是定量界）。
      //   两条的交集 = 10~13ms，取 12ms（≈ 逐帧标定出来的 τ）。
      //   <=0 时窗口改取 cutExp×tauMs（纯指数余辉档，见 PRESETS.real）。
      winMs: 12,
      // segMs：一段代表多少毫秒。默认 0.0104166667 = 192kHz 素材下 2 个采样 —— 实测这一步
      //   的亮像素掩膜与「每采样一段」完全重合（IoU 100%），成本却减半；再粗（隔 3、隔 4）
      //   就开始出刺状毛边。
      segMs: 0.0104166667,
      // segsMax：段数上限（成本闸门）。只有 ageMix>0.5（指数余辉要逐帧重写每段颜色）时才生效：
      //   顶到上限时窗口不变、时间步被放大（几何精度换余辉长度），与演示工程同一个约定。
      segsMax: 4000,
      size: 1.0,
      halfW: 3.3, halfH: 2.45, fill: 1.85,
      // gain：固定量程（偏转因数）。取值 8.0 的依据：
      //   · 20s 那一帧（实测 X≈2350Hz / Y≈585Hz ≈ 4:1 李萨如图，画出来是「三段横线 + 斜扫」）
      //     采样峰值 0.1064，
      //     上屏半径 = 0.1064 × 8 = 0.85 世界单位，占画幅宽 2×0.85/6.6 ≈ 26%；
      //   · 前几秒那条竖线（只有 Y 有信号，峰值 0.1558）高 2×0.1558×8/4.9 ≈ 51% 画幅；
      //   · 片尾署名（276s，笔画峰值 ~0.33）宽 2×0.33×8/6.6 ≈ 80% 画幅，仍在画内、字迹可读。
      gain: 8.0, dcCut: 1,
      // dcTauMs：AC 耦合的时间常数（ms）。真机 AC 耦合是 ~10Hz 的高通（τ≈16ms），但拿「环内均值」
      //   当直流时，笔尖在三行字之间来回跳会让窗口均值几毫秒一变 —— 画面上整幅字跟着上下抖
      //   ±150px（实测：窗口 10ms 时偏移在 ±1.1 世界单位之间摆，见 align.mjs 的 AC 偏移列）。
      //   改成 200ms 的指数平均（等效高通 0.8Hz）：只去掉真正的直流，画面不再抖。
      dcTauMs: 200,
      // lineW：屏上线宽（世界单位）。0.008 × 133px/单位 ≈ 1.1px —— AU 那种细折线。
      lineW: 0.008, overlap: 1.15,
      bright: 0.30,
      // —— 亮度三件套 ——
      velPow: 1,            // 停留时间压暗强度：1 = 真机/原片（笔慢则亮）；0 = 均匀（AU 对照档）
      ageMix: 0,            // 按龄权重：0 = 窗口内等权（固定曝光）；1 = 纯指数余辉 exp(-年龄/τ)
      tauMs: 6,             // 余辉时间常数（ms），只有 ageMix>0 时起作用。6ms = 默认档 12ms 等权窗的
                            // 平均年龄（窗长/2），即"同一条有效余辉"的指数写法（见 PRESETS.real）
      cutExp: 2,            // 比 cutExp×τ 更老的段已经暗到看不见，逐帧不必再重写它们的颜色
                            // （2×6ms = 12ms 窗口，与默认档的窗口长度一致）
      // slopeRef：参考笔速（归一化单位/ms）—— 笔正好以这个速度走时亮度打满。取值 2.4 的依据：
      //   192kHz 逐采样下，片尾署名笔画的中位笔速实测 2.4 单位/ms（见 jag-structure.mjs），
      //   即「正常写字的笔画」刚好满亮，跳跃段（十几倍速）被压到几乎看不见。
      slopeRef: 2.4, velMin: 0.05,
      glowOn: 1,            // 迹线粒子是否发光（栅格不发光，见 fx0）
      fillFrames: 64,       // 首帧/倒退后分几帧把环补满（性能措施，不是物理量）
    },
    source: [
      '// 主迹线：固定时长窗口 + 环形缓冲 + 定向线段（画法与量纲见 fx.mjs 顶部说明）。',
      '// 窗口里每个采样都画：一段一颗粒子，不抽稀。',
      '',
      'let rdx = []',          // 每段的方向向量 X（= 后一个采样 − 前一个）
      'let rdy = []',          // 每段的方向向量 Y
      'let mx = []',           // 每段的中点 X（音频单位）
      'let my = []',           // 每段的中点 Y
      'let lk = []',           // 每段的长度（音频单位；上屏由视图变换放大）
      'let rb = []',           // 每段出生时的亮度（停留时间压暗之后）
      'let rw = []',           // 每段当前的年龄权重（ageMix>0 时逐帧乘衰减）
      'let segs = 0',          // 环的槽数（= 段数），setup 里按窗口算出来
      'let stp = 0.0052083333', // 一段代表多少毫秒（真机风格顶到 segsMax 时会被放大）
      'let wn = 0',            // 下一个写入槽
      'let nt = -1',           // 下一个要读的采样时刻（ms）；<0 表示环还没建起来
      'let lx = 0',            // 上一个读到的采样（算笔尖速度用）
      'let ly = 0',
      'let have = 0',          // lx/ly 是否有效
      'let filled = 0',        // 环里已填的槽数（起步阶段分帧补）
      'let dcX = 0',           // AC 耦合的直流估计（200ms 指数平均，见 vars.dcTauMs）
      'let dcY = 0',
      'let dcInit = 0',        // 直流估计是否已经初始化
      'let dsumX = 0',         // 这一帧进来的采样和（循环结束后一次性混进 dcX/dcY）
      'let dsumY = 0',
      'let frame = 0',
      '',
      'func setup() {',
      '  // 窗口时长：winMs 给了就用它，否则用 cutExp×τ（纯指数余辉那一档）。',
      '  let w = winMs',
      '  if (w <= 0) { w = cutExp * tauMs }',
      '  // 时间步：默认一个采样。只有指数余辉（要逐帧重写每段颜色）才需要按 segsMax 放粗时间步。',
      '  stp = segMs',
      '  if (ageMix > 0.5) {',
      '    let cap = w / segsMax',
      '    if (stp < cap) { stp = cap }',
      '  }',
      '  segs = int(w / stp)',
      '  if (segs < 64) { segs = 64 }',
      '  let i = 0',
      '  while (i < segs) {',
      '    rdx.push(0)',
      '    rdy.push(0)',
      '    mx.push(0)',
      '    my.push(0)',
      '    lk.push(0)',
      '    rb.push(0)',
      '    rw.push(0)',
      '    let p = this.spawn({ glow: glowOn })',
      '    p.billboard = false',   // 关掉广告牌，rotation 才是「在 XY 平面里转线段」',
      '    p.scale = 0',           // 环没填满前先藏起来',
      '    i = i + 1',
      '  }',
      '}',
      '',
      'func process() {',
      ...PICK,
      '  frame = frame + 1',
      '',
      '  // 每帧抄一次视图变换：线宽要除以它才是常量（渲染端尺寸会跟着 viewScale 放大）。',
      '  let vs = this.viewScale',
      '  if (vs < 0.000001) { vs = 0.000001 }',
      '  let lwU = lineW / vs',      // 归一化几何里的线宽（上屏乘回来正好是 lineW）',
      '  // 环还没建起来（首帧 / 倒退重建）：从窗口最老的一端开始补。',
      '  if (nt < 0) {',
      '    nt = prog - (segs - 1) * stp',
      '    wn = 0',
      '    filled = 0',
      '    have = 0',
      '    dcInit = 0',
      '  }',
      '  // 跳帧太大（seek/卡顿）就直接对齐到当前窗口 —— 环只留最近 segs 个采样。',
      '  if (nt < prog - segs * stp) { nt = prog - (segs - 1) * stp }',
      '',
      '  // ① 指数余辉（ageMix=1，真机）：把还看得见的段按 exp(-Δ/τ) 衰减一次，重写它们的 alpha。',
      '  // ① 指数余辉（ageMix=1，真机）：把还看得见的段按 exp(-Δ/τ) 衰减一次，重写它们的 alpha。',
      '  //    等权（ageMix=0，AU 对照档）时亮度出生就写死，这一步整块跳过 —— 逐帧重写颜色是',
      '  //    指数余辉主要的开销（实测每段约 0.6µs），所以循环里只留最少的话：顺着环走一遍、',
      '  //    一次乘法、一次数组写、一次颜色写（面板变量抄进局部，循环里不读全局）。',
      '  if (ageMix > 0.001) {',
      '    let decay = exp(0 - this.delta / tauMs)',
      '    let am = ageMix',
      '    let eq = 1 - am',
      '    if (am > 0.999) { eq = 0 }',
      '    let k = 0',
      '    while (k < filled) {',
      '      let w = rw[k] * decay',
      '      rw[k] = w',
      '      this.particles[k].color = color(0.30, 1.0, 0.50, rb[k] * (eq + am * w))',
      '      k = k + 1',
      '    }',
      '  }',
      '',
      '  // ② 追帧：把 (nt, prog] 上的采样按 stp 网格读进环。每帧最多补这么多：',
      '  //    稳态下就是「这一帧该补的 + 一点余量」（永远咬不到），首帧补环、卡顿后追帧时摊到多帧。',
      '  let maxApp = int(this.delta / stp) + int(segs / fillFrames) + 2',
      '  let firstSeg = 0',
      '  let nNew = 0',
      '  dsumX = 0',
      '  dsumY = 0',
      '  let speedRef = slopeRef * stp',
      '  // 面板变量与脚本全局先抄进局部：循环里每次读全局都比读局部贵，这段每帧要跑六百次。',
      '  let vp = velPow',
      '  let vmin = velMin',
      '  let br = bright',
      '  let nS = segs',
      '  let sT = stp',
      '  let vIs1 = vp > 0.999 && vp < 1.001',
      '  let vOn = vp > 0.001',
      '  while (nt <= prog && nNew < maxApp) {',
      '    let x = a.sampleAt(nt, 0)',
      '    let y = a.sampleAt(nt, chR)',
      '    let dx = 0',
      '    let dy = 0',
      '    let v = 0',
      '    let b = br',
      '    if (have > 0) {',
      '      dx = x - lx',
      '      dy = y - ly',
      '      v = sqrt(dx * dx + dy * dy)',
      '      // 停留时间定律：同样的时间摊在更短的一段上就更亮。velPow=0（AU 对照档）时这条不生效。',
      '      // velPow=1（最常拖到的那一档）直接用除法：pow() 逐段调用很贵，实测能省三成追加开销。',
      '      if (vIs1) {',
      '        let vv1 = v',
      '        if (vv1 < vmin * speedRef) { vv1 = vmin * speedRef }',
      '        b = br * speedRef / vv1',
      '      } else if (vOn) {',
      '        let vv = v',
      '        if (vv < vmin * speedRef) { vv = vmin * speedRef }',
      '        b = br * pow(speedRef / vv, vp)',
      '      }',
      '      if (b > 1) { b = 1 }',
      '    }',
      '    have = 1',
      '    // 段的几何在写采样时一次算好存进环（中点/长度/方向），写段时不用再开方。',
      '    // 直流估计：把这一帧的采样和攒起来，循环结束后一次性往指数平均里混（见 vars.dcTauMs）——',
      '    // 比逐采样做两次乘加便宜（连分支都省了），一帧的均值本来就把笔尖的高频抖动平掉了。',
      '    dsumX = dsumX + x',
      '    dsumY = dsumY + y',
      '    rdx[wn] = dx',
      '    rdy[wn] = dy',
      '    mx[wn] = (x + lx) * 0.5',
      '    my[wn] = (y + ly) * 0.5',
      '    lk[wn] = v',
      '    rb[wn] = b',
      '    rw[wn] = 1',
      '    lx = x',
      '    ly = y',
      '    if (filled < nS) { filled = filled + 1 }',
      '    // 新采样让「它的前一段」变成有效线段（环上「最新 → 最老」那一段不是迹线的一部分）',
      '    if (nNew == 0) {',
      '      firstSeg = wn - 1',
      '      if (firstSeg < 0) { firstSeg = nS - 1 }',
      '    }',
      '    nNew = nNew + 1',
      '    wn = wn + 1',
      '    if (wn >= nS) { wn = 0 }',
      '    nt = nt + sT',
      '  }',
      '',
      '  // ③ 直流（AC 耦合）：把这一帧的采样均值按 200ms 指数平均混进去（不跟着笔尖跑）。',
      '  //    首帧没有历史，直接拿这一帧的均值当起点。',
      '  if (nNew > 0) {',
      '    let fmX = dsumX / nNew',
      '    let fmY = dsumY / nNew',
      '    if (dcInit < 0.5) {',
      '      dcX = fmX',
      '      dcY = fmY',
      '      dcInit = 1',
      '    } else {',
      '      let ka = this.delta / dcTauMs',
      '      if (ka > 1) { ka = 1 }',
      '      dcX = dcX + (fmX - dcX) * ka',
      '      dcY = dcY + (fmY - dcY) * ka',
      '    }',
      '  }',
      '  let tox = dcX',
      '  let toy = dcY',
      '  if (dcCut < 0.5) { tox = 0 }',
      '  if (dcCut < 0.5) { toy = 0 }',
      '  // ④ 量程固定：tg 只跟 vars.gain 有关（真示波器就是按格标定死的），图形尺寸不随时间变。',
      '  let tg = gain * size',
      '  this.viewScale = tg',
      '  this.viewOffset = vec2(0 - tox * tg, 0 - toy * tg)',
      '',
      '  // ⑤ 写粒子：一段一颗粒子，只写本帧新追加的那几段（旧段的采样没变、位置也不该变）。',
      '  //    位置是归一化几何、增益与偏移在渲染端按对象套，所以这里永远不需要整环重写。',
      '  //    环上第 k 槽画的是「采样 k → k+1」这一段，它的中点/长度/亮度存在写 k+1 号采样时',
      '  //    一起算的槽里（mi = k+1），所以取几何要往后挪一格。',
      '  let ovlL = overlap / 0.2',
      '  let widL = lwU / 0.2',
      '  let seam = wn - 1',
      '  if (seam < 0) { seam = segs - 1 }',
      '  let i = 0',
      '  while (i < nNew) {',
      '    let k = firstSeg + i',
      '    if (k >= segs) { k = k - segs }',
      '    let p = this.particles[k]',
      '    if (k == seam) {',
      '      // 环上「最新 → 最老」那一段不是迹线的一部分（它是一条横穿图形的假线），藏掉',
      '      p.scale = 0',
      '    } else {',
      '      let mi = k + 1',
      '      if (mi >= segs) { mi = 0 }',
      '      let len = lk[mi]',
      '      if (len < lwU) { len = lwU }',   // 采样挤成一点时给最小长度：笔尖停住也留一个方点',
      '      p.position = vec3(mx[mi], my[mi], 0)',
      '      p.rotation = vec3(0, 0, atan2(rdy[mi], rdx[mi]) * RAD2DEG)',
      '      p.scale = vec2(len * ovlL, widL)',
      '      p.color = color(0.30, 1.0, 0.50, rb[mi])',
      '    }',
      '    i = i + 1',
      '  }',
      '}',
    ].join('\n'),
  },
];
