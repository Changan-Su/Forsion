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

## 开发准则：Genesis 三端功能同步

Mobile 各自重写了 `mobileEntry.tsx` / `MobileRoot.tsx`：desktop 的 `main.tsx` / `Root.tsx` 新加的东西移动端不会自动跟上，typecheck 也抓不到。改这两个文件或在 `bootstrapEngine.tsx` 新增 `window.tangu?.X` 门控后跑 `cd desktop && npm run check:parity`（CI 也跑）；红了要么移动端补上，要么加进 `SKIP` / `KNOWN_GATES` 并写清理由。

## 开发准则：Genesis 界面层

设计语言正典 = 仓根 **`DESIGN.md`**；改界面前先看 §6 里的「滚动条」小节、§7 CSS 纪律、§8 交付纪律（先 `grep -n '^##'`）；颜色按「Genesis 选色」的表取。字号 / 圆角 / 浮层遵循 [genesis-ui](.claude/skills/genesis-ui/SKILL.md)，新增 CSS 字号跑 `npm run check:uiscale`；数据库界面遵循 [genesis-database-ui](.claude/skills/genesis-database-ui/SKILL.md)；改断点样式跑 `npm run check:cssvar`（报告式）。`forsion-ui` skill 是 web 侧另一体系，不适用。

刚发生的变化要动一下（换页、出结果、挪位置、列表依次出现、进度、内容晚到、正在处理），按 `DESIGN.md`「动效」做；插件自己画的界面同样适用，细则见 `tangu-agent/skills/forsion-plugin/references/motion.md`。

观感类改动（布局位移、材质、明暗、层级）交付前自查一张真实截图，几何断言全绿不代表看起来对。

## 开发准则：Genesis 选色

写颜色先判断要表达什么，按下表取 token。旁边的旧写法不作数：存量里的手工混色和主题色本色记在 `desktop/scripts/colorrole-ledger.json`，只减不增。

| 要表达什么 | 用 | 不这样写 |
|---|---|---|
| 主按钮、发送 | `--action-fill` + `--on-action`，悬停 `--action-fill-hover` | 同一操作区放两个实心按钮 |
| 选中项的淡底 | `--accent-wash` / `--accent-tint`，字用 `--text` | `color-mix` 手工混主题色 |
| 主题色的字、实心小记号（运行圆点、单系列图形） | `--accent-ink` | `--accent` 本色 |
| 主题色的线（选中条、强调描边、下划线、新画的焦点框） | `--accent-line` | `color-mix` 手工混主题色 |
| 链接、双链、文件引用 | `--signal` | 常驻下划线 |
| 拖放落点 | `--signal-line` | |
| 悬停 | `--hover-line`，底色用 `--overlay-*` | 主题色或强调色的边框 |
| 警告、危险、未读数 | `--warning` / `--danger` | 拿强调色代替 |
| 数据本身的颜色 | 数据源色（日历色、标注色） | |

- 新界面没有被点名时：新画的记号、选中条、焦点框跟主题色，强调色只用于链接和落点。复用现成控件（开关、勾、`--sel-line` / `--sel-fill` 的选中框）照它原来的颜色。要把强调色用到别处，先出分批 demo 让用户点名。
- 已点名的例外写在仓根 `DESIGN.md`「主题色色阶与强调色」和「开发者选色示例」：主页和 Dashboard 的记号与焦点、会话行尾「等你」、思考档位条。来由也在那里。
- 提示色读 `--signal`，不按 `data-skin` 写死，不自配一支。
- `npm test` 里的 `check:colorrole` 拦四种新增写法：`--accent` 本色、手工混主题色或强调色、悬停时的彩色边框、组件样式里的 `[data-skin]`。确有理由的例外写进台账并写明理由。

## 开发准则：Genesis View 内组件复用

层级 Space → View → UI component（不同于 Amadeus 文档 Block、Dashboard Card）。改或新增 View 先查 `lcl/README.md` 和 `docs/customization/ui-components.md`（后者位于 Genesis 仓内）。无业务依赖的组件走 `@lcl/components` 公共入口；模型目录等适配放应用层公共组件，不反向塞进 LCL；缺插槽就补公共契约，不复制 View 私有 JSX/CSS。插件复用走 `ctx.ui` 挂载接口，显式传状态与回调，宿主负责禁用 / 重载清理；新增或改变公共组件，一起更新类型、插件作者手册、原生消费者与生命周期验证。Chat Box 基础组件 Chat/Home/Coding 共用，会话编排留在 Composer2，提示表单用 `components/chatbox`，插件用 `ctx.ui.mountChatBox`。

## 开发准则：文案与命名双语

用户可见的产物要中英双语。写中文串前先归类：

| 类别 | 怎么写 | 反例 |
|---|---|---|
| 落盘产物命名（文件名、笔记 / 白板 / 数据库等标题、文件夹、写进文档的分区名、PDF 书签） | `translate('amadeus.default.*')`，跟随当前语言 | 硬编码 `'未命名'` |
| 模块作用域标签表（命令注册表、列定义、选项、状态→文案） | 存 key，渲染期求值：`title: () => translate('k')` | `const CMDS = [{ title: '新建笔记' }]` —— 模块加载即定格，**切语言纹丝不动** |
| 界面文案 | `useI18n` 的 `t('ns.key')`；非 React 用 `translate()` | JSX 里裸写中文 |
| 模型读取的（系统提示、工具 `description`） | 英文 | 中文工具描述 |
| 刻意留中文（`console.*`/`log()` 开发日志、注释、测试夹具与断言、中文 / 拼音搜索 `keywords`、语言切换器的「中文」） | 照旧 | — |

标识符（变量、函数、字段、CSS 类、i18n key、事件名、目录名）一律英文，不用拼音。英文文案要产品级：句首大写其余小写（`New dashboard` 不是 `New Dashboard`），`{var}` 占位符 zh/en 逐字一致。

**插件身份与目录（2026-10-21 用户定）**：新插件 ID 用英文，manifest ID 匹配 `^[a-z0-9][a-z0-9-]{0,63}$`；已发布身份不改（商店 `market-<UUID>` 不换成裸 ID），显示名可中文。默认资料目录 `Plugins/<生效插件 ID>`，用 `ctx.app.workFolder()` 取、自定义偏好优先；旧数据按业务 schema 接宿主一次迁移协议，保留原件和每库完成日志，不盲改安装目录、不用空目录遮住旧数据。正典 `docs/Function/生态内容制作指南.md`「工作文件夹」。


仪器：`desktop` 的 `frontend/src/i18nCoverage.test.ts`（`npm test` 内）。红了补 en 词条，别加豁免。

## 开发准则：界面语言按 IP / 系统语言自适应

首屏语言：**① 用户手选（持久化，永不覆盖）→ ② 系统语言 `zh-*` → ③ IP 区域（CN=zh，其余=en）→ ④ 回落系统语言**；③ 异步探测 `/api/auth/region` 后缓存进 `forsion_region`，首屏不等网络。

- 语言判定只用这三处实现，不在业务页面里另写一份。
- ③ 别删：它兜住「国内用户跑英文系统」被判成英文。
- 异步侧同一优先级：系统语言是 zh 就不按 IP 改（`localeResolve.test.ts` 钉着）。
- 改语言默认值会让按中文文案选元素的台架全线假红；钉语言：Electron `--lang=zh-CN`，浏览器 `newPage({ locale: 'zh-CN' })`，vitest 由 `setupFiles` 钉。

## 开发准则：读写用户数据（10-28 借鉴 magpie，用户定）

- **默认值不覆盖用户设过的值**：升级、迁移、播种只填用户没设过的项，改过的（哪怕和缺省一样）原样留着。
- **读失败 ≠ 空**：配置、白名单、状态文件读不到或解析不了，当「不知道」，不当空列表往下走，更不据此写回覆盖（Windows 断电后配置成零字节就是这么丢的）。白名单读失败按拒绝处理。
- **隐私豁免按值在协议里的位置判，不按字段名**：按出站整包结构算（工具参数、回复正文、系统提示），按字段名写的豁免会让同名工具参数原样发出去。

## 调试铁律

1. **二振出局**：同一症状的修复第二次被报「依旧在」，冻结改码，先建可复现的观测（harness / 探针 / 时间线采样）拿到失败实证。
2. **「没生效」先查管道**：源码改动在不在、构建产物是否更新、用户跑的是哪个实例（安装版 / dev / preview），三连确认前不怀疑代码。
3. **理论必须覆盖全部症状**：有一个现象解释不了就不许开修；模糊的那句抱怨也是约束。
4. **能自动验证的，禁止以「重启试试」交付**：先自己拿到绿灯（相关 e2e / 单测），再给用户。Amadeus 编辑器 v3（`amadeus/blocks/markdown`）在 `desktop` 跑 `npm run e2e:editor`；v4（`amadeus/unified/`）跑对应的 `check:unified*` / `check:table` / `check:canvas` / `check:dragdel` / `check:spellctx`，页面级 `node scripts/e2e-editor.cjs --check=unified-page`。
5. **修完留下仪器**：本次建的复现手段收进仓库（scripts/ + 文档一行），下次从「跑脚本」开始，不从「重新推演世界」开始。

长版：`/bugfix-protocol` skill。

## 开发准则：AI 行为改动过真模型 live 台架

假引擎与 `vi.fn` 模型证不了模型配不配合。改到 **agentLoop / 提示词 / 工具定义 / Historian / 记忆（候选·Dream·回忆）/ Muse / 审批 / 压缩**，交付前跑：

```bash
cd tangu-agent && npm run build && node ../../harness-runs/archive.mjs run --label "<为什么跑>" -- --only chat,tool,muse
```

- 真模型一律 `codex/gpt-6-luna`（10-05 用户定）。归档工具在台架参数里没有 `--model` 时自动补 `codex/gpt-6-luna`；绕过它直接 `npm run live:harness` 时脚本内置缺省仍是 `codex/gpt-5.6-luna`，要自己带 `--model codex/gpt-6-luna`。用户已授权烧 `~/.forsion-dev/provider-auth.json` 的订阅额度。`--only` 选子集、`--muse-mode ask|agent|auto`；桌面壳接线走 desktop 的 `npm run e2e:planlive`。
- 假引擎绿而 live 没跑 = 未验证，日志写「未跑 live」，不许写「真机待验」交付。
- 数据一律进仓根 `harness-runs/`（10-05 用户定）：`--label` 写清为什么跑，负对照 `--kind neg`、旧代码基线 `--kind base`；worktree 里把 `../../harness-runs` 换成仓根路径；漏归档的用 `archive.mjs add <产物目录> --label … --repo <被测检出>` 补。回复和日志引用归档后的 `报告.md`，不引用临时目录；同一件事跑多次，当天日期文件夹另写白话汇总。

## 开发准则：并发与评审（ultracode 开着也照此）

按命中的最高一档走，必跑项按 `docs/ToBeImproved/验证流程瘦身_2026-12-12/方案.md`「分档」取并集：L0 纯文档（被程序读的除外）、L1 说得出 `路径:行号` 且 ≤2 个文件的小改，当前会话直接改；L2 功能级，一个实施者从读码做到 PR 绿（被开出来写码的 Opus 会话自己就是实施者，直接写，不再派 `impl`，大范围找代码才用 `Explore`），同一文件的连续修改不拆包，Codex 评一轮；L3 碰到会丢用户内容的写盘、同步协议、权限、计费、已有数据迁移、AI 行为，同 L2，实施者用 high；新增一个带缺省值的设置项算 L2。界面功能照该方案「界面功能固定清单」，清单外的不跑。

- 掌舵只一层，交接写任务文件，不靠会话链转述。L1 / L2 的方案定了就在本会话做完（Fable 派 `impl`，Opus 自己写），不另开实现会话；本会话上下文已超 250k 才另开。同时运行的 subagent ≤5，产出不改变决定就不派。
- 评审用 Codex（codex ≥0.170）：`codex exec --skip-git-repo-check --sandbox read-only -m gpt-6.2-sol -c model_reasoning_effort=xhigh --output-last-message <out.md> "$(cat <prompt.md>)" < /dev/null`（后台跑必须 `< /dev/null`；prompt = 评审指令 + 只含本任务改动的 diff，让它全报，我们自己筛；diff 里有注释、文档、提示词或文案的，把 `.claude/skills/forsion-prose/SKILL.md` 附进 prompt，让它按规则一、二一并审）。
- 止损：评一次、返修一次，之后只修丢数据或越权的，其余记进 PR；返修后又报新的严重问题就停手写不变量，第三轮还有交用户。写盘协议改动（CAS / IPC 写路径 / 序列化落盘 / 回灌 / Agent 写文件）实施中加一次复核。结果写进回复和日志。
- 修的过程只跑相关测试；Genesis 的 L1 / L2 不在本机跑类型检查和构建，交给 PR 检查；全量、live、真窗口体验只在最终代码上跑；负对照只做设计明列的。PR 等待和 vrun 见该方案「第一批」。
- 功能分支自己 push，PR 快检查绿了才算交付；推 tag、部署生产、直推 main 要用户点头。workflow 的 `push` 触发一律只认 main，PR 交给 `pull_request`。Genesis 的 Windows 探针（`probe-*windows*`）只在 main 跑，交付不等，发版前看 `gh run list -b main -L 50`。
- Windows 验证和安卓任务提 GitHub issue 交 Windows agent：标题 `Windows 接手：…`，照 #922 / #928；那边只有 x86_64 模拟器，arm64 才能做的写明退路。不为此新写 Windows CI 探针、不来回跑 CI 试。
- Genesis 合并前看 PR 上 `unit-tests` 全量，本地全量只在 CI 没出结论时补；base 前移先重跑。

## 文档维护

`docs/` 下 `Log/`（开发日志）、`Bugs/`（+ `Bug-Index.md`）、`Function/`（+ `Function-Index.md`）；后两套只在用户明确要求时写，写完更新 Index。

- 完成功能、修 bug、重构后，回复用户之前追加到当天的 `docs/Log/v{version}_{YYYY-MM-DD}.md`（版本号沿用最新文件名），琐碎改动（typo、格式）不写。
- 用 `node .claude/scripts/closeout.mjs` 写（`--help` 有模板、难度评分与度量口径）；`### 度量` 要写；没有记录就照实写「未记录」，不编；署名写实际执行的模型。
- Log 写比 commit 高一层的上下文，别复制 commit message；只追加，不改写、不删旧条目；语言跟随现有文档（中文）。
- 写注释、文档、方案、PR 描述、提示词、文案：先保住每个事实再删修饰，不写只有当时会话看得懂的话（「决定 3」「第 4 期」「以前是」「评审时否了」「用户定」）；细则见 `forsion-prose` skill。
- git 提交消息不加 `Co-Authored-By` 等工具署名尾行。

<!-- forsion-agents:end -->
