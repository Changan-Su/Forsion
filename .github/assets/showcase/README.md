# Showcase assets / 展示素材

Each README image in this folder is its own small example with its own sample data; they do not form one story. [forsion.net](https://forsion.net) uses the same screenshots. / 本目录的 README 配图每张都是一个独立的小例子，各用各的样例数据，不串成一个故事。[forsion.net](https://forsion.net/zh/) 用的是同一批截图。

## Product screenshots / 产品截图

Eight images per language, made from **v2.15.13** (`62f7b0a5`). `README.md` uses the `-en.webp` set and `README.zh-CN.md` the set without a suffix; interface language, notes, file names, conversations and widgets follow the language. / 每种语言八张，来自 **v2.15.13**（`62f7b0a5`）。`README.md` 用 `-en.webp`，`README.zh-CN.md` 用不带后缀的一套；界面语言、笔记、文件名、对话和小组件都跟着语言换。

| Asset / 素材 | What it shows / 展示内容 |
| --- | --- |
| `home.webp` / `home-en.webp` | Home: a note to pick up again, this week, today's tasks, a message from Muse. / 主页：接着写的笔记、本周日程、今日待办、卜算子的留言。 |
| `widgets.webp` / `widgets-en.webp` | Forsion widgets for the macOS desktop. / 放在 macOS 桌面上的 Forsion 小组件。 |
| `answer.webp` / `answer-en.webp` | Tangu's answer with a fee calculator, next to the page of the agreement it cites. / Tangu 的回答带一张费用卡，旁边是它引用的合同页。 |
| `dashboard.webp` / `dashboard-en.webp` | A trail-running dashboard with five custom widgets. / 五个自制组件拼成的越野跑仪表盘。 |
| `word.webp` / `word-en.webp` | Suggested edits to a Word document. / Word 稿子上的逐条修改建议。 |
| `muse.webp` / `muse-en.webp` | Muse asks about a terminal that does not match. / 卜算子发现航站楼对不上，来问你。 |
| `store.webp` / `store-en.webp` | The store window. / 商店窗口。 |
| `sandbox.webp` / `sandbox-en.webp` | A plugin Tangu wrote, running in a sandboxed Forsion. / Tangu 写的插件在沙箱里的 Forsion 跑起来。 |

The interface is real. Notes, conversations and messages are seeded sample data served by a scripted backend in an isolated home folder; no model was called and no personal data was used. The store window shows the public store listing as it was on 2026-12-24. The widgets are the app's own SwiftUI code (`ForsionWidget.swift`) rendered offscreen; the backdrop and the rounded plates behind them were added for the picture. The other images are plain window screenshots with no crop, frame or recoloring. They are taken with the "See-through sidebar" setting turned off: with system glass on, the sidebar is captured as half-transparent pixels and the page behind shows through. / 界面是真的。笔记、对话和消息是预置的样例数据，由脚本化的后端在隔离的 home 里提供；没有调用模型，没有个人数据。商店窗口是 2026-12-24 的公开商店列表。小组件由应用自己的 SwiftUI 代码（`ForsionWidget.swift`）离屏渲染，背景和圆角底板是为出图加的；其余都是窗口原样截图，不裁边、不加框、不调色。拍的时候关掉了设置里的「侧栏透出桌面」：开着系统毛玻璃时，侧栏会拍成半透明像素，网页的底色会透出来。

## Header image / 首图

`hero-en-light.png`, `hero-en-dark.png`, `hero-zh-light.png` and `hero-zh-dark.png` are stills of the forsion.net first screen (the ASCII tree and the slogan) with the navigation and buttons hidden, in light and dark. The READMEs pick one through `<picture>` and `prefers-color-scheme`. `social-preview.png` is the same scene at 1280 × 640 for the repository's social preview, which is uploaded in the repository settings. / 四张 `hero-*.png` 是 forsion.net 首屏（ASCII 树和 Slogan）去掉顶栏与按钮后的静帧，分浅色和深色；README 用 `<picture>` 按 `prefers-color-scheme` 选一张。`social-preview.png` 是同一画面的 1280 × 640 版，在仓库设置里上传作为分享预览。

[manifest.json](manifest.json) records dimensions, SHA-256 hashes, the source build and the capture method for each asset. / 清单逐图记录尺寸、SHA-256、来源构建和拍法。

## Earlier sets / 之前的几套

The v2.11 research-project set and the v2.14 book-fair set were removed from this folder and remain in git history. [`docs/showcase/capture.cjs`](../../../docs/showcase/capture.cjs) still reproduces the v2.11 scenes. / v2.11 研究项目和 v2.14 社区书展两套截图已从本目录删除，留在 git 历史里；[`docs/showcase/capture.cjs`](../../../docs/showcase/capture.cjs) 仍能复现 v2.11 的场景。

Messaging and the boundaries of each claim: [中文](../../../docs/showcase/messaging.md) · [English](../../../docs/showcase/messaging.en.md).
