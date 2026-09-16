# 项目结构索引（找文件看这里）

约定：**文件名 = 用途**。`effect-*` 是效果创作线，`*-layer/actions/params` 是它们的动作；
分不清是「通用逻辑」还是「某个域」的模块一律留在 `src/core/` 根（并在这里登记一行）。

```
src/
  main.js            入口与装配：面板接线、时间轴事件、开发桥 __pe
  core/
    effects/         效果创作线（阶段 1–5 的核心域，13 个模块）
      effect-model.js      效果/层数据模型与校验（v19）
      effect-actions.js    效果级动作：插入模板/空白、选中、id
      effect-layers.js     层动作：增删/排序/开关/换排布
      effect-behaviors.js  行为列表式（addBehavior/removeBehaviorAt/setBehaviorAt 等）
      effect-kf.js         属性关键帧轨道（建轨/打帧/采样/循环生成器）
      effect-params.js     参数模式表：常用/高级分组、行为参数
      effect-templates.js  内置模板（魔法阵/护盾）
      effect-export.js     效果 → .pdrawc 导出骨架与编译链
      effect-pack.js       效果包 .pdpack 打包/解析/导入
      effect-preview.js    多层效果预览（时间门控 + 混合上报）
      curve-presets.js     曲线预设（渐强/渐弱/呼吸/闪烁）
      script-layer.js      脚本层源码校验 + vars 映射
      placement-thumbs.js  排布缩略图（点阵数据 + canvas 绘制）
      timeline-effects.js  时间轴效果块几何（命中/取整/钳制）
    format/          文件格式与编解码（与播放端契约相关）
      pdrawc.js            容器编码/解码（纯二进制，v17）
      zip.js               store-only zip（.pdpack 容器）
      png.js               RGBA → PNG 纯计算编码（含 crc32）
      crypto.js            Ed25519 密钥/签名/验签/base64
      library-sign.js      资产库签名
      project-format.js    工程文件版本闸门/解析/序列化
    script/          脚本语言与预览运行时（编辑器侧的播放端镜像）
      script-lang.js       语言运行时 + process 字节码 VM（最大模块）
      lexical.js parser.js vec.js color.js  词法/解析/向量/颜色
      emitters.js emit-compile.js  发射器定义 + 发射器代码生成
      emitter-preview.js   单发射器预览
      preview-runtime.js   runProgramPreview（脚本层/发射器共用）
      curves.js easing.js easing-constants.js fastmath.js sample-program.js
      script-error-i18n.js 脚本错误本地化
    geom/            几何与采样（旧物体线在用）
      geometry-primitives.js sampling.js resample.js cam-math.js uv-eval.js rand.js
    —— 根目录：跨域/底层 ——
      constants.js        全局 state 与常量表（最底层，不依赖其它模块）
      i18n.js langs.js    语言与文案（键规范见 check-i18n-* 测试）
      palette.js theme.js 调色板与主题 tokens
      animation.js animation-eval.js  时间轴/关键帧求值
      cameras.js          相机数据模型
      procedural-textures.js  程序贴图生成（效果贴图库）
      audio-*.js          音频分析与播放
      generators.js       函数对象生成器（旧线 + 预览共用）
      objects.js object-eval.js object-registry.js edit.js presets.js modes.js features.js compile.js
                          旧物体线（阶段 3 时间轴重写时随 timeline-* 一并删除，见设计文档 0b）
      guide-prop-defs.js gizmo-layout.js device.js mesh-assets.js text-objects.js asset-library.js modal-hud.js 等
  scene/            three.js 场景：scene.js 场景装配、render.js 绘制、其它渲染工具
  ui/               面板与控件（按面板命名：effect-panel/timeline-*/texture-editor/welcome/...）
  io/               文件读写：io.js（工程/导出/效果包入口）、undo 等在 state/
  state/            可撤销状态（undo.js）
  interaction/      编辑模式交互（旧物体线）
```

分包原则（改动结构时的规则）：
1. 一个目录 = 一个域；模块放进目录当且仅当它的主要调用方都在该域内。
2. 跨域被广泛引用的底层模块（constants/i18n/palette/langs）永远留在 core 根。
3. 移动文件必须 `git mv`（保留历史），并同步更新所有导入路径（含测试与走查的动态路径）；
   四道门禁全绿后才能提交。