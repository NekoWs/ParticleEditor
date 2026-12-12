# `.pdraw` 工程文件规范

`.pdraw` 保存可继续编辑的动画工程。编辑器写出无压缩 ZIP，主文档为 UTF-8 的 `project.json`，
音频原始字节按 `audio/<id>.<fmt>` 存放。打开时也接受同版本的纯 JSON 工程。下文描述主文档的内容。

> 播放端专用格式请见 [`docs/pdrawc-format.md`](./pdrawc-format.md)。

---

## 1. 版本

| 版本 | 说明 |
|---|---|
| `v:4` | 旧版工程：无 `key` 字段；内嵌贴图 `texData`（base64 PNG） |
| `v:5` | 旧版工程：新增 `key` 字段（Ed25519 密钥对），用于导出时签名 `.pdrawc` |
| `v:6` | 旧版工程：函数对象改为 `setup`/`process`/`seed` 脚本模型 |
| `v:7` | 旧版工程：新增组级自转/公转空间 `gss`/`grs` |
| `v:8` | 旧版工程：摄像机对象 `cam` 存旋转欧拉角 `rot`（本版本已移除，读取时自动换算） |
| `v:9` | 旧版工程：摄像机朝向改为看向目标点 `target` + 翻滚角 `roll`（pitch/yaw 由 lookAt 自动计算） |
| `v:10` | 旧版工程：脚本语言改为 `this` 对象模型（`this.pos` 等；旧 `i/n/[x,y,z]=...` 语法移除） |
| `v:11` | 旧版工程：UV 字段（`uvStart`/`uvSize`/`uvStep`/`fps`/`maxFrame`）支持 script-lang 单行表达式（见 §7） |
| `v:12` | 旧版工程：函数对象改为 spawn 模型（`func setup()` / `func tick()` / `func process()`，粒子运行时生成；移除 `count`/`step`），`setup`/`tick`/`process`/`funcs` 合并为单一 `source` 字段 |
| `v:13` | 旧版工程：脚本语言扩展（lambda/闭包/it 尾随 lambda、when、管道、JSON 对象与解构、vec 实例方法、color、spawn(config)/apply 等） |
| `v:14` | 旧版工程：函数对象新增帧级同步开关 `fs`（frameSync） |
| `v:15` | 旧版工程：新增文字对象 `texts`（生成器源记录，见 §5.2） |
| `v:16` | 旧版工程：新增音频资产 `audios` + `audioData`（见 §5.3） |
| `v:17` | 旧版工程：文字对象去组（轨道属主 `t:id`）、粒子新增广告牌/自转空间（`bb`/`ssp`）、文字对象新增 `ss`/`rs`/`bb`、新增下拉时间轴启用集 `tlen` |
| `v:19` | 旧版：效果创作线 `effects[]` + `timeline`（效果是块、内含多层，见 §8）。v18 未发行，直接由 v17 升到 v19 |
| `v:20` | 兼容版本，粒子脚本、spawn 配置和 UV 公式统一使用 `pos`。 |
| `v:21` | 当前版本，增加拖尾几何设置 `trailStyle.geometry`。 |

当前编辑器可直接打开 v20 和 v21，保存时统一写入 v21。旧版编辑器无法打开新保存的工程，仍需使用旧版时请先保留副本。

迁移旧工程时，先复制 v19 文件，解包并编辑副本中的 `project.json`。
逐个把脚本中粒子句柄的 `.position`、`apply` 块内的粒子字段 `position` 及 `spawn` 配置中的 `position` 改为 `pos`。
UV 公式的 `this.position` 改为 `this.pos`。然后把 `v` 改为 20 并用 STORE 模式重新打包，保留音频条目及其路径。
纯 JSON 工程可直接改副本中的字段。打开副本验证播放后再保存或导出。

---

## 2. 顶层结构

```jsonc
{
  "v": 21,                      // 当前写入版本
  "key": {                      // v5 新增；Ed25519 密钥对
    "alg": "Ed25519",
    "private": "<base64 PKCS#8 DER 私钥>",
    "public": "<base64 32 字节公钥>"
  },
  "loop": true,                 // 是否循环播放
  "g":   { ... },               // 组：组名 -> 粒子 id 数组
  "p":   [ ... ],               // 独立粒子（不含函数对象派生的粒子）
  "t":   [ ... ],               // 分量级轨道
  "effects": [ ... ],           // 效果块、发射器和脚本层
  "timeline": { "blocks": [] },
  "pointSets": [ ... ],         // 可选，有序的工程点集，见 §8.1
  "meshes": [ ... ],            // 可选，已有工程内嵌的原网格资产
  "cam": [ ... ],               // v8 新增，可选：摄像机对象（v9 起朝向为 target+roll，见 §5.1）
  "texts": [ ... ],             // v15 新增，可选：文字对象（生成器源记录，见 §5.2）
  "audios": [ ... ],            // v16 新增，可选：音频资产元数据 + 量化特征列（见 §5.3）
  "tlen": { ... },              // v17 新增，可选：下拉时间轴启用集（对象键 -> 属性名数组，见 §5.4）
  "tex": [ "a", "b" ],          // 贴图名列表
  "guv": { ... },               // 组级 UV：组名 -> UV 对象
  "gss": { "组A": 1 },          // v7 新增，可选：组级自转空间（1 = local；缺省/0 = world）
  "grs": { "组A": 1 },          // v7 新增，可选：组级公转空间（1 = local；缺省/0 = world）
  "texData": { ... }            // 可选：贴图名 -> base64 PNG
}
```

- `p` 只包含**非派生粒子**（`!particle.fx`）。
- `t` 只包含**非函数对象轨道**（`!track.fx`）。
- `g` 剔除派生粒子成员（id 形如 `fxId:p<i>`，播放端实时生成）。
- `cam` 仅包含用户新建的摄像机对象；「默认摄像机」（实时镜像当前视角）不持久化。
- `texData` 仅在内嵌贴图缓存非空时写入。
- 独立粒子及其分量轨道的常见数值保留三位小数，默认值可以省略。点集坐标与效果参数保留工程数值精度。

---

## 3. 粒子 `p[]`

```jsonc
{
  "id": "粒子0",                    // 必填，字符串
  "pos": [0.5, 1, -2],              // 必填，[x,y,z]
  "c":   [1, 0.5, 0.25, 1],         // 可选，颜色 [r,g,b,a]，0..1；默认白 [1,1,1,1] 时省略
  "sc":  [2, 2, 1],                 // 可选，缩放 [sx,sy,sz]；粒子仅 X/Y 有效（z 恒为 1），默认 [1,1,1] 时省略
  "g":   1,                         // 可选，发光标记；true 时写 1
  "l":   10,                        // 可选，亮度 0..15；0 时省略
  "vel": [0, 0, 0],                 // 可选，普通粒子速度 [vx,vy,vz]，格/毫秒；全 0 时省略
  "renderOptions": { "alignVelocity": true, "stretch": 0.6, "trailTicks": 8, "trailSides": 6 },
  "uv":  { ... },                   // 可选，粒子级 UV；仅当 uv.texture 存在时写入
  "st":  5,                         // 可选，入场时间（毫秒）；0 时省略
  "ent": { "p": "fade", "d": 5 },   // 可选，入场过渡（当前仅实现 fade；d = 淡入时长毫秒）
  "life": 40,                       // 可选，寿命（毫秒）；-1（无限）或省略 = 无限
  "bb":  0,                         // v17 可选：广告牌关闭（0）；缺省 开
  "ssp": 1                          // v17 可选：自转空间 world（1）；缺省 local
}
```

解析回退：`id` 缺失自动生成；`c→[1,1,1,1]`；`sc` 支持旧格式标量或数组；`vel→[0,0,0]`；
`st→0`；`life` 仅在 `>=0` 时有效，否则 `-1`。

---

## 4. 轨道 `t[]`

```jsonc
{
  "pr": "pos.x",                          // 属性.分量（见下）
  "ids": ["粒子0", "g:组A", "f:fx0"],     // 轨道作用对象 id 数组
  "kf": [[0, 1.5, 3], [10, 3, [0.25, 0, 0.58, 1]]],  // [毫秒, 标量值, 缓动]
  "m": "op"                               // 可选；set（默认）或 op（增量）
}
```

### `pr` 编码

| 属性 | 分量 | 合法 `pr` |
|---|---|---|
| `pos` 位置 | `x/y/z` | `pos.x` `pos.y` `pos.z` |
| `rot` 公转 | `x/y/z` | `rot.x` `rot.y` `rot.z` |
| `spin` 自转 | `x/y/z` | `spin.x` `spin.y` `spin.z` |
| `center` 公转中心 | `x/y/z` | `center.x` `center.y` `center.z` |
| `target` 看向目标（摄像机） | `x/y/z` | `target.x` `target.y` `target.z` |
| `vel` 速度 | `x/y/z` | `vel.x` `vel.y` `vel.z` |
| `col` 颜色 | `r/g/b/a` | `col.r` `col.g` `col.b` `col.a` |
| `scl` 缩放 | `x/y/z` | `scl.x` `scl.y` `scl.z`（粒子仅 `x`/`y` 有效） |
| `fov` 视场角（摄像机） | 无（标量） | `fov` |

多分量属性用 `属性.分量`；关键帧值一律是**标量**。

普通粒子的 `vel` 和 `vel.x/y/z` 关键帧以格/毫秒存储。编辑器属性栏、时间轴和关键帧弹窗显示格/秒，例如输入 2 时工程写入 0.002。播放从时间轴 0 毫秒开始累积位移，每段速度关键帧间按线性积分。粒子自己的设置轨优先，其次取组的设置轨，再叠加匹配的增量轨。

### id 前缀约定

- 裸 id（`粒子0`）→ 普通粒子轨道。
- `g:组名` → 组轨道。
- `f:fxId` → 函数对象整体轨道。
- `c:camId` → 摄像机轨道（v8 新增；作用于 §5.1 摄像机对象，pr 为 `pos.x`/`target.y`/`fov` 等）。
- `t:txtId` → 文字对象轨道（v17 新增；作用于 §5.2 文字对象，pr 与普通对象相同）。
- `a:audId` → 音频对象轨道（作用于 §5.3 音频对象；pr 是下面这 5 个标量属性名之一）。

### `m` 语义

- `set`（默认，省略）：绝对值覆盖。
- `op`：增量累加；组/函数对象位移（`pos`）默认使用 `op`。

### 缓动编码（`kf[2]`）

- **整数 0..13**：`EASINGS` 预设下标（见 §7）。
- **`-1`**：无缓动（阶跃）——保持前一关键帧值直到下一关键帧。
- **数组 `[x1,y1,x2,y2]`**：自定义三次贝塞尔。
- 默认缓动 `3`（EASE_IN_OUT）。

解析回退：`m` 非 `op` → `set`；非法缓动 → `3`；未知 `pr` 属性名的轨道**丢弃**（不改成 `pos.x` 这种假轨道）。
已知属性名 = 上表的 9 个 + 音频对象的 5 个标量属性（`vol`/`speed`/`pan`/`fadeIn`/`fadeOut`），
判定见 `constants.js` 的 `isKnownTrackPr`。

---

## 5. 组 `g` 与组级 UV `guv`

```jsonc
{
  "g":   { "组A": ["粒子0", "粒子1"] },
  "guv": { "组A": { /* UV 对象，见 §6 */ } }
}
```

- `g`：组名 → 成员粒子 id 数组（写入时已剔除派生粒子）。
- `guv`：仅当组 UV 的 `texture` 存在时写入。

---

## 5.1 摄像机对象 `cam[]`（v8 新增；v9 起朝向改为 target+roll）

```jsonc
{
  "id": "cam1",                    // 必填，字符串；用于选项卡与引用
  "name": "摄像机1",               // 名称（可重命名）
  "pos": [12, 8, 14],              // 位置 [x,y,z]（世界坐标）
  "target": [0, 8, 14],            // 看向目标点 [x,y,z]（世界坐标），pitch/yaw 由 lookAt 自动计算
  "roll": 0,                       // 翻滚角（度，绕视线方向，静态基础值）
  "fov": 50,                       // 视场角（度），默认 50
  "rsw": 1                         // 可选：旋转（公转）空间；1=world，缺省/省略=local
}
```

- 仅用户**新建**的摄像机写入 `cam`；「默认摄像机」（实时镜像当前自由视角）不持久化。
- v9 起朝向不再存欧拉角：`target` 为目标点，相机姿态 = `camera.lookAt(target)`（up=(0,1,0)）再
  `camera.rotateZ(roll)`；`roll` 是静态基础值，不走关键帧。
- 旧 v8 兼容：读取时若仅有 `rot:[pitch,yaw,roll]`（`THREE.Euler` `XYZ` 顺序，度），按前向
  （相机 -Z 方向经 pitch/yaw 旋转）反推 `target = pos + forward`，且 `roll = rot[2]`。
- `pos`/`rot`/`target`/`fov` 支持**关键帧**：轨道 id 为 `c:<id>`（如 `c:cam1`），pr 为
  `pos.x`/`rot.y`/`target.z`/`fov` 等，随 `t[]` 一并序列化；`cam` 内字段仅存基值（`roll` 无轨道）。
  `rot` = 摄像机位置绕 `target` 公转（世界空间绕世界轴；局部空间以 lookAt+roll 自身朝向为轴，
  与粒子「公转空间」同构），空间由 `rsw` 决定。
- 解析回退：`name→''`、`pos→[0,0,0]`、`target→[0,0,0]`、`roll→0`、`fov→50`、`rsw→local`；`id` 缺失的项丢弃。

> 播放端（NeoForge 模组）解析 `.pdrawc` 时消费摄像机对象（按 id 查询姿态，见
> `docs/pdrawc-format.md`），**不自动改变玩家相机**；解析 `.pdraw` 时忽略未知字段、
> 保持向前兼容；`cam` 缺失按空数组处理。

---

## 5.2 文字对象 `texts[]`（v15 新增）

文字对象是「像素文字生成器」的**源记录**：编辑器把文本按样式光栅化成像素网格并生成
普通粒子（粒子本体存于 `p`/`t`，与其他粒子无异），同时保留这份源记录，供改样式
重新生成与脚本 `this.get(id)` 只读访问。v17 起文字对象**不建组**：成员即 `chars[].p` 的并集，
对象级轨道属主为 `"t:" + id`（如 `t:txt1`），时间轴树中文字行即该对象。

```jsonc
{
  "id": "txt1",                    // 必填，字符串
  "name": "标题",                   // 名称（可重命名，this.get 按名称查找）
  "text": "Hello\n世界",            // 文本内容（可含换行）
  "font": "\"Press Start 2P\", monospace",  // CSS font-family（内置像素字体或系统字体栈）
  "size": 24,                      // 字号（光栅化像素）
  "weight": "bold",                // "normal" | "bold"
  "italic": 1,                     // 可选：斜体
  "color": [1, 0.5, 0, 0.8],       // 可选：填充色 [r,g,b,a] 0..1；默认白时省略
  "strokeColor": [0, 0, 0, 1],     // 可选：描边颜色（与 strokeWidth 同时存在）
  "strokeWidth": 2,                // 可选：描边宽度（像素）
  "align": "center",               // "left" | "center" | "right"
  "lineHeight": 1.2,               // 行距（字号倍数）
  "letterSpacing": 1,              // 字间距（像素）
  "st": 5,                         // 可选，入场时间（毫秒）；0 时省略
  "life": 40,                      // 可选，寿命（毫秒）；-1（无限）或省略 = 无限
  "plane": "XZ",                   // 可选：生成时摆放平面（XY/YZ 时写入；缺省 XZ）
  "ss": 1,                         // v17 可选：自转空间 world（1）；缺省 local
  "rs": 1,                         // v17 可选：公转空间 world（1）；缺省 local
  "bb": 0,                         // v17 可选：广告牌关闭（0）；缺省 开
  "chars": [                       // 字符 → 粒子映射（脚本只读访问的数据源）
    {
      "i": 0,                      // 字符序号（0 起，不含换行）
      "c": 72,                     // Unicode 码点
      "pos": [0.1, 0, -0.2],       // 字符盒中心世界坐标 [x,y,z]
      "sz": [0.4, 0.4],            // 字符盒世界尺寸 [w,h]
      "p": ["粒子0", "粒子1"]      // 该字符覆盖的粒子 id 数组（可为空，如空白字符）
    }
  ]
}
```

- 光栅化与粒子生成只在编辑器进行；打开工程时**不重新生成**（粒子已随 `p`/`t` 载入），
  `chars` 仅供脚本读取与「编辑属性」时计算新中心。`plane` 为重新生成的辅助信息。
- 改样式实时重新生成会删除旧粒子与其自身关键帧（对象级 `t:` 轨道与 `st`/`life` 保留）。
- 解析回退：`text→''`、`font→''`、`size→16`、`weight→'normal'`、`italic→false`、
  `color→[1,1,1,1]`、`strokeColor→null`、`strokeWidth→0`、`align→'left'`、
  `lineHeight→1`、`letterSpacing→0`、`st→0`、`life→-1`、`plane→'XZ'`、`chars→[]`；
  `id` 缺失的项丢弃。
- 播放端消费 `.pdrawc` 的 texts section（见 `docs/pdrawc-format.md` §2.7），不需要光栅化。

---

## 5.3 音频对象 `audios[]` + `audioData`（v16 新增；播放属性后加）

音频对象是「音频驱动粒子」的生成器产物，也**是一个可以调属性、打关键帧的对象**：
导入 OGG/WAV 时在编辑器解码并逐 hop（512 样本 @ 44100Hz ≈ 11.61ms）烘焙响度/峰值/16 对数频带/onset/
频谱质心/rolloff，另算 BPM 与逐拍毫秒事件表。原始音频字节内嵌供游戏内播放，特征表供脚本
`this.get(id)` 只读访问（帧时查表 + 线性插值）。

```jsonc
{
  "id": "aud1",                    // 必填，字符串
  "name": "bgm",                   // 名称（this.get 的查找键）
  "fmt": "ogg",                    // "ogg" | "wav"
  "st": 0,                         // 时间轴起点（毫秒）
  "durMs": 180000,                 // 内容时长（毫秒，= hopCount × 11.61ms）
  "vol": 1,                        // 音量倍率 0..2（可打关键帧，缺省 1）
  "speed": 1,                      // 倍速 0.25..4（可打关键帧，缺省 1）
  "pan": 0,                        // 声像 -1..1（可打关键帧，缺省 0）
  "fadeIn": 0,                     // 开头淡入毫秒（可打关键帧，缺省 0）
  "fadeOut": 0,                    // 结尾淡出毫秒（可打关键帧，缺省 0）
  "hopCount": 15504,               // 特征 hop 数（列长度）
  "bpm": 128,                      // BPM；0 = 测不出（界面显示「未知」，脚本 a.bpm 读到 0）
  "beatOffsetMs": 12.5,            // 首拍偏移（毫秒；bpm 为 0 时无意义）
  "onsetMax": 1.606,               // onset 列归一化上限 = 该曲实测 max（解码反算用；逐曲不同）
  "beats": [12.5, 481.25, ...],    // 逐拍毫秒事件表（BPM 网格 + 首拍偏移；bpm 为 0 时是空表）
  "rms": "<base64>",               // u16 小端 × hopCount
  "peak": "<base64>",              // 同上
  "centroid": "<base64>",          // 同上（0..65535 映射 0..22050Hz）
  "onset": "<base64>",             // u8 × hopCount（0..255 映射 0..onsetMax；谱通量，见下）
  "rolloff": "<base64>",           // u8 × hopCount（0..255 映射 0..22050Hz）
  "bands": "<base64>"              // u8 × hopCount×16（对数频带平均幅度 0..1）
}
```

- `onset` 是**谱通量**（spectral flux）：每个 hop 相对上一 hop，各频点幅度谱的**正增长量**之和
  （公式与 Meyda 的 `spectralFlux` 一致，见 `src/objects/audio-analysis.js`；只累计增长，能量掉下去不算）。
  量纲**不是** 0..1，逐曲实测（44100Hz / hop 512）：
  流行乐（Taishi - Strayer，310s）p50 ≈ 0.19、p90 ≈ 0.36、p99 ≈ 0.78、max ≈ 1.61；
  器乐（Primer，356s）p50 ≈ 0.05、p90 ≈ 0.13、p99 ≈ 0.48、max ≈ 1.21
  —— 同一套算法，逐曲能差一倍以上，**脚本里的增益/阈值必须按曲目自己量**，别照抄某个常数。
  合成信号：稳态纯音 < 0.001（几乎为 0）、白噪声 ≈ 0.17～0.27、单次打击能到 0.6 以上。
  `onsetMax` 就是该曲的实测 max（只有全曲静音时才回落成 1），脚本 `a.onset` 拿到的值上限即 `onsetMax`。
  **旧版曾把时域帧当谱喂进同一条公式（波形整流差分），量纲 0..118 左右**，那个标定已作废。
- 播放属性（`vol`/`speed`/`pan`/`fadeIn`/`fadeOut`）是基础值；动画走 `t` 里属主为 `a:<id>` 的轨道
  （标量 set 轨道）。求值规则（内容本地毫秒、淡入淡出包络、倍速映射）以
  `src/objects/audio-props.js` 为准，`.pdrawc` 侧同一条公式（见 `pdrawc-format.md` §2.8）。
- `audioData`：`{ "bgm": "<base64 原始 OGG/WAV 字节>" }`，与 `audios` 按名称对应。
- 特征列一律 base64 编码的小端原始字节，与 `.pdrawc` audio section、播放器
  `ScriptAudio` 的量化/插值逐位一致；查询时刻落于两 hop 之间时线性插值。
- 拍点事件表由 BPM 网格 + 首拍偏移生成（定速歌曲准确；变速曲会漂，已知限制）。
- BPM/首拍由编辑器自己算（`src/objects/audio-analysis.js` 的 `detectBeats`，纯 JS、只吃 44100Hz 单声道样本）：
  起跳包络（逐 hop 谱通量减局部均值）自相关粗定拍级（含谐波求和与 120BPM 附近的先验，压住 1/2、2 倍拍级
  的歧义）→ 起跳峰线性回归精修周期 → 相位取「格点踩在最响处」。
  测不出时写 `bpm: 0`（静音、起跳点太少、纯音/噪声这种没有拍的素材），**界面显示「未知」而不是 0**；
  散拍/自由速度素材可能给出一个「平均」速度，这类素材的拍点表没有意义。
- 音频对象的操作（导入/删除/重命名/改属性）都进撤销栈（元数据与特征列复制，原始字节共享引用）。
- 解析回退：`fmt→'ogg'`、`st→0`、`durMs→0`、`vol→1`、`speed→1`、`pan→0`、`fadeIn→0`、`fadeOut→0`、
  `hopCount→0`、`bpm→0`、`beatOffsetMs→0`、`onsetMax→1`、`beats→[]`、空列按 0 处理；`id` 缺失的项丢弃。
  这里的 `bpm→0` 是「老工程没存过」的缺省，与「存了但测不出」的 0 在界面上都显示「未知」（不显示 0）。

---

## 5.4 下拉时间轴启用集 `tlen`（v17 新增）

编辑器 UI 状态：对象键（`"p0"` | `"g:组名"` | `"f:fx0"` | `"c:cam1"` | `"t:txt1"` | `"a:aud1"`）→
已启用（菱形点亮、在下拉时间轴显示轨道行）的属性名数组，如 `{ "t:txt1": ["pos", "scl"] }`。
只有 UI 语义，不影响求值；播放端忽略该字段。`tlen` **只存在于 `.pdraw`**：`.pdrawc` 没有这个 section，
编辑器也不会写出空键或空属性表（空键对应的轨道从来没有被读取过）。

---

## 5.5 空间字段的命名与极性（容易写错）

自转/公转空间在 JSON 里按对象用了不同的字段名，而且 `ss` 这个名字在函数对象与文字对象上**语义相反**：

| 对象 | 字段 | `1` 的含义 |
|---|---|---|
| 粒子 | `ssp` | world |
| 函数对象 | `ss` | local |
| 文字对象 | `ss` | world |
| 组（自转/公转） | `gss` / `grs` | local |
| 摄像机（旋转） | `rsw` | world |

缺省语义：粒子的 `ssp` 缺省为 world；函数对象 `ss` 缺省 world、`rs` 缺省 world；
文字对象 `ss`/`rs` 缺省 local；组 `gss`/`grs` 缺省 local；摄像机 `rsw` 缺省 local。
写第三方读写工具时按上表逐个字段对照，不要按字段名推断。二进制侧同样有两套极性，见
`docs/pdrawc-format.md` 的「空间 flags 位极性对照」。

---

## 6. 旧版 v19 主文档中的函数对象 `f[]`

打开迁移到 v20 且带此字段的工程时，编辑器把每个函数对象转为效果中的脚本层。新保存的工程写入 `effects[]`。

```jsonc
{
  "id": "fx0",                  // 必填
  "name": "函数对象",            // 名称
  "center": [0, 0, 0],          // [x,y,z]
  "source": "func setup() {...}\nfunc process() {...}",  // 完整脚本源码（唯一源码字段）
  "seed": 0,                    // 随机种子（整数；rand()/noise 默认使用）
  "vars": {                     // 变量表
    "amp": { "b": 2, "kf": [[0, 2, 3], [20, 4, 3]] }
  },
  "duration": 40,               // 时长（毫秒）
  "st": 0,                      // 可选，入场时间（毫秒）
  "ent": { "p": "fade", "d": 5 },  // 可选，入场过渡
  "preset": "sin",              // 可选，预设 id
  "params": { "amp": 2 },       // 可选，预设参数
  "ui": { ... },                // 可选，拼图编辑器布局（对播放无意义）
  "uv": { ... },                // 可选，函数对象级 UV
  "fm": 1,                      // 可选，fastMath：process 标量数学近似；缺省/0 = 关闭
  "ss": 1,                      // v7 新增，可选：自转空间（1 = local；缺省/0 = world）
  "rs": 1                       // v7 新增，可选：公转空间（1 = local；缺省/0 = world）
}
```

- `vars`：`{ 变量名: { b: 数值基值, kf: [[毫秒,value,easing],...] } }`。
- 函数对象脚本语法见 [`script-lang-spec.md`](./script-lang-spec.md)。
- v12 起 `setup/tick/process/funcs/pp` 合并为单一 `source` 字段；解析回退：`name→'函数对象'`、`center→[0,0,0]`、`source→''`、`duration→0`、`st→0`、`seed→0`、`fm→false`、`ss→'world'`、`rs→'world'`。

---

## 7. UV 对象

独立粒子 `p[].uv`、组 `guv[组名]` 和旧函数对象 `f[].uv` 使用下面的结构。

```jsonc
{
  "texture": "贴图名",       // 贴图名，null/缺省 = 无贴图
  "mode": "animated",        // "static" | "fill" | "animated"
  "texSize": [16, 16],       // 粒子贴图显示尺寸（像素）
  "uvStart": [0, 0],         // UV 起点 [x,y]（像素）
  "uvSize": [16, 16],        // UV 大小 [w,h]（像素）
  "uvStep": [16, 0],         // UV 步长 [x,y]（像素，动画模式）
  "fps": 4,                  // 动画帧率
  "maxFrame": 8,             // 最大帧数；1=自动，>1=用户上限
  "loop": true,              // 循环
  "expr": {                  // 可选，v11 起：UV 字段单行表达式（script-lang 裸表达式）
    "start": ["this.index % 4", null],  // uvStart 各分量表达式（null = 用数值字段）
    "size": [null, null],               // uvSize 各分量表达式
    "step": [null, null],               // uvStep 各分量表达式
    "fps": null,                        // fps 表达式
    "maxFrame": null                    // maxFrame 表达式
  }
}
```

- `maxFrame` 语义：`0`/`1`/缺省 = 不限制（自动帧数）；`>1` = 显式上限。
- `expr` 内各字段仅在有表达式时写入；表达式上下文 `this` 为粒子信息（`index/count/time/delta/duration/uv` + `position/color/velocity/scale/glow/light/life`），求值错误时回退到对应数值字段。
- `effects[].layers[].uv` 支持发射器层和脚本层，使用相同的像素坐标与帧参数。层内的表达式直接保存在 `uvStartExpr / uvSizeExpr / uvStepExpr / fpsExpr / maxFrameExpr`。打开只存 `cols / rows` 的旧动画图集时，按原图行列推算每帧的尺寸和步长。
- 独立粒子先取自己的 UV，再查所属组。效果粒子继承生成它的层的 UV。选中图层后可在 UV 面板绑定工程贴图、裁切帧并设置动画。

---

## 8. 效果创作线 `effects[]`（v19）

工程顶层的 `effects` 数组是效果创作线的主数据（v19；字段与归一化规则见
`docs/work/data-model.md`，这里只记 JSON 形状）。`timeline` 目前只有 `{ "blocks": [] }` 占位——效果块由 `effects[]` 自己
的 `start`/`duration` 描述。

```jsonc
{
  "id": "fx1", "name": "魔法阵", "start": 0, "duration": 2000,
  "center": [0, 0, 0],                       // 整体位移（函数对象 center 的基值）
  "tracks": {                                // 效果级轨道（中心点动画）
    "center.x": { "kf": [[0, 0, -1], [1000, 3, 3]] }   // [ms, value, easing?]
  },
  "layers": [
    {
      "kind": "emitter", "name": "发射器", "enabled": true,
      "blend": "normal",                     // "normal" | "additive"（容器 flags bit7）
      "placement": { "type": "ring", "params": { "count": 96, "radius": 3 } },
      "emit": { "count": 96, "life": 1000, "speed": 0, "size": 1, "color": "#ffffff", "opacity": 1, "scale": 1, "seed": 0, "glow": false, "light": 0, "scaleJitter": 0, "lifeJitter": 0, "speedJitter": 0, "jitter": 0 },
      "uv": { "texture": "", "mode": "static", "cols": 1, "rows": 1, "fps": 12 },
      "behaviors": [ { "type": "spin", "on": true, "params": { "axis": "y", "speed": 30 } } ],
      "curves": [],                          // 占位字段：导出侧全部拒绝（见 docs/work/formats.md 导出纪律）
      "tracks": {                            // 层属性轨道；kf 值 = 模型原始值
        "emit.count": { "kf": [[0, 96, -1], [800, 40, 3]] },
        "placement.radius": { "kf": [[0, 3, 3], [1000, 6]] },
        "pos.x": { "kf": [[0, 0], [2000, 5]] },
        "rot.z": { "kf": [[0, 0], [2000, 90]] }
      },
      "colorPoints": [
        { "pos": [1, 0, 0], "color": "#ff8fd0", "radius": 2, "strength": 1, "blend": "mix" }
        // blend: "mix" = 覆盖粒子色（加权平均）| "add" = 叠加到粒子色
      ],
      "pos": [0, 0, 0],                       // 层位移（世界单位）
      "rot": [0, 0, 0]                       // 层整体旋转（度，绕层位移后的中心）
    },
    { "kind": "script", "name": "脚本", "enabled": true,
      "source": "func setup() {\n}\n", "vars": [ { "name": "amp", "base": 1 } ] }
  ]
}
```

- 层轨道目标：`emit.count/scale/opacity/color/lightIntensity/life`、`placement.radius`（仅带半径参数的排布）、
  `lightShape.range/outer/inner/edge/yaw/pitch`、`pos.x/y/z`、`rot.x/y/z`、`bhv.<类型>.<参数>`（仅开着的行为）；效果级只有 `center.x/y/z`。
- kf 元组第三位是缓动（`EASINGS` 下标 / 自定义贝塞尔 / 缺省 = 线性 / `-1` = 阶跃保持）；
  编译进生成脚本时用查表近似，编辑器与播放端跑同一段程序，逐位一致。
- 脚本层支持 `vars.<变量名>` 和 `rot.x/y/z` 关键帧。旋转绕效果中心进行，只改变点位，默认使用局部轴；
  `spinSpace: "world"` 使用世界轴。导出时，效果中心关键帧产生函数对象的 `pos.*` 增量轨道，
  层旋转产生 `spin.*` 绝对角度轨道。两者的时间都加上效果起始毫秒，缓动原样保留。
- 上色点 `strength` 是影响强度（≥0），`blend` 决定覆盖/叠加；`radius` 是最小 0.001 的影响半径。

发射器层的「动态光照」面板修改 `emit.light`（0–15）、`emit.lightIntensity`（非负光强倍率，缺省 1）与可选的 `emit.lightShape`。
形状缺省或为空数组时沿用粒子设置。自定义点光或射灯存为 `[半径, 外锥半角, 内锥半角, 边缘锐度, 偏航, 俯仰, 衰减名]`。
例如 `[12, 35, 20, 1, 0, -90, "smooth"]` 是朝下的射灯。外锥为 0 表示点光，半径为 0 使用客户端设置。
光强可以在面板上打关键帧，写入 `tracks["emit.lightIntensity"]`。编辑器与播放端执行同一段调光程序，地形受光效果在游戏内查看。
自定义点光可给半径打帧，射灯还可给内外角、锐度、偏航和俯仰打帧。切换到其他形状会保留暂时用不到的轨道，切回即可继续编辑。偏航沿最短弧插值，光照形状的缓动进度限制在 0–1。内角 0 使用同刻外角的 60%，独立轨道交叉时内角以实际外角为上限。

发射器的「粒子入场与退场」使用以下 `emit` 字段。时长单位为刻（50ms），寿命 `life` 及其关键帧仍使用毫秒。

| 字段 | 含义 |
|---|---|
| `staggerTicks` | 相邻粒子的出生间隔，非负整数，缺省 0 表示同时出生。第一个粒子在效果开始时生成，其余在到期的游戏刻生成。 |
| `enterStyle` | `none`（缺省）、`fade`、`grow` 或 `fade_grow`，从各自出生时刻开始。大小与透明度乘上现有轨道的值。 |
| `enterTicks` / `enterEase` | 入场时长为正整数，缺省 8。缓动默认 `ease_out_quad`，支持工程缓动预设的小写名称及阶跃 `none`。 |
| `exitTicks` | 在粒子寿命或效果块结束前线性淡出的时长，非负整数，缺省 0 关闭。 |

寿命轨道在每颗粒子出生时取值，`-1` 表示无限。数量轨道控制已生成粒子的可见数。点集编队同时设置出生间隔时，在最后一颗生成后以当时存活的粒子开始形变。

---

### 8.1 工程点集与编队形变

`pointSets` 是按创建顺序保存的数组，每项有唯一名称和有序的局部坐标。一个工程最多容纳 256 个点集，
每个点集最多 8192 个有限的三维坐标。筛选可产生空点集。用作排布或形变目标时至少需要一个点。

```json
{
  "kind": "emitter",
  "placement": { "type": "pointset", "params": {}, "pointSet": { "name": "横线", "points": [[-1,0,0],[1,0,0]] } },
  "formation": {
    "target": { "name": "竖线", "points": [[0,-1,0],[0,1,0]] },
    "options": { "ticks": 20, "allocation": "index", "easing": "in_out_quad", "stagger": 0, "loop": 0 }
  }
}
```

排布和形变目标各保存当时的点集快照，之后改名、排序或删除库条目都保留已有动画的形状。
已有 v19 工程中的 `mesh` 排布可通过 `meshId` 找到内嵌的量化网格。打开时按原有表面、棱或顶点模式生成快照，另存时保留原网格。
`formation` 可省略。形变可按序号、最近距离或角度分配，参数沿用脚本内建 `morph`。
快捷绘图模板写成普通效果和脚本层，参数、源码和关键帧都随工程保存。

### 8.2 粒子运动外观

独立粒子和效果层均可保存 `renderOptions`。对普通粒子组操作时，设置写入成员粒子。

| 字段 | 类型与范围 | 作用 |
|---|---|---|
| `alignVelocity` | 布尔，默认 false | 沿运动方向对齐 |
| `stretch` | 0–10，默认 0.6 | 对齐时的速度拉伸 |
| `softFade` | 0–4，默认 0 | 游戏中靠近场景表面时的柔化距离 |
| `trailTicks` | 0–32 刻，默认 0 | 拖尾持续时间，0 关闭 |
| `trailSides` | 0 或 3–12，默认 0 | 0 为带状，3–12 为对应边数的管状拖尾 |
| `trailStyle` | 可省略的对象 | 使用下表设置粒子消失后的拖尾，以及两端的宽度和颜色 |

| `trailStyle` 字段 | 范围与默认值 | 作用 |
|---|---|---|
| `lingerTicks` | 整数 0–200，默认 0 | 粒子消失后，历史轨迹停在原地并在指定刻数内淡出；0 为立即移除 |
| `tailWidth`、`headWidth` | 0–8，分别默认 0、1 | 尾端（最旧）和首端（最新）的宽度倍率；可将任一端收至零 |
| `tailColor`、`headColor` | `[r,g,b,a]`，四通道均为 0–1，默认 `null` | 首端继承粒子颜色，尾端继承其 RGB，透明度为 0。任一端可单独指定 RGBA |
| `geometry` | 可选对象 | 控制拖尾截面、扭转、长度与首粒子可见性 |

`geometry` 适用于独立粒子和效果层。各字段均可省略。

- `twistDegrees` 为沿轨迹的扭转角，范围 −3600 至 3600 度，默认 0。
- `maxLength` 为非负的最大弧长，单位为格，默认 0 表示不限。
- `hideHead` 为布尔值，默认 false。开启时保留轨迹并隐藏粒子本体。
- `profile` 默认为 null，使用原有丝带或规则截面。自定义时形如 `{"closed":false,"points":[[-1,1],[0,0],[1,1]]}`，优先于 `trailSides`。开放截面需要 2–16 个点，闭合截面需要 3–16 个点。坐标以半宽为单位，范围 −4 至 4。点坐标转为 float32 后，相邻点不能重合，闭合时首尾点也不能重合。

例如，`{"trailTicks":12,"trailSides":6,"trailStyle":{"lingerTicks":20,"tailWidth":0.25,"headColor":[0.25,0.8,1,1]}}` 会生成六边形管状拖尾，粒子消失后再淡出一秒。关闭运动对齐或拖尾后，工程仍保存拉伸、截面和拖尾样式。导出时只将已启用的外观写入 `.pdrawc` v24。

## 9. 缓动预设表（`EASINGS` 下标）

| 下标 | 名称 | 贝塞尔 |
|---|---|---|
| 0 | LINEAR | 0,0,1,1 |
| 1 | EASE_IN | 0.42,0,1,1 |
| 2 | EASE_OUT | 0,0,0.58,1 |
| 3 | EASE_IN_OUT（默认） | 0.42,0,0.58,1 |
| 4 | EASE_IN_QUAD | 0.55,0.085,0.68,0.53 |
| 5 | EASE_OUT_QUAD | 0.25,0.46,0.45,0.94 |
| 6 | EASE_IN_OUT_QUAD | 0.455,0.03,0.515,0.955 |
| 7 | EASE_IN_CUBIC | 0.55,0.055,0.675,0.19 |
| 8 | EASE_OUT_CUBIC | 0.215,0.61,0.355,1.0 |
| 9 | EASE_IN_OUT_CUBIC | 0.645,0.045,0.355,1.0 |
| 10 | EASE_IN_BOUNCE | 0.71,0.01,0.53,1.61 |
| 11 | EASE_OUT_BOUNCE | 0.29,-0.61,0.47,0.99 |
| 12 | EASE_IN_ELASTIC | 0.56,0.01,0.73,1.61 |
| 13 | EASE_OUT_ELASTIC | 0.25,-0.61,0.44,0.99 |

---

## 10. 兼容性摘要

- 解析端保持宽容：缺失字段回退默认值；旧变量格式（`"amp": "2"` 或 `{expr}`）仍可读。
- 加载判定：文件名以 `.pdraw` 结尾、或存在 `obj.f`、或 `obj.v >= 2` → 按工程导入；其余按非工程文件提示拒绝。
- 版本校验：接受 `v:20` 和 `v:21`；其余版本（含 `v` 缺失/更旧/更新）一律提示版本不匹配并拒绝打开（旧版不做迁移）。
  `cam`/`texts`/`audios`/`tlen`/`gss`/`grs`/`texData`/`audioData` 字段可选，缺失按空处理。
