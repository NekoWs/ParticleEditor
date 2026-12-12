# ParticleEditor

[打开在线编辑器](https://nekows.github.io/ParticleEditor/) · [作者指南](docs/author-guide.md) · [ParticleDrawing 模组](https://github.com/NekoWs/ParticleDrawing)

从模板或空白工程开始，在时间轴上编辑粒子、拖尾、运镜和音频。保存 `.pdraw` 可以继续编辑，导出 `.pdrawc` 可以在游戏中播放。

当前编辑器可打开 v20 和 v21 工程，保存为 v21。导出的动画使用 [`.pdrawc` v24](docs/pdrawc-format.md)，需要支持该格式的 ParticleDrawing 版本。

## 本地开发

使用 Node.js 22，运行 `npm ci` 后执行 `npm run dev`。`npm run build` 生成静态站点到 `dist/`，可用 `npm run preview` 预览。

推送到 `master` 后，[GitHub Actions](https://github.com/NekoWs/ParticleEditor/actions/workflows/pages.yml) 自动构建并发布到 GitHub Pages。
