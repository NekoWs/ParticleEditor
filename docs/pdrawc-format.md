# `.pdrawc` 播放文件规范（二进制）

`.pdrawc` 是 **ParticleDrawing 粒子动画编辑器** 导出的**仅供播放**的二进制动画文件，
由 NeoForge 模组 `ParticleDrawing` 读取并播放。它由可编辑工程 `.pdraw`（见
[`docs/pdraw-format.md`](./pdraw-format.md)）通过「导出动画」生成。

- **二进制**，自包含（贴图像素内嵌）。
- **最紧凑**：整型用 LEB128 varint，浮点用 float32，颜色用 0..255 字节，对象引用全部用索引。
- **带 Ed25519 签名**：文件内嵌 32 字节公钥，末尾 64 字节签名；播放端验签失败**拒绝播放**。
  - 信任模型为**完整性校验**（防意外损坏/被动篡改）；内嵌公钥不防「公钥与签名被一起替换」。

---

## 1. 总体布局

所有多字节整数均为 **little-endian**。

```
+--------------------+
| magic     4 bytes  |  ASCII "PDC1" = 0x50 0x44 0x43 0x31
| version   varint   |  24（当前）；读取支持 18–24
| pubkey    32 bytes |  Ed25519 公钥（原始字节）
+--------------------+
| body（见 §2）      |  ← 签名覆盖范围：从 magic 到压缩 body 末尾
|  (raw DEFLATE)     |
+--------------------+
| signature 64 bytes |  Ed25519 签名
+--------------------+
```

**版本**：
- `v22`：脚本和 UV 公式的粒子位置字段改为 `pos`，沿用 v21 二进制布局。
- `v24`（当前）：粒子和函数对象支持自定义拖尾截面、扭转、长度上限和隐藏粒子本体。
- `v23`：粒子和函数对象的外观加入游戏内场景材质与模型引用。
- `v21`（旧版）：增加拖尾的离体保留时间、头尾宽度与头尾 RGBA，可用于独立粒子和函数对象。
- `v20`（兼容）：外观标志 bit3 及其截面边数可选字段。
- `v19`（兼容）：独立粒子与函数对象的条目末尾各加一组运动外观设置。
- `v18`（兼容）：音频从「素材」升级为**对象**：audio section 在 `durMs` 后新增 5 个可打关键帧的播放属性
  （`vol`/`speed`/`pan`/`fadeIn`/`fadeOut`）；轨道引用新增 kind=5=音频对象（合成 `a:<id>`）；
  `pr` 枚举新增 26..30（音频属性，标量）。
- `v17`（旧版）：文字对象**去组**（轨道引用新增 kind=4=文字对象，合成 `t:<id>`）；粒子 flags 新增 bit4=非广告牌、bit5=自转空间 world；文字 flags 新增 bit3=自转空间 world、bit4=公转空间 world、bit5=非广告牌；读取端**拒绝**旧版。

### 空间（自转/公转）flags 位极性对照

同一语义在二进制里按 section 分两套极性，**不要按字段名或位号推断**：

| 位置 | 相关位 | 置位（=1）的含义 |
|---|---|---|
| 粒子 flags | bit4 / bit5 | bit4=非广告牌；bit5=自转空间 **world** |
| 文字对象 flags | bit3 / bit4 / bit5 | bit3=自转 **world**；bit4=公转 **world**；bit5=非广告牌 |
| 函数对象 flags | bit4 / bit5 | bit4=自转 **local**；bit5=公转 **local** |
| 组级 gflags | bit0 / bit1 | bit0=自转 **local**；bit1=公转 **local** |
| 摄像机 flags | bit0 | 旋转空间 **local** |

即「粒子/文字：置位=world」与「函数对象/组/摄像机：置位=local」两套约定并存，自 v7 起沿用（至今未变）。
若要统一约定，必须升 `PDRAWC_VERSION` 并两端同改（读取端拒绝旧版）。
- `v16`（旧版）：新增**音频资产** audio section（元数据 + 量化特征列 + 原始音频字节，供游戏内播放与脚本 `this.get(id)` 只读访问）；读取端**拒绝**旧版。
- `v15`（旧版）：新增**文字对象** `texts` section（生成器源记录：文本/样式/字符→粒子映射，供脚本 `this.get(id)` 只读访问；粒子本体已按普通粒子烘焙）；读取端**拒绝**旧版。
- `v14`（旧版）：函数对象新增 `frameSync` 开关（flags bit6）：true=派生粒子按渲染帧精确同步（无 50ms 延迟）；false=按 game tick 同步，与普通粒子渲染一致；读取端**拒绝**旧版。
- `v11`（旧版）：函数对象改为 spawn 模型（`func setup()` / `func tick()` / `func process(param)`；移除 `count`，新增 `tick`/`processParam`）；读取端**拒绝**旧版。
- `v10`（旧版）：UV 字段（`uvStart`/`uvSize`/`uvStep`/`fps`/`maxFrame`）支持 script-lang 单行表达式（§3.1）；读取端**拒绝**。
- `v9`（旧版）：脚本语言改为 `this` 对象模型（`this.pos` 等；旧 `i/n/[x,y,z]=...` 语法移除）；读取端**拒绝**。
- `v8`（旧版）：新增摄像机「旋转」空间 flags（bit0=rotLocal；局部=摄像机 lookAt+roll 自身朝向，世界=世界轴）；组级自转/公转空间**缺省改为 local**（flags 位语义不变，编辑器总是写入显式值）；读取端**拒绝**。
- `v7`（旧版）：摄像机朝向改为「看向目标点」`target` + 翻滚角 `roll`（pitch/yaw 由 lookAt 自动计算），新增 `target.x/y/z` pr 枚举；读取端**拒绝**。
- `v6`（旧版）：新增摄像机对象（`cameras` section + 摄像机轨道引用 kind=3 + `fov` pr）；读取端**拒绝**。
- `v5`（旧版）：`body` 为 **raw DEFLATE**（RFC 1951，无 zlib/gzip 头尾）压缩后的字节；新增组级/函数对象级**自转空间**（world/local）。
- `v4`（旧版）：新增 `spin`/`center` 轨道；读取端**拒绝**。
- `v3`（旧版）：`body` 为 raw DEFLATE，函数对象使用 `setup/process/seed`；读取端**拒绝**。
- `v1`/`v2`（旧版）：读取端**拒绝**。

**签名** = Ed25519 对「从 `magic` 起，到压缩 body 末尾为止」的全部字节做签名；
即**整个文件去掉末尾 64 字节签名**。验签用文件内嵌公钥，**先验签再解压**。

---

## 2. body 布局

> 本节（§2）中以下 section 描述的是 **解压后的 body**。编码时先按本节序列化为字节，再用 raw DEFLATE 压缩。

按顺序写入以下 section：

```
loop                         1 byte（0/1）
texture 表                   贴图名与 PNG 字节
particles                    独立粒子（不含派生粒子）
groups                       组（成员引用粒子索引）
groupUV                      组级 UV（引用组索引）
functions                    函数对象定义
cameras                      摄像机对象（v6）
texts                        文字对象（v15）
audios                       音频资产（v16）
tracks                       分量级轨道
```

### 2.1 texture 表

```
count                       varint
count × {
  nameLen                   varint
  name                      nameLen 字节 UTF-8
  pngLen                    varint
  png                       pngLen 字节 PNG 图像
}
```

贴图名是唯一的字符串来源；后续 UV 通过**贴图索引**（0-based）引用。

### 2.2 particles

```
count                       varint
count × {
  color                     4 bytes：R,G,B,A（0..255）
  scale                     3 × float32：[sx,sy,sz]（粒子仅 X/Y 有效，z 恒为 1）
  flags                     1 byte：bit0=glow, bit1=hasUV, bit2=hasEnt, bit3=hasFiniteLife, bit4=非广告牌(v17), bit5=自转空间world(v17)
  lightLevel                1 byte：0..15
  pos                       3 × float32：[x,y,z]
  vel                       3 × float32：[vx,vy,vz]
  st                        varint：入场时间（毫秒）
  [life]                    varint：仅 flags.hasFiniteLife 时存在；>=0（毫秒）
  [ent]                     仅 flags.hasEnt 时存在：见 §3.2
  [uv]                      仅 flags.hasUV 时存在：见 §3.1
  renderOptions             v19 起存在，见下节
}
```

外观字段用一个标志字节。bit0 表示速度对齐，带一个 float32 拉丝强度（0–10）。
bit1 带一个 float32 贴近方块淡出距离（0–4 格）。bit2 带一个 u8 丝带长度（0–32 刻）。
v20 的 bit3 带一个 u8 截面边数（3–12），为 0 或未声明时使用平面丝带。
各可选字段按位号递增写入，所有位为 0 时使用默认外观。v18 无此字段。

v21 的 bit4（`0x10`）在上述字段之后增加一个拖尾样式标志字节。样式字段按下表自上而下写入，浮点数均为有限值。

| 样式位 | 数据 | 范围与缺省值 |
|---|---|---|
| bit0 | `lingerTicks`，varint | 粒子消失后保留拖尾的时间，0–200 刻，缺省 0 |
| bit1 | `tailWidth`，float32 | 尾端宽度倍率，0–8，缺省 0 |
| bit2 | `headWidth`，float32 | 头端宽度倍率，0–8，缺省 1 |
| bit3 | `tailColor`，4 × float32 | RGBA 分量各为 0–1，缺省随粒子色渐隐至透明 |
| bit4 | `headColor`，4 × float32 | RGBA 分量各为 0–1，缺省使用粒子颜色 |

写入端只在 `trailTicks > 0` 且有自定义样式时设置外观 bit4。关闭拖尾时，工程可保留原样式以便重新开启。
写入颜色位即表示明确指定 RGBA，`[0,0,0,0]` 同样有效。样式标志为零使用默认样式。
v19、v20、v21 支持的外观位掩码分别为 `0x07`、`0x0f`、`0x1f`；v21 的样式位掩码是 `0x1f`。读取端拒绝未知标志位、截断字段和越界数值。

v23 的外观掩码为 `0x7f`。bit5（`0x20`）依次写入五个 float32。它们是深度淡出（0–16 格）、折射（0–32 像素）、色散（0–1）、折射染色（0–1）和泛光发光强度（0–8）。
bit6（`0x40`）带一个长度不超过 256 字符的模型资源 ID，例如 `example:models/surface.obj`。资源包需要在游戏内提供对应的 OBJ，动画只保存引用。场景材质和模型在游戏内预览。

v24 的外观掩码为 `0xff`。bit7（`0x80`）在模型字段之后写入拖尾几何，要求 `trailTicks > 0`，可与 bit4 分开使用。依次写入下列字段。

| 字段 | 类型 | 限制 |
|---|---|---|
| 几何标志 | u8 | bit0 隐藏粒子本体，bit1 有自定义截面，bit2 闭合。仅有截面时可设闭合位，其余位须为零 |
| 扭转角 | float32 | −3600 至 3600 度 |
| 最大弧长 | float32 | 非负，单位为格，0 表示不限 |
| 点数（仅 bit1） | u8 | 开放截面 2–16，闭合截面 3–16 |
| 截面坐标（仅 bit1） | 每点两个 float32 | 依次为 x、y，单位为半宽，范围 −4 至 4 |

所有浮点值须有限。相邻点写为 float32 后不可重合，闭合时末点和首点也须不同。截面覆盖规则边数，未指定自定义截面时沿用原来的丝带或管状拖尾。

### 2.3 groups

```
count                       varint
count × {
  flags                     1 byte：bit0=spinLocal, bit1=rotLocal
  memberCount               varint
  memberCount × particleIdx varint：粒子索引（0-based，指向 particles）
}
```

组名不存储；解码时按顺序合成为 `g0, g1, …`。

### 2.4 groupUV

```
count                       varint
count × {
  groupIdx                  varint：组索引
  uv                        UV 对象（§3.1）
}
```

### 2.5 functions

```
count                       varint
count × {
  center                    3 × float32：[x,y,z]
  sourceLen                 varint
  source                    sourceLen 字节 UTF-8（完整脚本源码：func setup/tick/process + 自定义函数）
  seed                      varint：随机种子（0 至 2147483647，超出范围时导出报错）
  duration                  varint：时长（毫秒）
  st                        varint：入场时间（毫秒）
  flags                     1 byte：bit0=hasEnt, bit1=hasUV, bit2=fastMath, bit3=hasFuncs（v12 起 `funcs` 已并入 `source`，该位不再有实际数据）, bit4=spinLocal, bit5=rotLocal, bit6=frameSync, bit7=blend additive（1=加法混合；复用空闲位，不升版本号）
  [ent]                     仅 flags.hasEnt 时存在：见 §3.2
  [uv]                      仅 flags.hasUV 时存在：见 §3.1
  varCount                  varint
  varCount × {
    nameLen                 varint
    name                    nameLen 字节 UTF-8
    base                    float32：数值基值
    kfCount                 varint
    kfCount × keyframe      关键帧（§3.3）
  }
}
```

函数对象 id 不存储；解码时按顺序合成为 `fx0, fx1, …`。派生粒子由脚本在运行期 spawn（v11 spawn 模型）。

> 函数对象脚本语法见 `docs/script-lang-spec.md`；变量使用**数值基值 + 关键帧**模型。

v19 在每个函数对象的变量表之后写同一组 `renderOptions`，由该对象生成的粒子继承。

### 2.6 cameras

```
count                       varint
count × {
  idLen                     varint
  id                        idLen 字节 UTF-8（编辑器用户可见 id，如 "cam1"）
  nameLen                   varint
  name                      nameLen 字节 UTF-8（编辑器用户可见名称）
  pos                       3 × float32：[x,y,z]（世界坐标）
  target                    3 × float32：[x,y,z]（看向目标点，世界坐标；v7 起替代 rot）
  roll                      float32：翻滚角（度，绕视线方向，静态基础值；v7 起）
  fov                       float32：视场角（度）
  flags                     1 byte：bit0=rotLocal（v8 起；0=世界空间，1=局部空间）
}
```

摄像机的位置/目标/FOV/旋转关键帧走 §2.9 tracks（轨道 id 为 `c:<id>`，pr 为
`pos.x`/`target.y`/`rot.z`/`fov` 等；`roll` 无轨道）。播放端**不自动改变玩家相机**，
仅按 id 查询姿态数据（见 §6 运行时合成 id）。
姿态 = `lookAt(pos, target)`（up=(0,1,0)）+ 绕视线方向翻滚 `roll`；
「旋转」= 摄像机位置绕 `target` 公转：世界空间绕世界 X/Y/Z 轴依次旋转；
局部空间以 `lookAt+roll` 自身朝向为局部坐标系做 intrinsic XYZ 旋转
（等价 M = M_look · M_localOrbit · M_lookᵀ，与粒子「局部公转跟随自转姿态」同构）。

### 2.7 texts（v15）

```
count                       varint
count × {
  idLen                     varint
  id                        idLen 字节 UTF-8（编辑器用户可见 id，如 "txt1"）
  nameLen                   varint
  name                      nameLen 字节 UTF-8（编辑器用户可见名称）
  textLen                   varint
  text                      textLen 字节 UTF-8（文本内容，可含换行）
  fontLen                   varint
  font                      fontLen 字节 UTF-8（CSS font-family）
  fontSize                  varint：字号（光栅化像素；1..256）
  weightLen                 varint
  weight                    weightLen 字节 UTF-8："normal" | "bold"
  color                     4 bytes：R,G,B,A（0..255，填充色）
  flags                     1 byte：bit0=italic, bit1=hasStroke, bit2=hasFiniteLife, bit3=自转空间world(v17), bit4=公转空间world(v17), bit5=非广告牌(v17)
  [strokeColor]             仅 flags.hasStroke 时存在：4 bytes R,G,B,A（0..255）
  [strokeWidth]             仅 flags.hasStroke 时存在：varint（1..32）
  align                     1 byte：0=left, 1=center, 2=right
  lineHeight                float32：行距（字号倍数）
  letterSpacing             float32：字间距（像素）
  st                        varint：入场时间（毫秒）
  [life]                    varint：仅 flags.hasFiniteLife 时存在；>=0（毫秒）
  charCount                 varint
  charCount × {
    index                   varint：字符在文本中的序号（从 0 起，不含换行）
    code                    varint：Unicode 码点
    pos                     3 × float32：[x,y,z]（字符盒中心世界坐标，生成时计算）
    size                    2 × float32：[w,h]（字符盒世界尺寸）
    particleCount           varint
    particleCount × particleIdx  varint：该字符覆盖的粒子索引（0-based，指向 particles）
  }
}
```

- 文字对象是**编辑器生成器的源记录**：粒子本体已在 `particles`/`groups`/`tracks` 中
  按普通粒子烘焙，播放器**不需要**光栅化；`texts` 仅供脚本经 `this.get(id)` 只读访问
  （`chars`/每字符 `particles` 列表等）。
- `particleIdx` 指向的粒子即该字符光栅化时生成的像素粒子；播放端据此还原
  「字符 → 粒子」映射。缺失的粒子索引（生成后被删除）编码时已跳过。

### 2.8 audios（v16；播放属性 v18）

```
count                       varint
count × {
  idLen                     varint
  id                        idLen 字节 UTF-8（编辑器用户可见 id，如 "aud1"）
  nameLen                   varint
  name                      nameLen 字节 UTF-8（this.get 的查找键）
  fmt                       1 byte：0=ogg, 1=wav
  st                        varint：时间轴起点（毫秒）
  durMs                     varint：内容时长（毫秒）
  vol                       float32：音量倍率（0..2，缺省 1）
  speed                     float32：倍速（0.25..4，缺省 1）
  pan                       float32：声像（-1 全左 .. 1 全右，缺省 0）
  fadeIn                    varint：开头淡入毫秒（缺省 0）
  fadeOut                   varint：结尾淡出毫秒（缺省 0）
  hopCount                  varint：特征 hop 数（≤ 2,000,000）
  bpm                       float32：整曲 BPM；0 = 测不出（播放端 a.bpm 即 0）
  beatOffsetMs              float32：首拍偏移毫秒（bpm 为 0 时无意义）
  onsetMax                  float32：onset 列归一化上限（= 该曲 onset 实测 max）
  beatCount                 varint
  beatCount × beatMs        varint：逐拍毫秒
  dataLen                   varint
  data                      dataLen 字节原始音频（OGG/WAV）
  [hopCount > 0 时：]
  rms                       hopCount × u16（小端）
  peak                      hopCount × u16（小端）
  centroid                  hopCount × u16（小端；0..65535 映射 0..22050Hz）
  onset                     hopCount × u8（0..255 映射 0..onsetMax；谱通量，见下）
  rolloff                   hopCount × u8（0..255 映射 0..22050Hz）
  bands                     hopCount × 16 × u8（对数频带平均幅度 0..1）
}
```

- 特征列为编辑器导入时烘焙的量化数据，与 `.pdraw` 的 base64 列、播放器
  `ScriptAudio.valueAt` 的插值公式逐位一致；hop 宽固定 512/44100 ≈ 11.61ms
  （`durMs ≈ hopCount × 11.61`）。
- `onset` 是**谱通量**：每个 hop 相对上一 hop，各频点**幅度谱**的正增长量之和（与 Meyda
  `spectralFlux` 同公式；只累计增长，能量掉下去不算）。量纲**不是** 0..1，逐曲实测：
  流行乐 p50 ≈ 0.19 / p90 ≈ 0.36 / p99 ≈ 0.78 / max ≈ 1.61；器乐曲 p50 ≈ 0.05 / p90 ≈ 0.13 /
  p99 ≈ 0.48 / max ≈ 1.21（逐曲差一倍以上，别照抄常数）；稳态纯音 < 0.001，
  白噪声 ≈ 0.17～0.27，单次打击 0.6 以上。`onsetMax` 就是该曲实测 max，
  播放端按它反算（`ScriptAudio` 只用列里的字节与 `onsetMax`，不关心量纲，所以**无需变动**）。
  旧版曾把时域帧当谱喂进同一公式（波形整流差分，量纲 0..118 左右），该标定已作废。
- 原始音频供游戏内播放（`AudioStreamPlayer`：STB Vorbis / 手写 WAV 解码 + OpenAL
  队列流式）；脚本 `this.get(id)` 只读访问特征（`loud/peak/band(i)/onset/centroid/rolloff/
  playing/progress/length/st/bpm/beats`）。
- **播放属性（v18）语义，两端必须一致**（编辑器 `src/objects/audio-props.js` 是权威公式）：
  - 内容本地毫秒 `local = (动画时间 t − st) × speed`；`speed` 同样作用于播放速率
    （Web Audio `playbackRate` / OpenAL `AL_PITCH`，变调也变速）。
  - 在区间内 = `0 ≤ local < durMs`；脚本读到的内容位置 = `clamp(local, 0, durMs)`
    （`a.progress`、`a.loud` 等特征查表都用它）。
  - 增益 `= clamp(vol,0,2) × 包络`，包络 `= min(1, local/fadeIn) × min(1, (durMs−local)/fadeOut)`
    （对应项为 0 时按 1 处理），再 clamp 到 `[0,1]`。
  - 这 5 个属性都可以打关键帧：轨道 `pr` 为 26..30、属主是本音频对象（kind=5），
    set 模式；没有轨道/没有关键帧时用上面的基础值。
- 音频 asset 解码失败（不支持声道数/位深）时该资产不出声，脚本读特征不受影响。

### 2.9 tracks

```
count                       varint
count × {
  pr                        1 byte：分量枚举（§4）
  mode                      1 byte：0=set, 1=op
  idCount                   varint
  idCount × idRef           引用（§5）
  kfCount                   varint
  kfCount × keyframe        关键帧（§3.3）
}
```

---

## 3. 子结构

### 3.1 UV 对象

```
textureIdx                 varint：贴图索引（0-based，指向 texture 表）
mode                       1 byte：0=static, 1=fill, 2=animated
texSize                    2 × varint：[w,h]（像素）
uvStart                    2 × varint：[x,y]（像素）
uvSize                     2 × varint：[w,h]（像素）
uvStep                     2 × varint：[x,y]（像素）
fps                        float32
maxFrame                   varint：1=自动，>1=上限
loop                       1 byte：0/1
exprFlags                  1 byte（v10 起）：
                             bit0=uvStartExpr[0], bit1=uvStartExpr[1],
                             bit2=uvSizeExpr[0],  bit3=uvSizeExpr[1],
                             bit4=uvStepExpr[0],  bit5=uvStepExpr[1],
                             bit6=fpsExpr,         bit7=maxFrameExpr
exprStrings                按 exprFlags 置位顺序写入对应表达式（各为 str：len varint + UTF-8）
```

表达式为 script-lang 裸表达式（如 `this.index % 4`），`this` 为粒子信息；求值错误时回退到对应数值字段。

### 3.2 ent（入场过渡）

```
presetLen                  varint
preset                     presetLen 字节 UTF-8（当前实现 "fade"；未知值保留，播放端按词表分派）
d                          varint：过渡时长（毫秒）
```

### 3.3 keyframe

```
timeMs                     varint：关键帧时刻（毫秒）
value                      float32
easing                     缓动编码（§3.4）
```

每条轨道或函数变量最多 262144 帧。时刻是全局毫秒，须单调不减，最大值 2147483647。脚本层变量在工程内用效果块局部毫秒编辑，写入此段时加上块的起点。旧函数对象导入时将原全局时刻换算为局部时刻，早于入场的关键帧可具有负局部时刻。

### 3.4 easing

```
tag                        1 byte：
                             0 → presetIdx varint（0..13，见 .pdraw 文档 §8）
                             1 → custom：4 × float32 [cx1,cy1,cx2,cy2]
                             2 → none（无缓动 / 阶跃）：无附加数据
```

自定义贝塞尔的四个控制值须为有限浮点数。两个 X 坐标在 [0, 1] 内，Y 坐标允许超出以表达回弹。脚本层变量缺省使用线性缓动，普通轨道缺省使用 EASE_IN_OUT。

---

## 4. `pr` 分量枚举

| 值 | pr | 值 | pr | 值 | pr |
|---|---|---|---|---|---|
| 0 | pos.x | 8 | col.b | 16 | spin.x |
| 1 | pos.y | 9 | col.a | 17 | spin.y |
| 2 | pos.z | 10 | scl.x | 18 | spin.z |
| 3 | vel.x | 11 | scl.y | 19 | center.x |
| 4 | vel.y | 12 | scl.z | 20 | center.y |
| 5 | vel.z | 13 | rot.x | 21 | center.z |
| 6 | col.r | 14 | rot.y | 22 | fov |
| 7 | col.g | 15 | rot.z | 23 | target.x |
| 24 | target.y | 25 | target.z | 26 | vol (v18) |
| 27 | speed (v18) | 28 | pan (v18) | 29 | fadeIn (v18) |
| 30 | fadeOut (v18) | | | | |

---

## 5. 轨道 id 引用

```
kind                        1 byte：0=粒子, 1=组, 2=函数对象, 3=摄像机, 4=文字对象(v17), 5=音频对象(v18)
index                       varint：对应数组的 0-based 索引
```

解码合成规则：

| kind | 合成字符串 |
|---|---|
| 0 | `p<index>` |
| 1 | `g:g<index>` |
| 2 | `f:fx<index>` |
| 3 | `c:<cameras[index].id>` |
| 4 | `t:<texts[index].id>` |
| 5 | `a:<audios[index].id>` |

---

## 6. 解码合成 id（模组运行时）

- 粒子：`p0, p1, …`（按 particles 数组顺序）。
- 组：`g0, g1, …`。
- 函数对象：`fx0, fx1, …`。
- 派生粒子：`fx<函数索引>:p<序号>`。
- 摄像机：`<cameras[index].id>`（保留编辑器用户可见 id，如 `cam1`）；其轨道 id 为 `c:<id>`。
- 文字对象：`t:<texts[index].id>`（kind=4，v17）。
- 音频对象：`a:<audios[index].id>`（kind=5，v18）；其播放属性轨道 pr 为 26..30。

这些合成 id 与模组现有字符串运行时模型无缝衔接；编辑期用户可见命名
（`粒子0`/`组A` 等）与播放无关，故不进入 `.pdrawc`（摄像机 id 除外，播放端按 id 查询姿态需要它）。

---

## 7. 版本与拒绝语义

v18–v21 含函数对象或 UV 公式时拒绝播放。请在工程中迁移脚本并重新导出 v24，见 [工程迁移](pdraw-format.md#1-版本)。

- 魔数不是 `PDC1`、版本低于 18、或数据截断/越界 → **拒绝**（段布局在 v15..v18 多次追加，
  解码器只认当前布局，低于 18 的包不再尝试解读）。
- 版本高于 24：编辑器解码端照读已知段、忽略尾部未知段（返回里标记 newer）；
  播放端拒绝超出 18–24 范围的版本（见 `docs/work/formats.md`）。
- 签名验证失败 → **拒绝播放**。
- raw DEFLATE 解压失败 → **拒绝**。
- 未知 `pr` 枚举、未知 UV mode、未知 easing tag 等 → 视为损坏数据拒绝。
