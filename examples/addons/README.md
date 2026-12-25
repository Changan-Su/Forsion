# Build a Flashcards add-on · 闪卡拓展开发

[中文](#中文) · [English](#english) · [API 中文](../../docs/customization/plugin-development.md) · [API English](../../docs/customization/plugin-development.en.md)

## 中文

选一个目录作为起点。两者各有独立清单和入口，不需要 npm 构建。仅适用于支持拓展的 Forsion 桌面版。

| 目录 | 试用方法 | 读取和写入 |
| --- | --- | --- |
| [flashcards-read-aloud](flashcards-read-aloud/main.js) | 打开复习台，点「朗读」。翻面后再点可读答案。点「停止」结束。 | 只读取当前显示的文字。按中英文寻找系统本地语音。缺少对应声音时不会改用在线服务。 |
| [flashcards-anki](flashcards-anki/main.js) | 在命令面板运行「导出卡组到 Anki」。 | 读取当前智库中所有匹配的卡组，向拓展工作文件夹写入问答文本。即使是私人卡组也会导出。导出文件可能随智库同步。 |

### 第一次运行

1. 在桌面版安装并启用记忆闪卡 1.3.1 或更高版本。Forsion 2.15.1 起默认启用插件拓展。若关闭过，请在 设置 › 插件 › 已安装插件 打开「插件拓展」并重启。建议单独建测试智库。
2. 在造物中新建一个插件作品，把所选目录内四个文件放在项目根。保留许可证和声明。将清单中的 id 改为自己的唯一英文包名，更新中英文名称、简介和版本。不要改原插件的文件。原插件包名为 flashcards，商店安装名为 flashcard。extends.id 使用前者。
3. 用编程区的沙箱检查启动、缺少原插件时的提示和重载。准备好后点「在 Forsion 中加载」。这一步会在当前智库运行你的代码。不要同时启用同一包的本地副本和商店副本。
4. 在测试智库创建 quiz.deck.md，复制下方内容，在文件树打开一次。点击「复习本组」，试读题面，再翻面试读答案。测试导出时重复运行命令，确认已有文件没被替换。停用拓展后再次打开命令面板或复习台，检查命令或按钮已经消失。

```markdown
---
deck: Quick check
fsrs: {}
---

<!-- card:c1 -->
Q: Which number is smaller, 3 or 5?
A: 三比五小。
```

### 导出和排错

导出命令按工作文件夹实际配置写入，每个卡组一个 UTF-8 文件。重名时自动加序号，每个名称最多尝试 100 个位置。任一卡片缺题面或答案，整组跳过。需要支持限定智库且仅新建文件的桌面文件接口。若导出被跳过，请检查卡组格式、当前智库是否可写和同名文件数量。导出只保留问答，Markdown 按文本处理，不迁移复习进度或媒体资源。

在 Anki 导入 .anki.txt，分隔符选制表符，允许 HTML，选择双字段笔记类型，依次映射到正面、背面。先预览，再决定如何处理同一正面的重复笔记。换行使用 HTML 换行符，题面中的标签按原文显示。[Anki 文本导入说明](https://docs.ankiweb.net/importing/text-files.html)

### 打包并投稿

在本仓库根目录执行下方命令。需要 Python 3.9+。第一个命令打包两个原样示例。第二个打包你自己的目录，目录名要和新清单 id 一致。输出目录使用新目录，同名 ZIP 会重新生成。脚本仅收录 manifest.json、main.js、LICENSE、NOTICE。需要其他资源时请明确加入打包清单。

```sh
python3 examples/addons/pack.py ./out/addons
python3 examples/addons/pack.py ./out/my-build ./my-flashcards-addon
```

1. 复核打印的 SHA-256、版本、许可证和变更声明。使用新包名和自己的作品信息。原样示例仅供学习。不要上传智库、用户设置、凭据或测试资料。
2. 商店开通拓展投稿后，登录账户中心或桌面 Extend 的投稿入口，选笔记插件、ZIP，提交单个包进行检查。填写语言、平台、用途、数据范围、依赖及许可证。账户中心可能按清单 name 预填名称，请核对显示语言。包里的 LICENSE 不能代替表单许可，按作品实际许可选择。若是派生作品，如实填写来源和变更。商店入口未开放时只完成本地测试。
3. 核对预检识别为功能拓展，父项为实际的 Flashcard 条目。候选不唯一时核对作者和原始清单。缺少父项时联系管理员。遇到版本冲突请刷新并重新选择父项，避免沿用失效编号。
4. 核对无误后再正式投稿。审核通过会公开条目。若需更新，从原条目提交更高版本。原插件升级后检查挂接状态和两种语言的操作。两例都不读取原插件单独保存的数据，不需要把勾选该项当作安装条件。

## English

Choose one standalone folder. Neither needs an npm build. Use Forsion Desktop with plugin add-on support.

- [Read aloud](flashcards-read-aloud/main.js) reads the visible question or revealed answer. Select **Stop** to end playback. It looks for a local English or Chinese voice and reports unavailable voices without falling back to an online service.
- [Export to Anki](flashcards-anki/main.js) exports questions and answers from **all readable decks in the current vault**, including private decks. Its output folder may sync with your vault.

### Run locally

1. Install and enable Flashcard 1.3.1 or later. Plugin add-ons are on by default starting with Forsion 2.15.1. If you turned them off, go to Settings › Plugins › Installed plugins, turn on Plugin add-ons and restart. Use a test vault.
2. Create a plugin project in Creations. Copy the four files from one example into its root. Preserve LICENSE and NOTICE. Pick a unique package ID and update both names, descriptions and the version. Keep the base files intact. Use the manifest ID flashcards for extends.id. The store slug is flashcard.
3. Test startup, a missing base and reload in the Coding Studio sandbox. Select **Load into Forsion** to run in the current vault. Avoid running a second copy of the same package.
4. Copy the Markdown sample above into quiz.deck.md and open it once in the file tree. Start a review, read the question, flip and read the answer. Run **Export decks to Anki** twice and check the earlier file is unchanged. Disable the add-on and verify the command or button disappears.

### Check the export

The command creates one UTF-8 file per deck in the configured work folder. It tries up to 100 numbered name variants including the original. A missing question or answer skips the entire deck. Check the deck format, write access, name collisions and support for vault-scoped create-only writes if files are missing. Markdown is exported literally. Review schedules and media files are excluded.

Import the .anki.txt file into Anki with tab separation and HTML enabled. Choose a two-field note type and map the columns to Front and Back. Preview the results and check how duplicate fronts are handled. Line breaks use HTML breaks, and source tags remain literal. See [Anki text import](https://docs.ankiweb.net/importing/text-files.html).

### Package and submit

From the repository root, use the Python 3.9+ commands above. The first packages both examples. The second packages your project, whose folder name must match its manifest ID. Choose a fresh output directory. Same-name archives are rebuilt. Only manifest.json, main.js, LICENSE and NOTICE are included. Add any other required assets explicitly.

1. Check the printed SHA-256, version, license and change notices. Use your own ID and listing details. Exclude vaults, user settings, credentials and test data.
2. Once submissions are open, use Account Centre or Extend on desktop. Choose a note plugin and upload one ZIP for preflight. Describe language, platforms, behavior, data access, dependencies and license. Check the language of the prefilled name. Choose the applicable license in the form even when the ZIP includes LICENSE. Identify sources and changes for derivatives. Keep testing locally while submissions are closed.
3. Check that the result is a feature add-on for Flashcard. If several candidates appear, compare the author and base manifest. Contact an administrator for missing listings. Refresh and reselect the parent after a version conflict.
4. Submit only when ready for publication upon approval. Use the same listing and a higher version for updates. Recheck hooks and both languages after a base upgrade. Neither example needs permission to read separately stored base data.
