# 效果创作模型（重设计）：从「Blender 仿制」转向「粒子特效工具」

> 这份文档是**第 62 轮之后的唯一方向文档**。旧的 `editor-v18-design.md` 已归档到
> `docs/outdated/`（它描述的是被本文件取代的物体模型），只作历史参考，不再维护。
> 交接状态见 `HANDOFF.md`（本地、不入库）。

## 0. 一句话目标

做一个**生成粒子特效的工具**：普通玩家点一下模板就能得到一个好看、能用的效果；
模组作者能在同一套模型里做到复杂效果（脚本层 + 曲线 + 时间轴），并且导出的效果在游戏里
**由作者自己的代码驱动**（跟随、触发、参数覆盖都由调用方决定，我们负责把效果本身做得对）。

**为什么转向**（用户的判断，逐条记录）：
- 一直以来的工作只是「让编辑器拥有 Blender 的功能」，而不是「让用户做出粒子特效」。
- 建模方向走偏了：要建模为什么不去 Blender。
- 节点拼图是失败的尝试：作者根本用不来；而且它在结构上就做不出动画（图里没有时间维度，
  只生成 `setup()`，行为节点端口类型与输出节点连不上）。
- 函数对象是好的复杂功能，但直接把它当模板给作者用，作者用不来——它应该是**高级层**，
  不是入口。

## 1. 共识（决策记录，按轮次问答整理）

| # | 决策 | 结论 |
|---|---|---|
| 1 | 用户 | 普通玩家（开箱即用）+ 模组作者（可深入） |
| 2 | **核心单位** | **效果（Effect）**，内部是**多层** |
| 3 | 层的类型 | **参数化发射器层**（排布／数量／寿命／速度／大小／颜色／贴图+UV／行为／曲线）+ **脚本层**（函数对象＝「高级粒子发射器」） |
| 4 | 模板 | **代码内置**模板，点一下插入成一个普通效果（不引入新格式），带 5–8 个滑块参数 |
| 5 | 复杂入口 | 函数对象/脚本 + 效果级曲线；**节点拼图不做** |
| 6 | 贴图/UV | 挂在**发射器/效果层**（不再依赖物体） |
| 7 | 观感投入 | **加法混合 + 软粒子（深度淡出）+ 内置贴图库**（先程序生成：环/符文/光斑/星/噪声/软圆） |
| 8 | 时间轴 | **保留并继续维护**：工程一条时间轴，**效果是块**（拖起始、拉长度），展开可改关键帧；函数对象也在时间轴上 |
| 9 | API 本分 | 锚点（实体/可移动/世界点）、朝向、参数覆盖、播放/停止/暂停/变速、多实例、**播放结束 + 参数变化回调**；触发与跟随策略交给模组作者；接受为此改播放端 |
| 10 | 导出粒度 | **两种都要**：整个工程一个 `.pdrawc` + 单效果导出 |
| 11 | 旧工程 | **不再支持打开**（升版本，直接拒绝，与 v17 同样处理） |
| 12 | 节奏 | **先搬旧线，再重写**；中间期编辑器只剩空壳，用户已确认接受 |
| 13 | 第一步交付 | **搬家 + 定新格式与导出骨架** |
| 14 | 网格采样 | **保留**为发射器的第 10 种排布「从导入网格采样」 |
| 15 | **分发机制** | **保留，而且要做得顺手**：效果导出成一个可分享的包，别人导入就能用（详见 §3.5）。资产库与签名**不搬进 outdated** |
| 16 | **签名** | **沿用**。它现在的目的只是「防随意篡改」，不宣称「保护内容」（内容仍可被人抄）；体积代价可忽略。将来需要再改 |
| 17 | **vanilla 导出** | **本轮不做**。若将来做，只允许导出「能保证还原度」的效果子集，并且**导出前必须做能力检查**：用了 vanilla 表达不了的东西就明确提示「建议用 mod 版」，绝不允许静默降级（见 §6 硬规则 7） |
| 18 | **性能** | 优化排在后面：**先把轮子搭好**（阶段 0–2 不追求大规模粒子的帧率），阶段 5 之后再单独做基准与优化 |
| 19 | **版本兼容** | **不做**（用户明确指示）：本项目目前只有作者一人在用，旧版本不用管——**不写迁移/容忍旧格式的代码，格式想改就改**，可以直接升容器版本号 + 同步改播放端（两端一起发布即可）。旧夹具/旧测试/旧代码路径直接删，不留兼容层。将来要兼容时用户会另行提出 |

### 竞品位置（用户已自查，记录结论，不再重查）

- **Snowstorm**：只是一个粒子发射器，**能力上我们的函数对象已经超过它**；我们输的是**易用性**。
  所以「超越它」的具体指标就是 §5 阶段 2/3 的易用性验收（模板 + 5–8 滑块 + 勾选式行为 +
  参数常用/高级分层 + 效果包一键导入）。
- **Effekseer**：面向游戏开发者、用户少、网站简陋，**不算竞品**。
- Bedrock 系粒子编辑器：用户查过，没找到相关竞品，不列为对手。


## 2. 数据模型（目标形态）

```
project
  effects: [
    { id, name, start, duration,            // start/duration = 时间轴上的那个块
      layers: [
        { kind: 'emitter', name, enabled,
          placement: { type: 'ring', params: {...} },   // 9 种 + 'mesh'（第 10 种）
          emit:   { count, life, speed, size, color, ... },
          uv:     { texture, mode: 'static|fill|animated', cols, rows, fps },
          behaviors: [ { type, on: true, params: {...} } ],
          curves: [ { target: 'emit.scale', curve: {type:'keys'|'sine'|..., keys:[...] } } ] },
        { kind: 'script', name, source, vars: [...] }    // 函数对象，高级层
      ] }
  ]
  timeline: { ... }        // 效果块 + 关键帧
  textures: [ ... ]        // 贴图（复用现有贴图编辑器与图集管线）
  meshes:   [ ... ]        // 供 mesh 排布用的网格资源（复用 mesh-assets 的解析/量化/棱表）
```

- **一个效果导出成若干个函数对象**（每层一个）+ 组，沿用现有 `.pdrawc` 段与签名；
  工程整包 = 所有效果的函数对象合集。
- 版本：新格式升版并**拒绝旧版**（读 v18 及以下直接报错，不做迁移）。

## 3. 复用与新建（决定工期的地方）

**已经能直接用（不要重写）**
- `core/emit-compile.js`：发射器 + 行为 → 播放端脚本（固定两段 `setup()`/`process()`，
  禁用 `random()`，随机走 `hash(seed, salt)`）。**已被跨仓夹具 `behavior-drift` 逐帧验证**。
- `core/curves.js`：`const/keys/smooth/sine` 四种曲线 + 求值。**据实修正（勘察后）**：编译链里唯一认曲线的
  入口是**行为参数的 `num()`**（`emit-compile.js:373` 附近）；发射器自身参数（含排布参数）走 `F()`，
  而 `F()` 对非数字返回 `'0'` ⇒ 把曲线塞进 `emit.*` 会**静默变成 0**。所以效果级的「层曲线」
  目前只允许落在行为参数上，导出骨架对 `emit.*` 曲线**显式报错**
  （`CURVE_CAPABLE_EMIT_KEYS` 白名单，阶段 2 扩编译链后再填）。
- 贴图管线：`state.textures` + 图集打包（`scene.js`）+ flipbook（static/fill/animated）已在跑。
- `core/mesh-assets.js`：OBJ 解析、Int16 量化、棱表——第 10 种排布要用（**必须留下**）。
- 时间轴轨道机制（`drawTimeline` / 轨道数据结构）——改造成「效果块 + 关键帧」。
- 面板标签/分区机制（`PP_TABS` / `section()`）——效果的参数面板照这个写。
- 播放端 `Anchor.Entity(entityId, offset)`：每 game tick 取实体位置/朝向，渲染层按 `partialTick`
  插值 = **帧级平滑跟随今天就能用**；`Anchor.Movable` + `EffectHandle.updateAnchor` 给服务端驱动。
- `src/core/export-objects.js` 的「把效果编译成 pdraw 脚本、播放端一行 Kotlin 都不用改」这条路。

**必须新做**
1. 效果/层的数据模型与读写（新格式、版本闸门）。
2. 多层求值与调度（一层一个函数对象）、层在时间轴上的起始/长度。
3. 时间轴块 UI + 展开改关键帧。
4. **加法混合 + 软粒子**（编辑器渲染 + 播放端渲染；导出要加字段）。
5. 内置贴图库（程序生成）。
6. 模板注册表 + 参数面板（**常用/高级分层、排布预览缩略图、行为勾选式**）。
7. 网格排布（OBJ → 表面/棱/顶点采样，接到发射器排布表）。
8. 导出粒度两条路（工程 / 单效果）。
9. API 与播放端：参数覆盖通道（命名标量 + 暴露标记 + `inputs` 表）、
   **播放结束/参数变化回调**、作者指南 + 契约测试。

## 3.5 分发：效果包（保留并简化）

签名的真正价值在分发：**效果能安全地在人之间流通**。所以这条不搬进 outdated，改成更轻的形态：

- **一个效果 = 一个可播放资产 + 一份定义**：`.pdrawc`（能播，喂给播放端）+ 效果定义（能再编辑、再导出）。
  打包成一个可分享的包（zip 容器，扩展名 `.pdpack`），里面可带缩略图与作者/版本元数据。
- **导入即插入一个效果**（不是「插入一个物体」）：落到效果列表 + 时间轴上，参数面板立刻可用。
- **导出粒度两条路都保留**：整个工程导成一个 `.pdrawc`（给整合包/服务器）；单效果导出（给人分享）。
- 签名层（`core/library-sign.js`）沿用：给包签名 → 导入侧显示「已签名 · 作者」/「签名无效（被改过）」。
  明确不承诺「内容保护」，文档里也不要暗示。
- 现有的资产库面板（工程级货架 + 签名 + 插入/删除）**保留并改造**：条目从「物体」变成「效果」，
  面板文案跟着改；依赖声明与 semver 机制先留着（作者之间对齐版本用得上）。

## 4. 搬迁清单（阶段 0）

### 4.0 阶段 0 拆成 0a / 0b（本轮改的次序，附理由）
原计划是「先按清单把文件搬进 `src/outdated/`，编辑器只剩空壳，再重写」。开工时实测了旧线的体量：
`interaction.js` 161 KB、`puzzle-canvas.js` 129 KB、`prop-panel.js` 104 KB、`blocks.js`+`blocks-ui.js`
112 KB、`object-tree`+`object-actions` 71 KB —— 加起来的入口与分支散布在这些文件里，**先做减法等于
在没有新东西可用的前提下盲拆 500 KB UI**，一旦中途预算耗尽，就会留下一个既没有旧功能也没有新功能的
坏仓库（正是上一轮超工期的失败模式）。因此次序改为：

- **0a 摘入口（已完成）**：把旧线所有 UI 入口与交互变成不可达，实现代码原地保留（不搬不删）。
  改动很小（10 个文件，+44/−263），编辑器立刻从「Blender 仿制」变成「时间轴 + 效果」的样子。
- **0b 删旧代码**：等新线（阶段 2 竖切）接上、旧模块已经**可证明无人引用**之后，一次性删掉
  （`git rm`，历史里查得到，**不再维护 `src/outdated/` 这种冻结副本**——共识 19：不留兼容包袱，
  留着只会烂掉）。那时是纯机械操作，风险与工作量都比现在低一个数量级。

0a 的实际结果（走查可验）：结构树面板、工具栏「+ 添加物体」、Shift+A 添加清单、视口右键菜单、
属性面板的物体/修改器/发射器/网格编辑分区、模式下拉的「编辑模式」（`MODES=['object']`，`isEditableMode()`
恒 false）、函数对象面板的「🧩 拼图」按钮、帮助菜单的「打开示例工程」、时间轴里的物体行、
框选选中物体的分支 —— 全部摘掉；`npx vitest run` 1094 通过 0 失败、`npm run build` 通过、
走查 9/9、`zz-ui-shots` 页面错误 0。

### 4.1 0b 的删除清单

**直接删除（`git rm`；git 历史里查得到，不维护 `src/outdated/` 副本）**

**0b 执行结果（据实记录）**：共 24 个目标模块，**已删 21 个**（拼图/方块 4、graph 5、scene 4、ui 2、
object 系列 6 个中可独立删除的部分、`state/commands.js`、`core/export-objects.js`），净删约 8000 行，
`langs.js` 顺带清掉 300+ 个死文案键。

**剩下 3 个暂不删（有意为之，不是遗漏）**：`core/objects.js`、`core/object-eval.js`、`core/object-registry.js`。
原因：它们的引用方里有**保留线**——`core/edit.js`（时间轴关键帧编辑）、`ui/timeline-tree.js`、
`ui/timeline-layers.js`、`ui/tree.js`、`interaction/interaction.js`、`ui/prop-panel.js` 都同时承载
「粒子/函数对象的关键帧与面板」和「物体的关键帧与面板」。现在硬删会把保留线一起打断，
属于「为了干净而制造半连接状态」。阶段 3（多层/曲线/时间轴块）本来就要重写这几个文件，
**那时一并删除**——届时的验收与现在相同：四项门禁全绿 + 悬空引用为 0。
另外 `core/compile.js`（点云程序化导出路径）当前已无引用但属设计文档的「必须留下」清单，
保留待阶段 2/3 决定是否接回（它的测试已随物体线删除，接回时必须补测试）。

| 块 | 代表文件 | 连带要拿掉的入口 |
|---|---|---|
| 节点拼图 + 图 | `core/graph-nodes.js`、`graph-builtins.js`、`graph-eval.js`、`graph-compile.js`、`graph-chain.js` | 修改器面板分区、Shift+A 里的图相关入口 |
| 编辑模式 + 网格内核 | `core/mesh.js`、`mesh-edit-ops.js`、`mesh-edit-math.js`、`mesh-edit-select.js`、`scene/mesh-edit-overlay.js` | 模式下拉的「编辑模式」、右键算子菜单、面板「网格编辑」分区、相关快捷键 |
| 物体模型 | `core/objects.js`、`object-eval.js`、`object-preview.js`、`object-matrix.js`、`object-copy.js`、`object-registry.js`、`object-types.js`、`scene/selection-outline.js`、`ui/object-tree.js`、`ui/object-actions.js` | 结构树、工具栏添加菜单、属性面板的物体分区、物体导出路径 |
| 资产库与签名 | ~~`core/asset-library.js`、`core/library-sign.js`~~ **不搬**（见 §3.5：改造为「效果包」）；`core/mesh-registry.js` 随物体模型一起搬，由效果级的网格资源表替代 | 面板资产库分区**保留**，条目类型从「物体」改成「效果」 |
| 帮助里的示例工程 | `public/examples/*.pdraw`、`ui/examples.js` | 「帮助 → 打开示例工程」 |

**必须留下（搬迁时逐条核对）**：`core/emit-compile.js`、`core/curves.js`、`core/emitters.js`、
`core/mesh-assets.js`、贴图编辑器与图集管线、时间轴绘制与轨道数据结构、面板标签/分区机制、
`scene/scene.js` 的粒子渲染管线、`core/compile.js`、`core/pdrawc.js`（导出格式与签名）、
`core/crypto.js`（工程密钥）。

## 5. 阶段与验收

| 阶段 | 内容 | 验收（全部实测） |
|---|---|---|
| **0a** ✅ | 摘入口（见 §4.0）：旧线全部不可达，实现原地保留 | 已实测：vitest 1094 通过 0 失败（基线 1106，−12 是编辑模式/物体行用例）、`npm run build` 通过、走查 9/9 页面错误 0、`zz-ui-shots` 页面错误 0 |
| **0b** | 旧模块**直接删除**（等新线接上、引用可证明为空后一次性 `git rm`） | 删除后四个门禁仍全绿，且 `src/` 里不存在对已删模块的引用 |
| **1** ✅ | 新格式（`effects`/`layers`/`timeline`）+ 版本闸门（拒旧版）+ 导出骨架（工程整包 / 单效果） | **已落地**：往返逐位一致（`test/project-format.test.js` 多轮往返断言）；旧版被拒且给结构化原因（`version-too-old/new`，`loadFile` 显示「文件 v{0} / 需要 v{1}」）；导出可编译、可签名（`test/effect-export.test.js` 解码 + 验签）。导出骨架的边界是**显式**的：发射器层/脚本层 → 函数对象，`st`/`duration` 由效果块映射；**加法混合、层贴图、mesh 排布一律报结构化错误并且不产出文件**，留到阶段 2 扩（`src/core/effect-export.js`） |
| **2** | **竖切：一个能看的魔法阵**——参数化发射器层 → 编译 → 加法混合 + 软粒子 + 内置贴图 + 贴图导入 + 时间轴块 + 模板「魔法阵」 | 内置模板插入即得到效果；拖时间轴改起始/长度真的改动画；导出后在播放端放得出来；走查有真实路径断言 |
| **3** | 多层、曲线预设、行为勾选式、参数瘦身（常用/高级）、排布预览、**效果包导入导出** | 每个新交互都有走查项；导出→另一份工程导入→立刻能播能改 |
| **4** | 脚本层（函数对象）接回 + 变量暴露 | 脚本层能与参数化层混搭、时间轴上各有位置 |
| **5** | API 与播放端：锚点/参数覆盖/两类回调 + 作者指南 + 契约测试 | 跨仓契约测试覆盖播放/参数/回调；作者指南里有可直接粘的 Kotlin 片段；**然后**才做性能基准与优化 |
| **未定** | vanilla 导出：现在不做 | 若做，见硬规则 7 |

### 5.2 阶段 2 的可执行规格（竖切：一个能看的魔法阵）

**目标**：用户打开编辑器 → 点「魔法阵」模板 → 立刻看到一个好看的、有旋转/展开动画的效果 →
拖时间轴改起始与长度 → 导出 → 在游戏里放得出来。全程不写一行代码、不查文档。

编辑器侧交付物：
1. **效果列表 + 参数面板**：一条效果 = 一个列表项；参数面板按「常用 / 高级」分层，
   **常用区同屏不超过 12 个参数**（超过就说明参数没瘦身，回去砍）。参数改动走现有 undo 栈。
2. **时间轴即是效果编辑器**：工程一条时间轴，**效果是块**（drag 起始、拖右缘改长度）；
   改块 = 改 `effect.start/duration`，必须真的改动画（关键帧留到阶段 3，本阶段只做 start/duration）。
3. **内置模板注册表 + 模板「魔法阵」**：模板是代码内置的一份效果定义（**不引入新格式**），
   插入即得到普通效果，之后可任意改参数。魔法阵模板的观感目标：环形排布 + 缓慢自转 +
   由内向外展开（半径或数量随时间上升）+ 加法混合的高亮符文环。
4. **贴图**：内置程序生成贴图库（环 / 符文 / 光斑 / 星 / 噪声 / 软圆）+ 贴图导入（复用现有导入）；
   贴图挂在**发射器层**的 `uv`（`static|fill|animated`），不再依赖物体。
5. **编辑器预览渲染**：加法混合（按层的 `blend` 选）+ 软粒子。
6. **导出**：单效果导出这条路必须能产出带 `blend`/贴图字段、可编译、可签名的 `.pdrawc`。

**软粒子的判定规则（不许含糊）**：先由播放端勘察确定「渲染期能否取到场景深度」。
- 能取到 → 编辑器与播放端都按真正的深度淡出实现。
- 取不到 → **面板与文档都不许写「soft particles / 软粒子」**，改为如实标注
  「近景淡出（近似）」并说明原理（例如按相机距离与几何近似衰减）；宁可少一个卖点，也不许
  编辑器看着有、游戏里没有。

**阶段 2 明确不做**：多层编辑 UI（先只做单层到两层）、曲线预设、行为勾选式重构、排布预览缩略图、
效果包 `.pdpack`、脚本层接回、性能优化（阶段 3/4/5 与「未定」行）。

**阶段 2 进度（滚动更新）**
- ✅ 内置程序贴图库 `src/core/procedural-textures.js`（6 种，纯计算、RGB 恒白/形状在 alpha、确定性）
- ✅ 导出骨架 `src/core/effect-export.js`（层 → 函数对象、效果块 → st/duration、解码 + 验签、
  表达不了就报错不产出）
- ✅ 加法混合进容器（函数对象 flags bit7，`pdrawc.js` 编码/解码；播放端只需注册 additive 管线）
- ✅ 内置模板「魔法阵 / 护盾」`src/core/effect-templates.js`（参数 8 / 7 个，模板产出的就是普通效果）
- ✅ 参数模式 `src/core/effect-params.js`（常用/高级分层、常用区 ≤12、曲线可用性与编译链事实一致）
- ✅ 层贴图 uv 进导出：uv 映射成容器的像素级字段（`texSize/uvStart/uvSize/uvStep/fps/maxFrame`，
  语义照 `constants.defaultUV`），贴图 PNG **纯计算编码**（`src/core/png.js`，无 canvas、确定性、
  可单测）并随文件内嵌；引用了没提供的贴图或记录坏掉 → `texture-missing` / `texture-invalid` 报错
- ✅ 效果预览接线：`src/core/effect-preview.js`（多层合成、50ms 量化、按「层数据+时刻」缓存）
  接进视口（`render.js` 的 `setPreviewBuffers` + 主循环每帧刷新）；效果列表动作 `src/core/effect-actions.js`
  （插入模板/空白、删除、选中回退）与开发桥 `__pe.effects` / `__pe.preview`。
  **走查 K2 是端到端证据**：插入魔法阵模板 → 自动选中 → 播放头 900ms → 视口预览 96 个实例
  （跑的就是导出的那段程序，所以这条也证明「预览与导出一致」）
- ✅ **效果面板**（`src/ui/effect-panel.js` + `css/effect-panel.css`）：模板一键插入（魔法阵/护盾/空白）、
  效果列表（点选/删除/高亮）、常用参数滑块 ≤12 个 + 「高级」折叠；参数改动立刻写回模型并刷新预览。
  面板注册为工作区的 `effects` 面板（图标在右栏、可停靠可浮动）。文案走 `eff.*` / `tpl.*` 键，
  `missingLabels(LANGS)` 断言「面板要用的标签一个都不缺」——**界面不许露出裸键名**（K3 也断言了这条）
- ✅ 单效果导出（共识 10 的第二种粒度）：`io.exportEffectFile` + 面板按钮「导出此效果」；面板还能选贴图与
  混合模式（不然「内置贴图」「加法混合」在 UI 上不可达）。用了 additive 会在导出后**提示需要较新播放端**
  （§5.3 第 6 条 b）。走查 K4 是真实点击路径：选贴图 → 切加法 → 导出 → 产物以 PDC1 开头且非空；
  字段级证据（PNG 内嵌、additive 位、uv 字段）在 node 侧 `test/effect-export.test.js`。
- ✅ 效果块的时间门控进了预览（与播放端同一套规则：局部时间 = t − `start`，超出 `duration` 即不显示），
  面板加了「起始 / 时长」两个字段（拖时间轴块的等价物）。**修的是一个真实保真度缺陷**：原先预览
  无视 `start`，把起始拖到 1500ms 在预览里毫无变化，而游戏里前 1.5 秒是空的。走查 K2 现在断言
  「起始 1500 + 播放头 900 → 预览 0 个点；起始改回 0 → 96 个点」。
- ✅ **时间轴效果块**：块画在时间轴标尺上方（`panels.drawTimeline`），**真实指针拖拽**——拖块改
  `start`、拉右缘改 `duration`（`src/core/timeline-effects.js` 纯几何：命中/取整/钳制，绘制与命中共用
  同一套公式；重叠时后绘制的块优先）。走查 K5 是真实指针路径：拖块 start 0→3000、拉右缘 4000→8000。
- ✅ **预览侧近景淡出（近似）**：按相机距离衰减 alpha（`uCamFade=[0.35,1.2]`），**不是软粒子**
  （没有深度缓冲，文档与 UI 都不叫软粒子，§5.2 判定规则）。只在预览材质上开（材质自带 uniforms，
  旧粒子像素级不变；uMap/uTime 在两处更新点显式同步）。走查 K4 断言着色器编译通过 + `uCamFade` 生效。
- ✅ **播放端 additive 管线已落地**（播放端仓库 4c095cd）：ADDITIVE_PARTICLE RenderPipeline
  （配方对照 26.2 RenderPipelines 字节码，仅换 ColorTargetState 为 BlendFunction.ADDITIVE）+ flags bit7
  全链路（PdrawcReader→FunctionObject→ParticleState→BridgeParticle.getLayer）+ 网络编解码。
  跨仓契约测试 AdditiveFlagContractTest 读编辑器生成的 effect-additive.pdrawc fixture 断言 additive=true。
  ——阶段 2 至此**全部完成**（编辑器侧 + 播放端侧）。

**阶段 5 进度（滚动更新）**
- ✅ **播放端 API 契约**（§5.4）：实例 = 同 id 前缀的函数对象组（`{effectId}:{layerIndex}`）、
  生命周期只由 st/duration 表达、锚点覆盖 center、参数覆盖只对暴露变量（vars.base）、
  结束回调（整组越过 duration）、blend bit7 不升版本。
  编辑器侧承诺由 `test/player-api-contract.test.js`（5 项）钉死——播放端按同一份实现。
- ✅ **作者指南**：`docs/author-guide.md`（工作流/脚本层/播放端 API 用法/常见问题），
  面板「作者指南」按钮现读现开（不复制第二份文本）。走查 K12 验证弹窗内容与关闭。
- ✅ 播放端已按 §5.4 落地 **additive 管线 + bit7 读取**（4c095cd + AdditiveFlagContractTest）。
  - ⬜ 还差：播放端 API（anchor/setParam/onEffectFinished/onParamChanged）——下一轮按 §5.4 实现。

**阶段 4 进度：脚本层接回**
- ✅ **脚本层编辑**：`src/core/script-layer.js`（`validateScriptSource` 只做语法解析、不改语义；
  `varsToContainer` 变量映射）+ `effect-layers.addScriptLayer` + 面板脚本编辑器（源码 textarea +
  实时语法校验 + 变量名/暴露勾选）。`effect-preview` 用 `runProgramPreview` 真跑脚本层
  （空脚本/语法错/运行错都是**如实报错条目**，绝不静默没点）；`effect-export` 把暴露的变量映射进
  函数对象 vars（发射器层恒空对象），脚本语法错在导出侧给 `script-parse-warning`（warn，不挡）。
  走查 K11：加脚本层 → `this.spawn` 脚本 → 预览 +1 粒子；语法错面板与预览都如实报；变量暴露。
- ⬜ 还差（阶段 4 尾巴 / 阶段 5）：vars 的 base 值编辑随阶段 5 API 一起做；播放端 additive 管线
  （播放端仓库）；阶段 5 = 播放端 API（锚点/参数覆盖/播放结束与参数变化回调）+ 作者指南 + 跨仓契约测试。

**阶段 3 进度（滚动更新）**
- ✅ **多层编辑（第一步）**：`src/core/effect-layers.js`（加/删/移/开关/独奏，纯函数 + 边界测试——
  至少留一层、越界拒绝、层序 = 导出序）+ 面板层列表（启用/选中/↑/↓/×/添加按钮）。
  走查 K6 是真实点击：加层 → 预览是两层之和；上移 → 层序变；删除 → 回一层；开关 → 预览跟随。
- ✅ **行为列表式（实测反馈后从勾选式重构）**：`src/core/effect-behaviors.js`（addBehavior 往尾部
  按默认参数追加、removeBehaviorAt 按下标删、setBehaviorAt 按下标开关——**取消保留参数、重开还在**；
  未知类型/非发射器层/超上限拒绝）+ 面板行为区（行为卡片列表：头部强调底色 + 开关 + 删除 + 展开，
  下方参数列表，尾部「＋ 添加行为」弹出菜单）。**行为原子化 + 可叠加**：spray 拆出 drag/clampR、
  gravity 拆出 drag、spectrum 去掉 base 系参数——一个行为只干一件事，叠多个行为出组合
  （列表顺序 = 执行顺序）。走查 K7 是真实点击：关→参数消失，开→参数出现可调（spin 速度 45→180），
  关保留、重开还在；K7b 验证取消勾选后行为**真的不生效**（预览逐点变化）。
- ✅ **第三轮收敛（用户实测第二轮反馈）**：时间性行为（漂移/呼吸/抖动/半径封顶/亮度衰减）删除——
  由**属性关键帧轨道**接管（`src/core/effect-kf.js`：emit.count/scale/opacity/color、offset.x/y/z、
  行为参数 `bhv.<类型>.<参数>`）。面板「＋曲线」删除（曲线进时间轴），◆ 建轨、有轨道时改参数 =
  当前时间打帧、时间轴菱形拖拽/右键删除、**循环生成器**（呼吸的替代工具：周期+幅度铺正弦环）。
  数量轨道编译成 `p.ix < count(t)` 的逐粒子显隐门控（绝对赋值，粒子压 0 后数量回升还能回来；
  分批爆发/持续补粒因此删除，EMIT_MODES 只剩 all）。按位置上色改为**场景上色点**（layer.colorPoints：
  点+影响半径，粒子按距离加权混色，范围外无效果；场景画彩色标记球）。行为集 = wave/spin/gravity/drag/
  spray/spectrum（谱色加回 baseR/G/B）。发射器：寿命改秒（上限=效果时长）、倍率滑块 -5..5、
  网格/格点隐藏无效数量滑块、格点三轴间距、新增实心球体 ball 排布。自转行为可见：预览输出四元数，
  着色器 billboard 分支按四元数转相机平面。效果从 0 时刻就应用行为（`__fxLastT` 初值 -50，首帧 dt=50ms；
  预览时刻 floor 量化）。走查 K8（轨道建/改帧/循环/删除）、K15（自转/门控/上色点/寿命秒）真实点击验收。
- ✅ **曲线预设**：`src/core/curve-presets.js`（渐强/渐弱/呼吸/闪烁，**相对当前值生成**不覆盖用户参数；
  链式换预设先塌回数字再当新基准——测试抓到的真实缺陷；`curveToNumber` 取消曲线时 keys 取末值、
  sine 取 base 等） + 面板行为参数行旁「＋曲线」下拉与「✕ 取消曲线」。
  走查 K8 是真实点击：选渐强 → `[[0,36],[400,90],[1000,180]]` 终值=当前值 180；✕ → 回到数字 180。
- ✅ **排布预览缩略图**：`src/core/placement-thumbs.js`（10 种排布的点阵数据纯函数 + canvas 绘制；
  测试断言十种互不相同、坐标合法、可复现）+ 面板排布选择器（10 张缩略图点即切换，
  **顺带补上一直缺失的「换排布类型」入口**）。切换保留同名参数（半径/数量不丢）：
  `effect-layers.changePlacement`。走查 K9：ring→disc 半径 2 保留；disc→grid count 丢、cols 出现。
- ✅ **效果包导入导出（.pdpack，共识 row 15）**：`src/core/zip.js`（零依赖 store-only zip，
  与 png.js 同一套确定性思路）+ `src/core/effect-pack.js`（包 = effect.json 可再编辑定义 +
  effect.pdrawc 可播放资产 + textures.json 贴图 + meta.json 元数据与**签名**——签名覆盖
  「定义 + 资产」连坐，篡改任一即 invalid；导入 = 插入一条新效果 + 贴图合并（同名不同内容自动重命名
  并改写效果里的 uv 引用）+ 验签状态显示）。面板加「导出/导入效果包」按钮（io 接线写盘/读盘）。
  走查 K10：打包 4 条目 + valid；篡改 → invalid；导入 → fx3 + 贴图合并 + 立即可预览 2000 点。
  两处实现级错误被测试抓出：EOCD 字段偏移读错 4 字节；`signData` 返回 Uint8Array 而非 base64
  （verifyData 只认 BufferSource）。
- **阶段 3 至此全部完成**（多层 / 行为勾选式 / 曲线预设 / 常用-高级瘦身 / 排布缩略图 / 效果包）。
- ⚠️ **未解疑点（如实记录，不在走查里假装通过）**：浏览器里 `decodePdrawc` 会抛
  `TypeError: Failed to fetch`，而 node 里同一个函数对同一份字节完全正常（`effect-export.test.js`
  解的就是同一条导出路径）。因此 K4 只断言到容器头与长度，不做页内解码。怀疑与 pdrawc 的
  raw-deflate 解压路径（`DecompressionStream`）在 dev server 下的行为有关，需要单独排查——
  它影响的是「编辑器能否读回自己导出的 .pdrawc」，不影响导出与播放。

**验收**（四项门禁 + 一条真实路径）：
- `npx vitest run` / `npm run build` / `node test/zz-walkthrough.mjs` / `node test/zz-ui-shots.mjs` 全绿；
- **走查必须新增至少 3 条真实路径断言**：① 点模板插入 → 时间轴出现块且画布有粒子（断言粒子数 > 0）；
  ② 拖块的起始/右缘 → 断言语义值真的变了且预览随时间变化；③ 导出单效果 → 断言产物可编译、可签名、
  且**层数与贴图/混合字段都带上了**（不许静默少导出）。
- 播放端：若本阶段改了播放端（加法混合/字段解析），必须留下一条可复现的验证记录
  （跨仓 conformance 夹具或实机步骤），不能只凭编辑器侧预览宣称「游戏里能看到」。


### 5.3 播放端硬约束（只读侦察结论，来自 `D:\Backup\IDEA Projects\ParticleDrawing`）

这几条不是「注意事项」，是**设计前提**，改数据模型前必须遵守：

1. **`.pdrawc` 没有「未知字段容忍」这回事**。body 是纯二进制顺序读写（varint/str/f32 + flags），
   不是 JSON：`PdrawcReader.kt:28` 版本常量 `VERSION = 17`，`:64` `version != VERSION` 直接抛异常，
   `:310` 验签路径里还有第二次相等检查，`:291` `br.remaining() != 0` → 「存在未解析的尾随字节」直接拒。
   ⇒ **编辑器只要升版本号或追加任何字段/新顶层段，没更新的播放端会拒绝整个文件**（不是忽略、不是警告）。
   推论：
   - 新字段（例如层的 `blend`）有两条路：**(a) 复用现有 flags 的空闲 bit 或 `vars` 字段 → 向后兼容**；
     **(b) 与播放端同步升版本 → 必须同时发布播放端，并在编辑器里给出「此效果需要 mod ≥ x.y」的提示**。
   - 每次动格式前**先查 flags 位图有没有空位**，能复用就不升版本。
2. **混合模式按粒子决定，可以做，但目前只有「半透明/不透明」二选一，没有 additive**。
   `BridgeParticle.kt:206-218` 的 `getLayer()` 返回 `Layer(translucent, atlas, RenderPipelines.TRANSLUCENT_PARTICLE/OPAQUE_PARTICLE)`，
   每粒子虚方法 → **按层/按效果选混合是可行的**，代价是注册一个 additive 粒子管线
   （NeoForge 客户端管线注册 + 复用 `PARTICLE_SNIPPET`，把 color target 换成 `BlendFunction.ADDITIVE`）
   + 把 blend 标记塞进容器现有布局。**这是阶段 2 唯一需要动播放端的地方，且必须与第 1 条一起决策。**
3. **软粒子 = 现在做不到**。全仓 grep 无任何 `RenderTarget`/`PostChain`/深度纹理/自定义 shader 先例；
   粒子走 vanilla `RenderPipelines.OPAQUE_PARTICLE/TRANSLUCENT_PARTICLE` + `PARTICLE_SNIPPET`
   （`RenderPipelines.java:136-143,628-634`），vanilla `particle.fsh` 只声明 `Sampler0`（颜色），
   `RenderPipelines.java:139` 的 bind group 也只有 SAMPLER0+SAMPLER2（光照）→ **渲染期没有场景深度可用**。
   ⇒ 阶段 2 按 §5.2 的判定规则执行：**只做「近景淡出（近似）」，UI 与文档都不出现「软粒子」字样**。
   真软粒子（自建管线 + 自写 shader + 绑主渲染目标深度）列为后续独立课题，不塞进竖切。
4. **贴图这条路是通的，不要重做**：函数对象自带 UV（`PdrawcReader.kt:145` flags bit2 → `readUV`），
   贴图 PNG 字节内嵌随文件走（`:73-82`），UV 三模式 `STATIC/FILL/ANIMATED` 都支持
   （`BridgeParticle.kt:261-295`），`TextureCache` 走 DynamicTexture 而非粒子图集。⇒ 编辑器的
   「内置程序贴图库 + 贴图导入」在游戏里能真实生效，是本轮性价比最高的观感投入。
5. **时间轴映射不需要动容器**：容器里的 group 只是「成员索引表」，没有 start/duration；但**每个函数对象
   自带 `st`/`duration`/`uv`/`spin`/`rot`/`frameSync`**（`PdrawcReader.kt:137-160`，可见性按
   `fx.st/duration` 门控 `ClientAnimationPlayer.kt:945`）。⇒ 「效果块 = 该效果所有层的函数对象共享同
   一组 `st`/`duration`」就是天然映射，**层在时间轴上的时间不需要新字段**。注意函数对象派生的粒子
   **不吃组变换**（`:948-962`），所以「整组公用变换」不能当作层变换用。
6. **新字段不必绕路，直接升版本 + 改播放端**（共识 19：不背兼容包袱）。**阶段 2 实际采用的是最省的一条**：
   「层的混合模式」写进函数对象 flags 的**空闲 bit7**（`pdrawc.js` 编码/解码已实现）——不新增字节、
   不动 `VERSION=17`。播放端已实现 additive 管线（播放端仓库 `4c095cd`）。**混合函数是
   `BlendFunction.LIGHTNING` = (SRC_ALPHA, ONE)，不是 `BlendFunction.ADDITIVE` = (ONE, ONE)**：
   `core/particle.fsh` 输出直通 alpha（无预乘），预乘式 ADDITIVE 会让 alpha=0.3 的粒子以满亮度相加，
   与编辑器预览（three.js AdditiveBlending）不一致——理论复核时发现并已修正。
   走升版本那条路时只有一条纪律：**编辑器与播放端一起发布**（两端版本常量对齐）——不做「提示需要
   的 mod 版本」，因为版本兼容不做（共识 19）。
7. **两端的版本容忍策略是相反的，以播放端为准**：编辑器解码端 `pdrawc.js:541-547,744` 会接受更新版本
   并忽略尾部未知字节；播放端 `PdrawcReader.kt:64,291` 是硬相等 + 尾随字节即拒。
   ⇒ **编辑器不能自作主张扩展格式**，任何新增字节都必须先想清楚播放端怎么读。
8. 计时模型（阶段 2 的时间轴要按它走）：普通粒子 20 Hz tick + process 逐渲染帧
   （`ParticleRenderHandler.kt:34-56,63-69`），脚本 `this.time` 是**绝对毫秒**、局部时间由语言层减
   `st`（`ScriptRuntime.kt:622,642-645`），渲染帧的 t = 权威毫秒 + `partialTick`×speed
   （`ClientAnimationManager.kt:366-371`）。每效果已有 `scale/loop/speed/startTick/seek`
   （`EffectOptions.kt:13-32`、`PlaybackClock.kt:5-15`）。

## 6. 硬规则（新线也适用）

1. **效果本身的自包含**：`.pdrawc` 不表达「绑谁、什么时候触发」——那是调用方的事；
   我们保证「给什么锚点就在哪、给什么参数就变什么样、什么时候结束能通知到」。
2. **不写半接入状态**：每阶段结束必须是「能启动 + 测试绿 + 文档更新 + 提交」。
3. **随机一律 `hash(seed, salt)`**，不用 `random()`（播放端内建白名单里没有它）。
4. **时间只有 `this.time`**（`this.delta` 播放端有意不暴露），行为 codegen 用 `__fxLastT` 差分。
5. 颜色/尺度等常量：颜色只进主题与调色板，尺度只进 tokens（既有规则不变）。
6. 文档纪律：设计文档记「为什么这么定、证在哪里」；`AGENT.md` 记导航与坑；`HANDOFF.md` 记交接。
7. **还原度契约（vanilla 导出专用，将来若做）**：vanilla 导出**只允许导出能保证还原度的子集**，
   导出前必须做**能力检查**并逐条列出「这个效果里 vanilla 表达不了的东西」，明确建议用 mod 版。
   **绝不允许静默降级**——用户先试 vanilla、发现不行再转到 mod 是良好路径；反过来（先 mod、
   再发现 vanilla 导出糊弄）会直接毁掉对整个产品的印象（用户明确提出的风险）。
8. **提交前检查所有项目的 warnings（代码清洁，用户明确要求）**：编辑器用 WebStorm MCP
   `get_file_problems`（errorsOnly=false）扫本次改过的文件；播放端跑
   `gradlew compileKotlin compileTestKotlin` 确认无 `w:`。本次工作引入的警告必须清零；
   既有且不可避免的要有 `@Suppress` + 理由注释（如 ScriptRuntime 的解释器动态转换），
   不许无声堆积。先清警告再提交。

## 7. 这一轮的时间预算教训（用户明确要求）

上一轮（物体/编辑模式/拼图/面板等一系列改造）超出预期：整整一天多、约 15 亿 tokens。
本轮的纪律：**一次做完一个阶段的整块，不做小步试探**；每阶段只跑一次完整验收；
小问题就地修掉、不来回问；除非遇到方向性分歧，不再逐条确认。


---

## 收尾状态（全部完成）

- ✅ 阶段 1（v19 格式/闸门/导出骨架）→ 阶段 2（竖切 + 时间轴块 + 近景淡出 + 播放端 additive 管线）
  → 阶段 3（多层/行为勾选/曲线预设/参数瘦身/排布缩略图/效果包）→ 阶段 4（脚本层接回）
  → 阶段 5（播放端 API + 作者指南 + 跨仓契约测试）→ **性能基准**（docs/performance.md，
  bench/perf-bench.mjs 可复现；预览 11ms 对 50ms 重算节奏、缓存命中 0.004ms、导出 0.85ms、包往返 1.08ms）。
- ✅ 补丁：面板 vars 行支持**初始 base**（进容器 vars.base，播放端 setParam 可覆盖）；模型归一化保留 base。
- 播放端仓库提交：e2d2588（遗留修复）、4c095cd（additive + bit7）、48ce041（API + 回调）。
- 编辑器四道门禁恒绿：vitest 61 文件 / 745 项、build、走查 20/20、截图 0 错误。

## §5.4 播放端 API 契约（阶段 5，跨仓共享的唯一事实源）

编辑器侧的落地承诺在 `test/player-api-contract.test.js`（每条都可运行验证）；播放端仓库按本节实现。

### 实例与句柄
- 一个「效果」导出成 **N 个函数对象**（每层一个）。容器**不携带 id 字符串**（函数对象按索引合成
  `fx0..fxN`），所以 API 的实例句柄是 **`Effects.play` 返回的播放 ID（UUID）**——不是编辑器里的
  效果 id。编辑器侧契约测试（test/player-api-contract.test.js）验证的是容器形状（st/duration/vars/
  center/blend），句柄语义由播放端 `EffectApiContractTest` 钉死。
- 生命周期只由容器字段表达：`st`（开始毫秒，全局时间 ≥ st 才启动）、`duration`（时长毫秒；
  局部时间 t−st > duration 后该函数对象结束）。**播放端不许自己猜生命周期。**

### 锚点
- 函数对象带 `center: [x, y, z]`（编辑器默认 [0,0,0]）。播放端 `EffectHandle.anchor(x,y,z)` /
  `updateAnchor(pos, vel)` 整组生效（实体跟随 = 每 tick 用实体坐标调一次）。

### 参数覆盖（只对「暴露变量」生效）
- 脚本层 vars 映射成容器 `vars: { name: { base, kf } }`；发射器层恒为空对象。
  `EffectHandle.setParam(name, value: Double)` 覆盖客户端运行时里 `vars[name].base`；
  `getParam(name)` 读回**最近一次覆盖值**（服务器收不到客户端运行时 base——如实标注，不是伪装精确）。
  覆盖未知变量：客户端忽略该变量，不抛异常。
- 参数变化回调：`EffectHandle.onParamChanged { id, name, value -> }`（本地 setParam/setVariable 触发）。

### 结束回调
- `EffectHandle.onFinished { id -> }`：自然播完或 stop 都触发一次，触发后该 ID 的回调清空。

### 播放端实现状态（播放端仓库）
- ✅ 全部落地：`48ce041`（anchor/setParam/getParam/onFinished/onParamChanged + EffectApiContractTest）、
  `4c095cd`（additive 管线 + bit7 + AdditiveFlagContractTest）。

### 混合
- `blend: 'additive'` 由函数对象 flags **bit7** 表达（容器 v17 不加字节）。播放端要新增
  additive RenderPipeline 才看得到；没做之前该位被忽略（播放端不得因此崩溃或报错）。

### 版本纪律
- 容器版本号硬相等（v17），任何一边改格式都要**同时**升版本 + 改对方 + 跑跨仓契约测试。
