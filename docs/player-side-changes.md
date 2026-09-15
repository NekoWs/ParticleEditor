# 播放端未入库改动（导出补丁）

这些改动在**播放端仓库**里（`D:\Backup\IDEA Projects\ParticleDrawing`），已实测通过但一直没提交。
为了让它们不至于被构建清理/切分支冲掉，这里存一份可应用的补丁（**我没有擅自提交那个仓库**）。

补丁：`docs/player-side-changes.patch`（覆盖 15 个文件；字节数会随夹具再生成而变，不写死）

## 里面是什么

| 文件 | 改动 | 为什么 |
| --- | --- | --- |
| `src/main/kotlin/.../animation/script/ScriptRuntime.kt` | `hash32` 三个常量显式 `.toInt()`；`applySpawnConfig` 未知键存进 `fields` | ①Kotlin 里 `0x9e3779b9` 等超出 `Int` 范围、字面量是 `Long` → 算式变成 64 位，而编辑器是 32 位回绕：**两端 hash 不是同一个函数**（实测 `hash(0,56)` 0.0849 vs 0.3206，体素采样 278 vs 270 点）。②spawn 配置不接受自定义字段 → 发射器把 `dx/dy/dz/ix` 写进去时抛 `unknown spawn config field`，**带发射器的动画整条播不出来**（§10.5.2 A2） |
| `src/test/kotlin/.../ScriptRuntimeConformanceTest.kt` | `spawnConfigRejectsUnknownField` → `spawnConfigAcceptsCustomFields` | 旧契约是「未知键抛异常」，正是发射器动画播不出来的原因；A2 之后改成「存进 fields、可 `p.键名` 读写」 |
| `src/test/kotlin/.../EditorProgramConformanceTest.kt`（新） | 跨仓逐点比对测试 | 读自己仓库的夹具资源（不依赖编辑器路径），跑编辑器生成的程序并与编辑器预览逐点比对 |
| `src/test/resources/editor-fixture/*`（新） | 10 份夹具 + `index.txt` + `known-gaps.txt` | 由编辑器侧 `test/editor-fixture.test.js` 生成：四种采样 / 合并摆放 / 发射器 / hash 向量 / 行为 / 图编译 |

## 怎么应用

```powershell
cd "D:\Backup\IDEA Projects\ParticleDrawing"
git apply "C:\Users\16892\WebstormProjects\particle-editor\docs\player-side-changes.patch"
```

## 怎么验证（离线可跑）

```powershell
$env:JAVA_HOME = "C:\Program Files\Zulu\zulu-25"   # 系统默认 java 是 21，不改会挂
.\gradlew.bat --offline cleanTest test            # 全量 101 项
```
不加 `cleanTest` 时 Gradle 会报 `:test UP-TO-DATE` 而**不真的跑**。
