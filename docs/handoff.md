# 交接文档（第 55 轮）：从这里开始接手

> 这份文件是给**没有本会话上下文**的接手者（人或 agent）看的。先读它，再读
> `docs/editor-v18-design.md`（设计 + §18 状态 + §18.1/§18.2 进展）与 `AGENT.md`（导航）。
> 只写**当前真实状态**与**下一步该做什么**，不重复设计文档的内容。

## 0. 一分钟了解现状

| 项 | 状态（实测） |
|---|---|
| 编辑器测试 | `npx vitest run` → **990 通过 / 80 文件** |
| 界面走查 | `node test/zz-walkthrough.mjs` → **31/31** |
| 构建 / 页面异常 | `npm run build` 通过；`node test/zz-ui-shots.mjs` → **0** |
| 播放端测试 | 见 §3；**101 项 / 18 类 / 0 失败** |
| 跨仓逐点比对 | **11 份夹具全部一致**（覆盖全部生成链） |
| 路线图 | Phase 0–4 完成；Phase 5 与 §10.5.2 部分完成（见 §2） |

## 1. 立刻要做的两件事（有丢失风险）

1. **播放端仓库有一批未提交的改动**（15 个文件），已导出成补丁并用 `git apply --check -R`
   反向校验一致：
   ```powershell
   cd "D:\Backup\IDEA Projects\ParticleDrawing"
   git apply "C:\Users\16892\WebstormProjects\particle-editor\docs\player-side-changes.patch"
   ```
   内容与理由见 `docs/player-side-changes.md`。**其中两处是生产代码修复**：
   `hash32` 的 32 位运算（不然一切随机布点在游戏里都不同）、spawn 配置接受自定义字段（A2，
   不然带发射器的动画在游戏里直接抛异常）。
2. **`test/` 与 `AGENT.md` 被 `.gitignore` 忽略**（`.gitignore:1 /test/`、`:5 AGENT.md`）。
   也就是说整套测试与导航文档**不在版本库里**。是否有意如此由项目所有者决定；如果不是，
   这是比上面那批改动更大的风险（31 项走查 + 990 项测试 + 11 份跨仓夹具都只在工作区）。

## 2. 剩余工作（按优先级，含为什么不能"猜"）

1. **A3 的另一半：照读 v11..v16**（现在是「高版本照读 + 低版本报错」，见 `pdrawc.js` 的
   `PDRAWC_MIN_VERSION`）。**不要靠砍尾部字节伪造旧文件**——格式文档的 body 段顺序里 `hops`
   排在 `audios` 之后且**没有标注版本归属**，猜出来的布局无法自证。可自证的路：先给
   `encodePdrawcUnsigned` 加「按指定版本导出」选项（它本身就是 A3 想要的产品能力：让编辑器
   导出兼容旧播放端的包），这样解码端的逐版本 guard 就能用**编码器自己产出的文件**验证。
   注意：编码器与解码器**必须同时改**（只加解码 guard，会因尾部剩余字节报
   `trailing bytes in body`）。播放端 `PdrawcReader` 的同一改动之后跟上；跨仓闸门
   `test/player-format-contract.test.js` 里有一条断言会在播放端也改完时**失败并提示改成双向断言**。
2. **A1 / A4 / A5**（§10.5.2）：A1 播放入口收敛到 `Effects`；A4 `Animation.Builder` 补 texts/audio；
   A5 `Anchor.Entity` 改按 UUID 引用并把锚点只读暴露给生成程序。
3. **Phase 5**：播放端网格渲染（改 `AnimParticle`/`ParticleState`/codec/`ParticleBuilder`/
   `InstructionType`）与音频旁挂 `.ogg`（改 `PdrawcReader`/`AudioAsset`/`AudioStreamPlayer`/codec）。
   两者都会**伤 API**（§10.5.3）。
4. **用户明确延后的**：`.glb` 导入、法线/UV、把网格资产接进图的几何源节点。

## 3. 播放端怎么跑（离线、已实测）

```powershell
$env:JAVA_HOME = "C:\Program Files\Zulu\zulu-25"   # 系统默认 java 是 21，**不改会挂**
cd "D:\Backup\IDEA Projects\ParticleDrawing"
.\gradlew.bat --offline cleanTest test            # 全量 101 项
```
- **必须带 `cleanTest`**：不加时 Gradle 报 `:test UP-TO-DATE` 而**不真的跑**（曾据此误判通过）。
- 跑单个测试：`--tests "work.nekow.particledrawing.EditorProgramConformanceTest"`。
- 结果看 `build/test-results/test/*.xml`（不要只看日志）。

## 4. 跨仓逐点比对：怎么用、怎么扩

- 夹具由**编辑器侧**生成：`test/editor-fixture.test.js`（11 个用例：四种采样 / 合并摆放 /
  发射器（规则、抖动）/ hash 向量 / 行为（时间表 setup→tick→tick→process）/ 图编译）。
  重新生成：`$env:UPDATE_FIXTURE=1; npx vitest run test/editor-fixture.test.js`。
- 夹具落在播放端 `src/test/resources/editor-fixture/`，`index.txt` 是清单，
  `known-gaps.txt` 是**已知缺口**（被跳过但会打印原因，编辑器侧断言「缺口必须写原因」）。
- 播放端 `EditorProgramConformanceTest.kt` 读自己仓库的资源（不依赖编辑器路径），按时间表
  驱动 `runSpawnSetup/runTickFrame/runProcessFrame`，逐点比对（容差 1e-9）。
- **夹具坐标必须写全精度**（`String(number)`）：写 `toFixed(6)` 会让播放端的全精度值显出
  3e-7 的**假偏差**（踩过）。

## 5. 这个会话踩过的坑（省你时间）

| 坑 | 教训 |
|---|---|
| Kotlin 里 `0x9e3779b9` 等超出 `Int` 范围 → 字面量是 `Long`，算式变 64 位 | 与 JS 的 `|0`/`imul` 对齐必须显式 `.toInt()`；跨仓比对才发现的 |
| 播放端 `SPAWN_CONFIG_FIELDS` 严格 → 未知键抛异常 | 编辑器发射器用 `dx/dy/dz/ix` 当自定义字段，导致动画整条播不出（已按 A2 修） |
| 播放端有意不暴露 `this.delta` | 行为 codegen 改成按 `this.time` 差算 dt（`emit-compile.js` 的 `__fxLastT`） |
| `Float64Array.prototype.map` 返回数值数组 | 回调返回对象会被转成 NaN；要对象就用 `Array.from` |
| 探针（probe）自己写错会**伪装成产品缺陷** | 例：夹具 harness 没读 spawn 配置的 `position`，期望坐标全成 `[0,0,0]`，看着像播放端算错 |
| 采样器的 `jitter < 1` 会把每个三角形收缩成中间一小块 | 这是「立方体不像立方体」的根因；现在默认 `jitter = 0`（规则点阵） |
| 合成 `pointerup` 会被 OrbitControls 收到并抛 `undefined.x` | 走查里按下/拖动用真实事件，松手调导出的结束函数 |
| PowerShell 里 `node -e` 带引号/`&&`/反引号会炸；中文可能被 GBK 破坏 | 一律写临时 `.mjs` 再 `node` 它；改文件用 `edit` 工具或行级脚本（注意 CRLF） |

## 6. 验收纪律（本项目的要求）

每完成一个可独立验证的步骤：跑测试 → 更新 `docs/editor-v18-design.md` §18 状态与 `AGENT.md`
→ 提交（commit message 只写「修改目的 + 修改位置」）。**不写「已完成」三个字了事**：
§15 有一张「验收的对应证据」表，每条都要能指到「跑哪个命令、看哪一项」。无法完成的步骤要
记录阻塞原因与已完成的边界，**不留半接入状态**。
