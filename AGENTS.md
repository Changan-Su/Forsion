# AGENTS.md

<!-- forsion-agents:begin -->
<!-- Generated from the Forsion workspace rules. Do not edit between these markers: change the source in the workspace and regenerate. -->

## 本仓地图

Forsion Genesis = 桌面产品家族源码仓（公开仓）：

- `tangu-agent/` — Tangu Agent 引擎（agent 循环、工具、技能、插件 API、TUI / standalone）
- `desktop/` — Electron 主进程 + 共享 React 渲染层 + 产品配置（`desktop/products/*.json`）；新 Forsion Desktop 就是它
- `web/`、`mobile/` — 网页端与 Android 端；Web 整份复用 desktop 的启动和 `Root`，Mobile 有自己的一份（见下文「三端功能同步」）
- `unit/` — Forsion Unit 插件宿主；`lcl/` — Space / View / Plugin 工作区引擎
- `docs/` — 用户与插件作者文档（插件手册中英各一份：`x.md` + `x.en.md`）

## 本仓门禁

- PR 上一律会跑：`node desktop/scripts/critical-contracts.cjs`（写死的契约测试清单，文件缺了也红）、`scripts/public-boundary.check.sh`（公开仓边界）。desktop / 引擎的全量 `npm test` 只在合进 main 后跑，所以**守护一条规矩的新测试要登记进 critical-contracts**，否则合并之后才会红。
- 常用：`cd desktop && npm run typecheck`、`npm run check:parity`（改 `main.tsx` / `Root.tsx` / 宿主门控后必跑）、`npm run e2e:editor`（改编辑器交互层）。
- 公开仓：提交、PR、注释、测试夹具里不写维护者的名字、本机路径和私有服务；私有插件与云端 worker 的代码不进本仓。

## 这份文件的来源

下面的段落从 Forsion 工作区的通用规矩导出，和维护者其他 Agent（Claude Code 等）读的是同一份。文中提到、本仓里没有的路径（`docs/Log/`、`harness-runs/`、`DESIGN.md`、`.claude/`）在工作区根目录下，也就是放本仓主检出的那一层；单独检出本仓时没有，跳过即可。

## 开发准则：Genesis 三端功能同步（必须遵守）

Web 整份复用 desktop 的启动 + `Root`（新功能自动到位）；**Mobile 各自重写了一份** `mobileEntry.tsx` / `MobileRoot.tsx` —— 在 desktop 的 `main.tsx` / `Root.tsx` 里新加一行，移动端不会自动跟上，且 typecheck 与 boot smoke 都抓不到（不是类型错、也不崩，只是静默少功能）。

改这两个文件、或在 `bootstrapEngine.tsx` 里新增 `window.tangu?.X` host 门控后，必须跑 `cd desktop && npm run check:parity`。红了二选一：移动端补上，或加进脚本的 `SKIP` / `KNOWN_GATES` 并**写清理由**。已接进 `build-desktop.yml` 的 test 门禁。

## 开发准则：Genesis 界面层（改 UI 前必读）

桌面端的设计语言正典 = 仓根 **`DESIGN.md`**：三轴主题模型（语言 `data-theme` × 主题色 `data-skin` × 背景色 `data-bg`，三套 token 两两不相交）、层级语汇、`backdrop-filter` 的物理边界、卡片描边纪律、悬浮输入区契约、以及几条**会静默出事**的 CSS 纪律（断点里的简写吃掉带变量的基础规则 / 同特异性覆盖块必须放文件末尾 / 全局禁写 `::-webkit-scrollbar`）。

- 改 Genesis 界面前先看 `DESIGN.md` §6「滚动条」、§7（CSS 纪律）与 §8（交付纪律）。
- 全局字体、字号、圆角及二级浮层遵循 [genesis-ui](.claude/skills/genesis-ui/SKILL.md) 与 DESIGN §3；六档界面角色不约束用户正文，新增 CSS 字号由 `check:uiscale` 检查。
- 数据库排版、菜单及记录页遵循 [genesis-database-ui](.claude/skills/genesis-database-ui/SKILL.md)，共享 DESIGN 的阅读标尺与现有 GUI 验收。
- **观感类改动（布局位移、材质、明暗、层级）交付前必须自查一张真实截图** —— 几何断言全绿 ≠ 看起来对，08-14 一轮里两次是截图才发现的。
- 界面层仪器清单在 `DESIGN.md` §8；`npm run check:cssvar` 是报告式（不阻断），改完断点样式跑一下。
- ⚠️ 别把 `forsion-ui` skill 当 Genesis 的规范：那套是 web 侧（server 静态页 auth / pay / docs-site / admin 与 Bluebird）的另一体系，token 不共享。

## 开发准则：Genesis View 内组件复用

Genesis 的层级口径为 Space → View → UI component；最后一层与 Amadeus 文档 Block、Dashboard Card 分工不同。
修改或新增 View 时先查 `lcl/README.md` 和 `docs/customization/ui-components.md`（后者位于 Genesis 仓内）。
无业务依赖的组件通过 `@lcl/components` 公共入口复用；模型目录等适配放应用层公共组件，不反向塞进 LCL。
已有组件缺插槽时补公共契约，不复制 View 私有 JSX/CSS。面向插件的复用走现有 `ctx.ui` DOM 挂载接口，
显式传递状态与回调，宿主负责禁用/重载清理。新增或改变公共组件须一起更新类型、插件作者手册、原生消费者与生命周期验证。
Chat Box 的基础组件供 Chat/Home/Coding 共用；会话编排留在 Composer2，提示表单使用 `components/chatbox`，插件使用 `ctx.ui.mountChatBox`。

## 开发准则：文案与命名双语（必须遵守）

**禁止交付只有中文的用户可见产物。**中文是两种界面语言之一，不是默认值。写下一个中文串之前先归类：

| 类别 | 怎么写 | 反例 |
|---|---|---|
| **落盘产物命名**（文件名、笔记/仪表盘/白板/数据库标题、文件夹名、写进文档的分区名、PDF 书签） | `translate('amadeus.default.*')` **跟随当前语言**，zh/en 都要有 | 调用点硬编码 `'未命名'` → 切英文照样生出 `未命名.md` |
| **模块作用域标签表**（命令注册表、列定义、选项数组、状态→文案映射） | 存 **key**，渲染期再求值。引擎 `Command.title` 支持 `() => string`，写 `title: () => translate('k')` | `const CMDS = [{ title: '新建笔记' }]` —— 模块加载即定格，**切语言纹丝不动** |
| **界面文案** | `const { t } = useI18n()` → `t('ns.key')`；非 React 代码用 `translate()` | JSX 里裸写中文 |
| **模型读取的**（系统提示、工具 `description`） | 英文（见 Tangu 提示词英文化那条） | — |
| **刻意留中文**（`console.*`/`log()` 开发日志、代码注释、测试夹具与断言、模糊搜索的中文/拼音 `keywords` 别名、语言切换器里的「中文」字样） | 照旧，不算违规 | — |

标识符（变量、函数、字段、CSS 类、i18n key、事件名、目录名）一律英文，不用拼音。英文文案要产品级：句首大写其余小写（`New dashboard` 不是 `New Dashboard`），`{var}` 占位符 zh/en 逐字一致。

**插件身份与升级目录（2026-10-21 用户定）**：新插件 ID 用英文，外部 manifest ID 匹配 `^[a-z0-9][a-z0-9-]{0,63}$`；已有发布身份保持稳定，界面显示名可中文。新的默认资料目录用 `Plugins/<生效插件 ID>`，商店的 `market-<UUID>` 身份不可替换成裸 manifest ID。取目录用 `ctx.app.workFolder()`；自定义偏好优先。旧数据由插件按业务 schema 接入宿主一次迁移协议，保留原件和每库完成日志，不盲改安装目录或用新空目录遮住旧数据。完整契约以 `docs/Function/生态内容制作指南.md`「工作文件夹」与 Genesis 内置 `forsion-plugin` skill 为准。


**为什么必须成对提交 zh/en**：`translateIn` 的回退链是 `en[key] ?? zh[key] ?? key` —— 只加 zh 忘了 en **不报错、不崩、不红**，只是在英文界面下原样渲染中文，人工基本抓不到。

**仪器**：`desktop` 的 `frontend/src/i18nCoverage.test.ts`（已进 `npm test`）钉三条：zh/en 键集一致、en 值不含汉字、源码用到的字面量键都在字典里；组件里模块级 `registerMessages` 片段也一并扫。**红了别来加豁免，去补 en 词条。**

## 开发准则：界面语言按 IP / 系统语言自适应

各端首屏语言判定统一为：**① 用户手选（持久化，永不覆盖）→ ② 系统语言 `zh-*` → ③ IP 区域（CN=zh，其余=en）→ ④ 回落系统语言**。① ② ④ 同步，③ 首次异步探测 `/api/auth/region` 后缓存进 `forsion_region`，所以首屏不等网络、也不会闪。

- **③ 存在的唯一理由**：只看系统语言会把「国内用户跑英文系统」判成英文界面（今天他们拿到的是中文），IP=CN 兜住这条回归。别因为「系统语言就够了」把它删掉。
- **异步那侧必须复用同一优先级**:`correctLocaleByRegion` 开头要 `if (systemLocale() === 'zh') return`,否则「中文用户出国」会在启动一秒后被 IP 翻成英文(已犯过)。
- ⚠️ **改语言默认值会掀翻 UI 台架**:app 从此在英文系统机器上默认英文,而台架全按中文文案选元素 → 全线假红。钉语言的姿势是实测出来的:Electron 台架用 `--lang=zh-CN`(有效);**浏览器台架的 `chromium.launch({args:['--lang=…']})` 无效**,必须用 `newPage({ locale: 'zh-CN' })`;vitest 由 `vitest.config.ts` 的 `setupFiles` 全局钉 zh。

## 开发准则：读写用户数据（10-28 借鉴 magpie，用户定）

- **默认值不覆盖用户设过的值**：升级、迁移、播种时只填用户没设过的项，用户改过的（哪怕改成和缺省一样）原样留着。
- **读失败 ≠ 空**：配置、白名单、状态文件读不到或解析不了时，当「不知道」处理，不能当空列表往下走，更不能据此写回覆盖（Windows 断电后配置成零字节就是这么丢的）。白名单读失败按拒绝处理。
- **隐私豁免按值在协议里的位置判，不按字段名**：哪些地方要脱敏 / 豁免，按出站的整包结构算（工具参数、回复正文、系统提示各是什么位置），一条按字段名写的豁免会让同名的工具参数原样发出去。

## 调试铁律（修 bug 必读）

1. **二振出局**：同一症状的修复**第二次**被报「依旧在」，立即冻结改码——先建可复现的观测（harness / 探针 / 时间线采样），拿到失败的实证再动手。修不中的原因往往是多个故障叠加，纸面推理只能验证想到的路径，枚举不了没想到的。
2. **「没生效」先查管道**：源码里改动还在？构建产物比改动新？用户启动的是哪个实例（安装版 / dev / preview）？三连确认之前不许怀疑代码本身。
3. **理论必须覆盖全部症状**：用户报了三个现象，你的根因解释不了其中任何一个，就是理论不完整，不许开修。模糊的那句抱怨（"其他 XX 也有问题"）是约束条件，不是噪音。
4. **能自动验证的，禁止以「重启试试」交付**：先自己拿到绿灯（相关 e2e / 单测），再给用户。Amadeus 编辑器交互层改动必跑 `desktop` 的 `npm run e2e:editor`（只覆盖 v3 块编辑器 `amadeus/blocks/markdown`）；改 v4 统一编辑器 `amadeus/unified/` 时跑对应的 `check:unified*` / `check:table` / `check:canvas` / `check:dragdel` / `check:spellctx`，页面级用 `node scripts/e2e-editor.cjs --check=unified-page`。
5. **修完留下仪器**：本次建的复现手段收进仓库（scripts/ + 文档一行），下次从「跑脚本」开始，不从「重新推演世界」开始。

长版协议（含各阶段具体做法）：`/bugfix-protocol` skill。

## 开发准则：AI 行为改动必须过真模型 live 台架（必须遵守）

假引擎（`desktop/scripts/lib/stub-engine.cjs`）与 `vi.fn` 模型只证「渲染 / 编排把事件接对了」，证不了模型配不配合、记忆记没记住、Muse 产不产出。凡改到 **agentLoop / 提示词 / 工具定义 / Historian / 记忆（候选·Dream·回忆）/ Muse / 审批 / 压缩** 的改动，交付前必须跑：

```bash
cd tangu-agent && npm run build && node ../../harness-runs/archive.mjs run --label "<为什么跑>" -- --only chat,tool,muse
```

真 standalone 引擎 × Codex 直连（**10-05 用户定：真模型一律用 GPT 6 Luna；Grok 不再跑**。归档工具在台架参数里没有 `--model` 时自动补 `codex/gpt-6-luna`；绕过它直接 `npm run live:harness` 时脚本内置缺省仍是 `codex/gpt-5.6-luna`，必须自己带 `--model codex/gpt-6-luna`。软链 `~/.forsion-dev/provider-auth.json` 的订阅登录，用户已授权烧这份额度）× 隔离 home。`--` 后面是台架自己的参数：只跑相关子集用 `--only chat,tool,muse`，Muse 三档用 `--muse-mode ask|agent|auto`；不带 `--only` 就是全套缺省场景。桌面壳那半（渲染层与真引擎的接线）走 `desktop` 的 `npm run e2e:planlive`（CDP 附着已跑着的 dev 实例）。`bugfix-protocol` / `gui-verify` / `forsion-release` 三个 skill 里都已挂上这一步。假引擎绿而 live 没跑 = 未验证，日志里要如实写「未跑 live」，不许再写「真机待验」交付。

**台架数据一律进仓根 `harness-runs/`（10-05 用户定，必须遵守）**：上面那条命令跑完会把这次运行收进 `harness-runs/<日期>/<时分秒>-<场景>/` —— `raw/`（台架原样的 `report.md` / `results.json` / `engine.log` / 证据文件）加一份给人读的 `报告.md`（为什么跑、哪版代码、哪个模型、每个场景过没过、模型原话、和上一次比），并重建 `INDEX.md`（运行一览）与 `SCENARIOS.md`（按场景看历史）。`--label` 必填，写清为什么跑；负对照加 `--kind neg`、没有这次改动的旧代码加 `--kind base`（照样归档，但不计数、不当「上一次」）。在 worktree 里跑时把 `../../harness-runs` 换成仓根的路径；已经跑完没归档的用 `archive.mjs add <产物目录> --label … --repo <被测检出>` 补。回复和日志里引用归档后的 `报告.md`，不引用临时目录；同一件事跑了多次（正式 / 负对照 / 基线）时，在当天的日期文件夹里另写一份白话汇总。隔离 home（对话库、`config.json`）不进归档。用法见 `harness-runs/README.md`。

## 开发准则：并发与评审（精简路线，09-28 用户定；ultracode 开着也照此）

- **同时运行的 subagent ≤5**。任务多就往一个 subagent 上多合并几包，不按包数铺开；派之前先问「这一步的产出会不会改变决定 / 代码」，不会就不派。
- 主会话能改的直接改；需要并行时**每包只配一个实施者**，不设「实现 → 评审 → 返修 → 复审」多轮环。评审给出的问题按「是否数据丢失 / 新回归」筛，确有必要才返修一次。
- **评审用 Codex**：`codex exec --skip-git-repo-check --sandbox read-only -m gpt-6.2-sol -c model_reasoning_effort=xhigh --output-last-message <out.md> "$(cat <prompt.md>)" < /dev/null`（11-18 起 GPT 6.2 Sol xhigh；codex 取 ≥0.170 为下限（0.170.0 实测 OK，0.160.0 报 400「not supported when using Codex with a ChatGPT account」，措辞像账号问题实为版本旧，本机没升时用 `npx -y @openai/codex@0.170.0 exec …` 顶上）；后台跑必须 `< /dev/null`；prompt 以评审指令开头，后接只含本任务改动的聚焦 diff）。实施过程中只有**写盘协议改动**（CAS / IPC 写路径 / 序列化落盘 / 回灌 / Agent 写文件）才加复核；非琐碎代码改动**交付前**跑一次聚焦评审，结果与处理写进回复和日志。纯文档 / 配置不用。
- 每轮只跑**相关**测试；**全量门禁只在合并时跑一次**，绝不几个 agent 并行跑全量。
- 功能分支自己 push，**PR 上的快检查绿了**才算交付；不推 tag、不部署生产、不直推 main（这三件要用户点头）。Genesis 的 Windows 探针（`probe-*windows*`）10-23 起不在 PR 上跑，只在合进 main 后跑和手动触发，交付不等它们；发版前看一眼 main 上它们最近一次的结果（`gh run list -b main -L 50`）。workflow 的 `push` 触发一律只认 main，PR 交给 `pull_request`。
- **疑似要 Windows 的验证提 GitHub issue，交给 Windows 环境里的 agent 跑**（10-23 用户定）：不为它新写 Windows CI 探针，也不靠「改一下、跑一轮 Windows CI」来回试。**安卓任务也一律交给 Windows**（11-27 用户定）：issue 标题 `Windows 接手：…`，写法照 #922 / #928；那边的模拟器只能跑 x86_64，只能在 arm64 上做的项要写明退路。

## 文档维护（必读）

`docs/` 下有三套文档：`Log/`（开发日志，每次开发后必写）、`Bugs/`（Bug 记录 + `Bug-Index.md`）、`Function/`（功能文档 + `Function-Index.md`）。后两套只在用户明确要求时写，写完更新对应的 Index。

### Log — 开发日志

- 完成功能、修 bug、重构后，**回复用户之前**追加到当天的 `docs/Log/v{version}_{YYYY-MM-DD}.md`（没有就新建，版本号沿用最新的文件名）。琐碎改动（typo、格式）不写。**最常犯的错就是忘了写。**
- 用 `node .claude/scripts/closeout.mjs` 写，`--help` 会打印条目模板、难度五维评分表，以及耗时 / 往返 / 打回 / 署名的口径。条目结构 = `## {日期} — {简要描述}` + `### 变更` + `### 备注`（修订旧实现时写「> 修订：{日期} — {旧条目标题} — 改了什么」）+ **必需的** `### 度量`。
- 度量：难度五维各 0-20，分项相加，别凭感觉给总分。`耗时：{auto}` 由脚本按会话记录填（耗时、往返、调用数、上下文中位、折算 token），打回次数自己数；一次会话连做几件事，用 `--since` 分开记。没有会话记录（Codex 等）就照实手写，不知道就写「未记录」，禁止编造。署名写实际执行的模型，多模型协作主写在前，不确定写「未知」。
- Log 写比 commit 高一层的上下文，别复制 commit message；只追加，不改写、不删旧条目；语言跟随现有文档（中文）。
- git 提交消息不加 `Co-Authored-By` 等工具署名尾行（度量里的署名照写模型名）。

<!-- forsion-agents:end -->
