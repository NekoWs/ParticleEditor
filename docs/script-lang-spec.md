# 函数对象脚本语言规范

本规范是编辑器（particle-editor，JavaScript）与播放器（ParticleDrawing，Kotlin）共同遵守的唯一语言语义来源。内建函数按包组织（vec / color / math / noise / ease / collection / debug），全部默认可见，无 import 语法。

## 1. 生命周期与数据模型

每个函数对象 `fx` 包含一段完整脚本源码与一个种子：

- `fx.source`：完整源码（顶层 `func` 定义；`setup`/`tick`/`process` 为保留入口函数）。
- `fx.seed`：整数，默认 `0`。未显式传种子的随机/噪声函数用它。
- 顶层允许 `func` 定义与 `let`/`const` 全局声明（含对象解构声明）；`setup`/`tick`/`process` 为保留函数名，自定义函数不可使用。
- 顶层初始化按源码顺序、每次重建运行时先于 setup 执行一次；引用靠后声明的全局名报错（TDZ）。顶层不能用 `this`。

帧调度（`evaluateFxFrame`）：`T < st` 只保证 setup 已执行；超过 `duration` 不再跑 tick/process。正常帧先按经过毫秒连续递减粒子寿命，再补跑 `(cursorMs, T]` 内每个 50ms 边界的 `tick()`（边界为绝对毫秒的 50 倍数且 ≥ `fx.st`），最后跑一次 `process()`。向后 seek 重建运行时（清空粒子、重跑 setup）。

编辑器保存 `.pdraw v21`，兼读 `.pdraw v20`，并导出 `.pdrawc v24`。动画源码和 UV 公式共用本文语法。

## 2. `this` 上下文

`setup`/`tick`/`process` 内 `this` 提供只读字段（时间单位均为毫秒）：

- `this.time`：对象本地时间 = 绝对播放毫秒 − `fx.st`；`setup()` 中为 `0`，范围 0..`this.duration`。
- `this.duration`：函数对象自身时长 `fx.duration`；`fx.duration ≤ 0`（无上限）时回退为整个动画总长 `maxMs`。
- `this.animTime`：整个动画的全局播放毫秒（绝对时间轴位置）。
- `this.delta`：距**上一次执行 `process`/`tick`** 的毫秒数；首次执行前为 `0`。
  上限 100ms（卡顿或跳帧时按 100ms 算，避免物理积分被一帧甩飞）。
  速度积分、重力、阻尼这类按帧累积的写法用它，**不要用 `this.time` 当帧间隔**。
- `this.particles`：当前函数对象的粒子列表（`particleList`，可 `for...of`、`[i]` 下标、`.size` 或 `.size()`——两种写法等价）。
- `this.spawn(config)`：创建并返回一个新 `particle`，立即加入列表（§3）。
- `this.get(资产名)`：按名称取工程级资产句柄（**文字对象**返回 `text`、**音频资产**返回 `audio`，均见 §4）。
  资产不存在或名称不是字符串时抛错；句柄只读，不含在 UV 单行表达式中（expr 阶段无此方法）。

`fx.vars` 中的外部变量按变量名只读注入（§11）。

`this` 本身不是值；单独使用 `this` 抛错。

### 视图变换（`this.viewScale` / `this.viewOffset`）

函数对象级的**可写**成员，用来表达「整条迹线的一次全局变换」（自动量程的显示增益、AC 耦合的直流偏移
这类），是 **per-object uniform**，怎么变都不需要逐粒子重写：

- `this.viewScale`：num，默认 `1`。作用于**该函数对象的派生粒子**：`pos' = pos × viewScale + viewOffset`，
  且四边形**尺寸也乘 `viewScale`**（均匀缩放，X/Y 同比，不是只缩位置）。
- `this.viewOffset`：vec2（z 记 0）或 vec3，默认 `0`。只加到位置上。
- 坐标系与 `p.pos` 同一套（对象本地坐标）：脚本负责写「归一化几何」，视图变换负责把它放到屏上。
  变换套在**本地链路最前**：`pos_local' = p.pos × viewScale + viewOffset`，之后才走
  center → 组缩放 → 自转 → pos op → 公转 → 组 op。**所以对象有自转/公转时 `viewOffset` 会被一起带着转**
  （有意语义，不是 bug）：它和 `p.pos` 同一套坐标，脚本只是换个写法写位置，下游一视同仁。
- 读回拿到自己设的值；`apply { ... }` 块里这两个名字**仍指函数对象**（不会落进接收者粒子的自定义字段）；
  UV 单行表达式阶段不暴露它们（与 §4 的 expr 上下文一致）。
- **线宽补偿**：渲染端尺寸会被 `viewScale` 放大，所以想让屏上线宽恒为 `lineW`，脚本写宽度时必须除以它
  （`宽度因子 = lineW / viewScale / 0.2`）。不除就会出现「调大 viewScale 线也跟着变粗」。
  长度同理：段长按归一化单位写，上屏自动跟着 `viewScale` 走（那是要的）。
- 默认 `viewScale = 1` / `viewOffset = 0` 时行为与没有它们完全一致；这是**脚本运行期状态**，
  不进 `.pdraw` / `.pdrawc`（文件里没有它的位置）。
- **播放端必须实现同一套**：在逐 tick 更新里对派生粒子套同样的位置与尺寸变换（见 `docs/work/formats.md`
  的两端一致性约定）。

## 3. particle 类型

`this.spawn()` 返回 `particle` 句柄：

- 可写内建：`pos`(vec3)、`color`(color)、`velocity`(vec3)、`scale`(num | vec2 | vec3)、`glow`(bool)、`light`(0..15)、`lightShape`(array)、`lightIntensity`(num)、`life`(num)、
  `rotation`(vec3，自转 XYZ 度，默认 `[0,0,0]`)、`billboard`(bool，默认 `true`)、`spinSpace`(`'local'` | `'world'`，默认 `'local'`)。
- `billboard === true` 时粒子四边形始终朝向相机，`rotation` 被忽略；`billboard === false` 时四边形静止朝世界 +Z，再按 `rotation`（`spinSpace` 空间）旋转。
- `scale` 是四边形**按轴**的世界尺寸因子：世界尺寸 = `scale[i] × 0.2`（编辑器与播放端同一常量）。写法与读法：
  - 写 `num`：三轴同值（X/Y 取它，Z 记 1），读回来仍是 `num`；旧脚本的 `p.scale = 2`、`p.scale = p.scale + 0.1` 照旧。
  - 写 `vec2(l, w)` 或 `[l, w]`：长度 = `l`（四边形 X 轴）、宽度 = `w`（Y 轴），Z 记 1。
  - 写 `vec3(l, w, t)` 或 `[l, w, t]`：三轴分别给。
  - 向量写法读 `p.scale` 得到 `vec3`（与 `p.pos` 一样是拷贝），可 `p.scale.x = ...` 改分量再写回。
  - 其他写法（`vec4`、长度不是 2/3 的数组、字符串）报错，不静默取默认值。
- 定向线段画法（示波器迹线就是这么画的）：`billboard = false` + `rotation = [0, 0, θ]` + `scale = vec2(段长, 线宽)`，
  得到一条绕 +Z 转了 θ 的细长矩形，也就是一段等宽线段。
- 只读：`index`（本函数对象内单调递增的 spawn 序号，不复用）。
- 任意自定义字段：`p.foo = value` 即存即取；未设置的字段读 `undefined`。
- 分量别名（`x/y/z/w/r/g/b/a/alpha`）对向量与 color 有效（`alpha` 是 `a` 的别名）；写在 `particle` 上时按自定义字段存取（`p.a = 1` 写入自定义字段 `a`）。颜色/位置分量须写 `p.color.a`、`p.color.alpha`、`p.pos.x` 等。
- `p.color` 读取返回 color；写入接受 color、vec3、vec4、`[r,g,b]`、`[r,g,b,a]`，分量钳制到 0..1。
- 方法：`p.kill()` 立即从列表移除。
- 读取 `p.pos`/`p.color`/`p.velocity` 得到新值（拷贝）；改分量须写 `p.pos.x = ...` 或整体写回，先把字段存进局部变量再改分量不会写回粒子。

### this.spawn(config)

`this.spawn()` 无参生成默认粒子；`this.spawn(config)` 接受一个对象字面量，字段与校验：

| 字段 | 类型 | 默认 |
| --- | --- | --- |
| `pos` | vec3 或 `[x,y,z]` | `[0,0,0]` |
| `color` | color / vec3 / vec4 / `[r,g,b]` / `[r,g,b,a]` | `[1,1,1,1]` |
| `velocity` | vec3 或 `[vx,vy,vz]` | `[0,0,0]` |
| `scale` | num（三轴同值）/ vec2 / vec3 / `[l,w]` / `[l,w,t]` | `1` |
| `glow` | bool 或 num（>0.5 为真） | `false` |
| `light` | num（取整并钳制 0..15） | `0` |
| `lightShape` | `[range, outer, inner, edge, yaw, pitch, falloff]` | `[]` |
| `lightIntensity` | 非负有限数，光强乘数 | `1` |
| `life` | num（取整，负值视为 -1 无限） | `-1` |
| `uv` | vec2 或 `[u,v]`，写入自定义字段 `p.uv` | 无 |

射灯设置也可写到已生成的句柄，例如 `p.lightShape = [16, 35, 20, 1, 0, -90, "smooth"]`。
自定义点光或射灯时，设 `light > 0` 可向外照明，`glow` 控制粒子本身全亮。
半径单位为格（0 用客户端默认值，最大 64）；内外锥为半角，外锥 0 表示点光，内锥 0 使用外锥的 60%。
边缘锐度至少为 1，内外锥相等为硬边。偏航 0 朝 +Z，俯仰 -90 朝下。
衰减可选 `constant`、`linear`、`smooth`、`inverse`、`inverse_square`；用 `[]` 恢复原有点光行为。
在 `process` 中修改 `p.lightIntensity` 可连续调光。编辑器预览执行同样的字段读写，地形受光在游戏中查看。

config 必须是对象；未知字段报错。

### p.apply { ... }

`p.apply { ... }` 以接收者 lambda 执行块：块内 `this` 指向该粒子，裸名优先解析为粒子字段（粒子无该字段时回退外层作用域），返回该粒子。裸名写入针对已存在的粒子字段（内建或已设置的自定义字段）；给粒子新增自定义字段用 `this.foo = ...`。

```js
p.apply {
  pos = vec(1, 2, 3)
  scale = 2
}
```

### 寿命

- `p.life` 为剩余毫秒数，`-1` 无限；默认 `-1`。
- 每帧按真实经过毫秒递减已入场（`time > max(spawnMs, fx.st)`）且 `life >= 0` 的粒子；剩余寿命 ≤ 经过毫秒时立即移除。
- setup 中 spawn 的粒子从 `fx.st` 开始倒计时；tick/process 中 spawn 的粒子从 spawn 时刻开始倒计时。
- `p.kill()` 立即移除（不等到帧结束）。

## 4. 值类型

`num`、`bool`、`string`、`vec2/3/4`、`mat3/4`、`color`、`array`、`obj`、`func`、`lambda`、`particle`、`particleList`、`text`、`textChar`、`audio`、`undefined`。

- `let x;` 初始为 `undefined`；`undefined` 为假值，可 `x == undefined` 判断；参与算术/比较等运算报错。
- 没有 `null`；未声明变量、越界访问、类型错误均抛错。
- vec/mat/color 是值类型：分量赋值（`v.x = ...`）产生新值写回目标，不共享可变对象。

### lambda

- 语法：`{ body }`、`{ p1 -> body }`、`{ p1, p2 -> body }`。
- 无参 lambda 绑定隐式参数 `it`（唯一实参）；0 实参调用时访问 `it` 抛错，≥2 实参抛错。
- 显式参数列表按位置绑定，缺参为 `undefined`。
- 捕获定义处作用域链（按引用），可读写外层变量。
- 体值 = 最后一条表达式语句的值；`return expr` 立即返回；无表达式语句时返回 `undefined`。
- 尾随 lambda：`f(args) { λ }` 等价于 `f(args, λ)`（λ 追加为最后一个实参），方法调用同理。
- lambda 与 func 都可作为值传入/返回（可调用）。

### obj（JSON 对象）

- 字面量 `{ key: value, ... }`，key 为标识符或字符串，value 为任意表达式，可嵌套。
- 可变；读 `o.k` 或 `o["k"]`，写 `o.k = v` 或 `o["k"] = v`（下标键须为字符串）。
- 缺失键读 `undefined`；对象无方法。

### color

- `color(r, g, b, a)`，分量 0..1。
- 分量 `.r/.g/.b/.a` 与别名 `.x/.y/.z/.w`、`.alpha`；分量写入返回新 color 并钳制 0..1。
- 与 vec4 是不同类型：粒子颜色字段写入时两者都接受（§3）。手动转换用 `vec4(c.r, c.g, c.b, c.a)` 与 `color(v.x, v.y, v.z, v.w)`；HSV 往返用 `c.toHSV()` / `c.toRGB()`（§8）。

### text / textChar（文字对象句柄，只读）

`this.get("名称")` 返回 `text` 句柄，对应工程里的文字对象（`docs/pdraw-format.md` §5.2）。全部只读：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `t.name` | string | 对象名称（this.get 的查找键） |
| `t.text` | string | 文本内容（可含换行） |
| `t.st` | num | 入场时间（毫秒） |
| `t.life` | num | 寿命（毫秒；-1 = 无限） |
| `t.chars` | array | 字符句柄数组（按文本顺序，不含换行） |

`t.chars` 元素为 `textChar` 句柄：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `c.index` | num | 字符序号（0 起） |
| `c.code` | num | Unicode 码点 |
| `c.pos` | vec3 | 字符盒中心世界坐标（生成时计算） |
| `c.size` | vec2 | 字符盒世界尺寸 [w,h] |
| `c.particles` | array | 该字符覆盖的粒子 id 字符串数组（可为空，如空白字符） |

```js
let t = this.get("标题")
for (const c of t.chars) {
  print(c.index, c.code, c.pos, c.size, c.particles.size())
}
```

句柄与 `particle` 不同：所有字段只读，无方法；写字段抛错。文字对象本身的粒子是普通粒子
（有轨道），不经脚本读写。`print` 显示为 `text(名称)` / `char(序号)`。

### audio（音频对象句柄，只读）

`this.get("名称")` 返回 `audio` 句柄，对应工程里的音频对象（`docs/pdraw-format.md` §5.3）。
随时间变化的字段按**当前帧时刻**查表 + 线性插值（特征表 hop 宽 512/44100 ≈ 11.61ms），
编辑器与播放器用同一量化与插值公式（`audioValueAt` / `ScriptAudio.valueAt`），结果逐位一致。
音频对象自己的播放属性（音量/倍速/声像/淡入淡出）可在编辑器里打关键帧；**倍速**参与时间映射：
内容位置 = `(全局毫秒 − st) × 倍速`，所以 `a.progress` 与随时间的特征读数都按它取
（公式见 `src/objects/audio-props.js`，播放端同一条）。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `a.name` | string | 对象名称（this.get 的查找键） |
| `a.st` | num | 时间轴起点（毫秒） |
| `a.length` | num | 时长（毫秒） |
| `a.progress` | num | 当前内容位置（毫秒，= clamp((当前全局毫秒 − st) × 倍速, 0, length)） |
| `a.playing` | bool | 是否正在播放（编辑器 = 播放/scrub 且播放头在区间内；播放器 = 播放头在区间内） |
| `a.loud` | num | 响度（RMS，0..1 量级） |
| `a.peak` | num | 峰值幅度（0..1） |
| `a.onset` | num | 谱通量（相对上一 hop 的幅度谱正增长量之和；逐曲按实测 max 归一，典型 p50 ≈ 0.19 / p99 ≈ 0.78 / max ≈ 1.6，**不是 0..1**） |
| `a.centroid` | num | 频谱质心（Hz） |
| `a.rolloff` | num | 频谱滚降点（Hz，99% 能量） |
| `a.bpm` | num | 整曲 BPM；0 = 测不出（静音/没有拍点的素材，界面显示「未知」） |
| `a.beats` | array | 逐拍毫秒事件表（BPM 网格 + 首拍偏移；测不出时是空表） |
| `a.band(i)` | 方法 | 第 i 个对数频带（0..15，带内平均幅度 0..1） |
| `a.sampleRate` | num | 采样级 PCM 的采样率（未就绪为 0） |
| `a.channels` | num | 声道数（1 = 单声道；未就绪为 0） |
| `a.waveReady` | bool | 采样级 PCM 是否已就绪（导入分析或载入/播放解码之后为 true） |
| `a.sampleAt(ms[, ch])` | 方法 | 第 `ch` 声道在该时刻的**真实采样值**（-1..1，线性插值；`ch` 缺省 0 = 左/单声道；越界或未就绪回 0） |
| `a.peakAt(ms, windowMs[, ch])` | 方法 | 第 `ch` 声道在窗口 `[ms, ms+windowMs)` 内 `\|sample\|` 最大值（画真实波形的包络用） |

`a.sampleAt` / `a.peakAt` 读的是运行期解码出来的**多声道** PCM：**采样数据不进工程文件**（工程里只有
原始音频字节，导入时与载入/首次播放解码时各注册一份逐声道 PCM），所以这两个方法是「跑的时候真正读
采样」，逐采样精确且左右声道分开；`ms` 用资产本地毫秒（与 `a.progress` 同坐标），`ch` 是声道号
（0 = 左/单声道，1 = 右……），给了非法声道会显式报错。未就绪时回 0（等同静音），不会报错——脚本可以
先用 `a.waveReady` / `a.channels` 判断。播放端（Kotlin）必须实现同样这几个成员（它本来就解码嵌入的
音频字节用于播放，逐声道 PCM 取同一份即可）。

```js
let a = this.get("bgm")
for (const p of this.particles) {
  p.scale = 1 + a.loud * 2              // 随响度跳动
  p.color.a = clamp(a.band(0) * 4, 0, 1) // 低频带驱动透明度
  p.pos.y = a.sampleAt(a.progress + p.i * 0.1)          // 逐采样读真实波形（左声道）
  p.pos.x = a.sampleAt(a.progress + p.i * 0.1, 1) * 2   // 右声道（立体声）
  p.pos.z = a.peakAt(a.progress, 20) * 4                // 20ms 窗口峰值
}
```

句柄只读：写字段抛错；`band(i)` 参数须为 0..15 整数。`print` 显示为 `audio(名称)`。

## 5. 词法

- 标识符：`[A-Za-z_][A-Za-z0-9_]*`。
- 数字：`123`、`1.5`、`.5`、`1e3`。
- 字符串字面量：`"..."`（转义 `\n` `\r` `\t` `\"` `\\`）。
- 注释：`//`、`/* */`。
- 关键字：`setup` `process` `tick` `func` `return` `if` `else` `while` `do` `for` `of` `const` `let` `undefined` `when` `break` `continue` `true` `false`。
- 运算符/箭头：`->`（lambda 参数箭头）。
- `static` 关键字已移除，可作普通标识符。

## 6. 语句

```text
let x = expr / let x;            // 块级局部；let x; 初始 undefined
const x = expr                   // 只读，必须带初始值
let a = 1, b = 2, c = 3          // 一条语句声明多个；const 同理，每个声明都必须带初始值
let { a, b } = expr              // 对象解构（同名取键；const { a, b } = expr 同理）
func setup() { ... }             // 对象级执行一次，无参数
func tick() { ... }              // 每 50ms 执行一次
func process() { ... }           // 每帧一次，无参数
func name(p1, p2, ...) { ... }   // 自定义函数，不可命名 setup/tick/process
return expr
if / else / while / do / for(init;cond;inc) / for (const|let|x of ...) / break / continue
when (x) { 1 -> stmt; 2 -> stmt; else -> stmt }   // 语句形式（§7）
[a, b] = expr                    // 数组/向量拆包赋值（数量须一致）
```

语句以 `;`、换行或 `}` 结尾，三者均可；`;` 仅用于同行写多条语句。多行表达式需把运算符写在行尾续行，或靠未闭合的括号续行；行首的运算符 / `(` / `[` 不续接上一行，而是开启新语句；行首的 `.` 会续接上一行的链式调用（方法链可多行）。三元 `?:` 例外，`?` 与 `:` 可置于行首续接上一行。

- 顶层（函数外）只允许 `let`/`const` 声明（含解构）与 `func` 定义；此处变量为全局，`let` 处处可写、`const` 只读。

**`return` 的语义（两端一致，改动编译器/解释器时不得偏离）**：

| 位置 | 行为 |
|---|---|
| `process` 顶层 | **合法**：结束这一帧的 process（后续语句不执行），下一帧照常跑 |
| 循环体内（`while`/`do`/`for`/`for-of`，任意深度） | **合法**：立刻退出所在函数（普通 return 语义） |
| 自定义函数 / `func` 体内 | 合法：返回值给调用处 |
| `setup` / `tick` 顶层 | **报错**（两端都当错误；这两个阶段没有"提前结束这一阶段"的语义） |

`break` / `continue` 只能出现在循环体内：循环外（含 `process` 顶层）在**解析阶段**报错，两端文案一致。`process` 内出现 `break`/`continue`（**包括循环体内**）会让编辑器侧不走字节码而回退 AST 解释（结果相同、性能较低）——`_vmUnsupported = true` 时对象树的变量列表会显示「未走字节码」。
- 赋值（`x = v`、`x += v`、`x++`）只能操作已声明变量；给未声明名赋值报错。`let`/`const` 块级作用域，同作用域重复声明报错，可遮蔽外层。
- C 风格 `for(init;cond;inc)` 中的两个 `;` 是分隔符，仍必填。`for (let i = 0; ...)` 声明块级局部变量；`for (i = 0; ...)` 的 `i` 须已声明。
- `for...of` 可迭代 `particleList` 与 `array`（迭代快照：循环内 spawn/kill 不影响本次迭代）；`const` 循环变量只读，`let` 与省略写法可写。
- 普通语句块内裸表达式语句必须是调用（call / method / 前/后置自增 / apply）；lambda 体内允许任意裸表达式语句，其值即块值。

## 7. 表达式与运算

### 优先级

从低到高：

1. 赋值 `=` `+=` `-=` `*=` `/=` `%=` `^=`（右结合）
2. 三元 `?:`
3. `||`
4. `&&`
5. `==` `!=`
6. `<` `<=` `>` `>=`
7. `+` `-`
8. `*` `/` `%`
9. 幂 `^`（右结合）
10. 一元 `-` `!` `++` `--`（前置）
11. 后缀 `()` `[]` `.` `++` `--`

一元负号高于幂：`-2^2` 按 `(-2)^2` 计算，拿不准就加括号。

**没有 `===` / `!==`**：相等判定只有 `==` / `!=`，写 `===` 会在解析阶段直接报
`unexpected token '='`（不是运行时错误，是语法错误）。判断「自定义字段有没有被赋值」用
`p.field == null`——它在字段不存在时成立，且不会踩到解析器。

### 运算

- 算术：num 的四则/取模/幂；`vec + vec`、`vec - vec`（同维）、`vec * num`、`vec * vec`（同维分量乘）、`vec / num`、`mat + mat`、`mat - mat`、`mat * mat`、`mat * vec`（`mat4 * vec3` 按仿射变换 w=1）、`mat * num`、`mat / num`；一元 `-` 对 num/vec/mat。
- 比较 `<` `<=` `>` `>=` 仅 num/bool；`==`/`!=` 精确比较（无容差），支持 num/bool/vec/mat/color/array，字符串不参与相等判定（两个字符串 `==` 也返回 false）。
- 逻辑 `&&` `||` 短路，返回操作数的值（num/bool）；`!` 要求 num/bool/undefined。
- 复合赋值 `a += b` 等价于 `a = a + b`（同样适用于向量/矩阵分量、粒子字段、数组下标等可赋值目标）。

### when

- 表达式形式：`when (subject) { label -> expr; else -> expr }`，值为命中 case 或 else 的表达式；必须含 else。
- 语句形式：`when (subject) { label -> stmt; else -> stmt }`，命中即执行该语句；无 fallthrough；无 else 且无命中则跳过。
- 匹配：case 标签为表达式，逐个求值并与 subject 比较；数值/向量/矩阵/颜色/数组按 1e-6 容差，bool/字符串精确比较。

```js
let c = when(x) { 0 -> color(1,0,0,1); 1 -> color(0,1,0,1); else -> color(1,1,1,1) }
```

### 方法链

变换与分量调整统一用链式方法调用，`.` 前可换行：

```js
vec(1, 0, 0).rotateZ(PI / 2).rotateX(PI / 2)
color(1, 0, 0, 1).red(0.25).alpha(0.5)
```

### vec 实例方法

全部返回新值，不改原值；参数须同维（`cross` 仅 vec3）：

- `v.normalize()`：归一化；零向量抛错。
- `v.dot(w)`
- `v.cross(w)`（仅 vec3）
- `v.len()`、`v.len2()`
- `v.dist(w)`
- `v.angleTo(w)`
- `v.project(w)`：投影到 w；w 为零向量抛错。
- `v.reflect(n)`：`v - 2*dot(v,n)*n`。
- `v.lerp(w, t)`
- `v.rotateX(a)` / `v.rotateY(a)` / `v.rotateZ(a)`：仅 vec3，绕轴旋转。
- `v.translate(...)`：按维数平移（vec2 两参、vec3 三参、vec4 四参）。
- `v.scale(s)` / `v.scale(w)`：标量或同维向量缩放。

全局 `length`、`distance` 与 `mix` 也接受向量，定义见 §8。

## 8. 内建函数

按包分组，默认全部可见：

兼容旧脚本，`polar`、`spherical`、`rgb`、`hsv`、`mix`、`hypot`、`length`、`distance`、`bezier`
仍可用作变量和参数名。裸名读取变量值，同名调用由内建函数处理。自定义 `func` 名不能与内建名相同。

### vec

- `vec2(x,y)`、`vec3(x,y,z)`、`vec4(x,y,z,w)`、`vec(x,y,z)`（等价 vec3）
- `polar(r,theta [, y])` 返回 `vec3(r*cos(theta), y, r*sin(theta))`，默认 `y=0`。
- `spherical(r,theta,elevation)` 返回 `vec3(r*cos(elevation)*cos(theta), r*sin(elevation), r*cos(elevation)*sin(theta))`。
  `theta` 是从 +X 朝 +Z 的方位角，`elevation` 是相对 XZ 平面朝 +Y 的仰角。两个构造函数的角度都用弧度。
- `mat3(r0,r1,r2)`：三个 vec3 行向量；`mat4(r0,r1,r2,r3)`：四个 vec4 行向量
- 矩阵乘法 `mat * mat`、`mat * vec`（§7）；旋转/平移/缩放用 vec 实例方法（§7）

### math

- `sin` `cos` `tan` `asin` `acos` `atan` `atan2(y,x)`
- `sqrt` `abs` `sign` `exp` `log` `ln`（`log` 与 `ln` 都是自然对数）
- `floor` `ceil` `round` `fract` `pow(x,y)` `min(a,b)` `max(a,b)`
- `step(edge,x)`、`smoothstep(e0,e1,x)`
- `mod(a,b)`（取模，结果非负）
- `clamp(x,lo,hi)`（x 可为向量，lo/hi 可为标量或同维向量）、`map_range`、`remap`（结果再钳制到输出范围）
- `int(v)`（截断取整，对向量/矩阵逐分量）、`float(v)`、`bool(v)`（非零为 true）
- `norm(a,b)` = `a / max(b-1, 1)`；a、b 为非负整数
- `hash(seed, salt)`：MurmurHash3 终结器，返回 [0,1)；seed/salt 为 32 位整数
- `hypot(x,y [, z])`：两个或三个数的平方和开根号。
- `length(v)`：vec2、vec3 或 vec4 的长度。`distance(a,b)`：两个同维向量间的距离。
- `mix(a,b,t)`：按 `a + (b-a)*t` 逐分量插值。`a`、`b` 同为数、同维向量或 color，结果保持类型。
- `bezier(p0,p1,p2,t)` 和 `bezier(p0,p1,p2,p3,t)`：二次和三次贝塞尔求值。控制点同为数或同维向量，结果保持类型。
  `mix` 和 `bezier` 的 `t` 为标量，可超出 0..1。
- `hypot`、`length`、`distance`、`mix`、`bezier`、`rgb`、`hsv` 支持 `math.` 前缀，例如 `math.length(v)`。

### noise

- `noise(x, y, z [, seed])`：3D Simplex，范围约 [-1, 1]；不传 seed 用 `fx.seed`
- `fbm(x, y, z, octaves [, seed])`：分形布朗运动，[-1, 1]；octaves ≥ 1
- `rand()`：对象级 PRNG 序列（同一工程每次播放一致）
- `rand(seed)`：确定性，`mulberry32(seed|0)` 的下一个值
- `random()`：非确定性（每次不同）

### ease

- `ease_linear(a,b,t)`、`ease_in_out(a,b,t)`、`ease_out_back(a,b,t)`、`ease_in_elastic(a,b,t)`（`a` 到 `b`，`t` 为 0..1 进度）

### collection

- `phases(t, { k: [a,b], ... })`：逐键计算 `smoothstep`，进度 `(t-a)/(b-a)` 钳制到 0..1，返回 obj
- `repeat(count, fn)`：count 截断为整数，按下标 i 调用 fn（0..count-1），返回 0
- `unique(arr)`（返回新数组）、`reverse(arr)`（原地并返回）、`sort(arr [, cmpFunc])`

### 编队形变

`morph(slots [, options])` 把当前脚本层的存活粒子分配到目标槽位并返回 `0`。
槽位为非空向量数组，`vec2` 的 Z 取 0，`vec4` 取前三分量。多余粒子留在原位，空槽保持空置。
在 `setup`、`tick` 或 `process` 发起形变。用 `tick` 或 `process` 发起时，在要切换目标的那一帧调用一次。
再次调用会从该时刻的粒子位置重新分配。后续新生粒子在下一次调用时参与分配。

| 选项 | 默认值与含义 |
| --- | --- |
| `ticks` | 40，基础时长，每刻 50ms |
| `stagger` | 0，错峰间隔总长度，较远的粒子先动 |
| `allocation` | `nearest` 按距离分配，也可选 `index` 按顺序或 `angle` 按 XZ 极角 |
| `path` | `straight`，也可选 `quadratic` 或 `cubic` |
| `easing` | `linear`，也可选 `in_quad`、`out_quad`、`in_out_quad`、`out_cubic`、`in_out_cubic`、`out_back` |
| `max_speed`、`max_accel` | 0 关闭；分别用格/刻、格/刻² 延长基础时长，速度另有单刻位移上限 |
| `wobble`、`strength`、`peaks` | 扰动模式默认 `none`，也可选 `bell`、`noise`、`vortex`，强度默认 0，峰数默认 1 |
| `eps` | 0.05，判定抵达槽位的容差，单位为格 |
| `loop` | 0，正数表示反向次数，-1 无限往返 |
| `keep_velocity` | `false`，设为 `true` 时抵达后沿末段方向继续移动 |
| `attributes` | 布尔兼容选项。脚本槽位只有位置 |

形变用动画时钟累计，每 50ms 求值一次，渲染帧在两次求值之间插值。`tick` 和 `process` 读到该时刻的形变位置。
形变只写 `p.pos`，保留脚本粒子的 `p.velocity` 字段。
最近邻分配在「粒子数 × 槽位数」超过 65536 时使用空间网格和局部交换。需要严格保持源点与目标点序号对应时选 `index`。

```js
func setup() {
  this.spawn({ pos: [-2, 0, 0] })
  this.spawn({ pos: [2, 0, 0] })
  morph([vec3(0, 2, -1), vec3(0, 2, 1)], { ticks: 20, easing: "in_out_quad" })
}
```

### color

- `color(r,g,b,a)`
- `rgb(r,g,b)` 返回 `vec3(r,g,b)`，保留各分量的原值。
- `hsv(h,s,v)` 返回 RGB `vec3`，色相每 1 圈循环，饱和度和明度钳制到 0..1。`rgb` 与 `hsv` 的结果可直接赋给 `p.color`。
- `c.toRGB()` → `{ r, g, b, a }`；`c.toHSV()` → `{ h, s, v }`
- 分量方法无参=读、带参=写（返回新 color，钳制 0..1）：`c.red()` / `c.red(v)`、`c.green()`、`c.blue()`、`c.alpha()`
- HSV 方法：`c.hue()` / `c.hue(h)`、`c.saturation()` / `c.saturation(s)`、`c.value()` / `c.value(v)`、`c.shift_hue(d)`（色相偏移并循环）

### debug

- `print(...)`：输出到脚本层控制台（代码块底部，可展开收起）；`assert(cond, "msg")`

## 9. 数组方法

`arr.push(v)`、`arr.insert(i, v)`、`arr.remove(i)`、`arr.slice([start [, end]])`、
`arr.size()`、`arr.find(v)`（返回下标或 -1）、`arr.includes(v)`、
`arr.sort([cmpFunc])`、`arr.unique()`、`arr.reverse()`。

`particleList` 只有 `.size`（属性，等同 `.size()`）、`for...of`、`[i]` 下标；数量只读，写它会报错。数组同理：`arr.size` 与 `arr.size()` 都认。

`find`/`includes`/`unique` 的相等判定按 1e-6 容差（数值/向量/矩阵/颜色分量）。

## 10. 常量

`PI`、`E`、`TAU`（2π）、`HALF_PI`、`QUARTER_PI`、`DEG2RAD`、`RAD2DEG`。`PI`/`E` 在词法层直接作为数值字面量。

## 11. 外部变量（fx.vars）

函数对象可声明外部变量，按变量名只读注入脚本（num 类型，含 `base` 基础值与 `kf` 关键帧列表）。脚本直接按变量名使用，不要用 `fx.vars.xxx` 访问。

## 12. 确定性与性能建议

- 需要「每次播放结果一致」时用 `rand()` / `rand(seed)` / `noise` / `fbm`；不要用 `random()`。
- `setup` 只 spawn 一次；`process` 每帧执行一次（对象级，需自行遍历 `this.particles`），保持 O(粒子数)，避免在循环里再嵌套全列表扫描。
- 大量粒子时避免在每帧 / 每粒子路径里分配大数组或反复解析字符串。
- 粒子在 XZ 平面、间距单位常以 block 计（1 block = 1 单位）。

## 13. 错误处理

解析错误与运行时错误抛 `Error`（消息含行列号）。编辑器的函数对象求值路径会捕获运行时错误并记录到 `fx._error`，回退到粒子已存储值；播放器端保证同语义或安全失败。

## 14. 旧版兼容

旧 `setup {}` / `process {}` 块语法、`this.count/index/delta/uv`、`this.pos` 等输出字段、`static` 关键字、`fx.count/fx.step`、tick 单位（20 tick/秒）均不再支持。`.pdraw ≤ v16`、`.pdrawc ≤ v16` 拒绝加载。
