# forsion-sample-bundle — 捆绑包(bundle)开发模板

**捆绑包 = 一个 Forsion 桌面插件目录,内嵌引擎侧/跨域内容,装一处全就位。**
解决的痛点:此前「插件 + Agent + 技能 + Space」要分装三四处目录、靠 install 脚本铺;
现在整包拷进 `~/.forsion/plugins/<id>/`(或商店一键装)即可。
2026-07-25 起,捆绑包是新扩展的**默认推荐形态** —— 只发一类内容也可以用此布局,之后加层零迁移。

## 结构(全部子目录可选,按标志文件识别)

```
sample-bundle/
├── manifest.json                 ← bundle 标志 = 普通 Forsion 插件 manifest(无新增字段)
├── main.js                       ← UI 部分(可省:纯捆绑包无 UI 也合法,宿主按 no-op 处理)
├── check.mjs                     ← 宿主同构自检(node check.mjs)
├── extension-check.mjs           ← 和 check.mjs 一起复制 / Copy with check.mjs
├── tangu-plugins/                ← 内嵌引擎插件(标志:tangu-plugin.json)
│   └── sample-bundle-tool/
│       ├── tangu-plugin.json
│       ├── src/index.ts          ← 对核心仅 import type;运行时全走 ctx.sdk
│       ├── types/tangu-agent.d.ts ← 类型契约(与 forsion-sample-plugin 同一份,勿改)
│       └── dist/index.js         ← 已提交的构建产物(装包免构建)
├── agents/                       ← 内嵌 Agent(标志:config.toml)
│   └── sample-bundle-agent/
│       ├── config.toml
│       ├── SOUL.md
│       └── skills/sample-bundle-skill/SKILL.md   ← agent 级技能:指纹自愈(见下)
├── spaces/                       ← 内嵌 Space(标志:space.json)
│   └── sample-bundle-space/space.json
└── README.md / CHANGELOG.md      ← 设置详情页会渲染
```

模板的 `toolbar` 和 `data-ext="toolbar"` 指向视图内专供拓展使用的一行，默认没有按钮。要和现有按钮放在同一行，请用宿主头行的 `view.<viewId>.actions`。
The template reserves `toolbar` and `data-ext="toolbar"` for add-ons in an initially empty row inside the view. To join the existing buttons, use the host header position `view.<viewId>.actions`.

## 宿主怎么识别(零注册表,全靠标志文件)

| 内容 | 谁识别 | 机制 |
|---|---|---|
| 根 manifest.json + main.js | Forsion 桌面 | 与普通 Forsion 插件完全一致 |
| `tangu-plugins/<pid>/` | Tangu 引擎 | 追加进插件搜索根,**原地加载**(优先级最低:顶不掉首方/用户手装的同 id) |
| `skills/<slug>/`(包根,本模板未用) | Tangu 引擎 | 追加进全局技能扫描根(内置 < bundle < 用户,同 id 用户胜) |
| `agents/<slug>/` | Tangu 引擎 | 人格面启动/重扫时**播种一次**到 `tangu/agents/`(已存在永不覆盖);其 `skills/` 例外,走**指纹自愈** |
| `spaces/<slug>/` | Forsion 桌面 | spaces:list 汇入,随插件启停显隐(用户目录同 id 优先) |

## 三种生命周期(务必理解再发包)

- **随包**(引擎插件、Space):父插件禁用 → 内嵌引擎插件被级联关闭、Space 收起;卸载父插件 → 一并消失。
- **播种一次**(Agent 的**人格面**:config.toml / SOUL.md / Library / MEMORY):首次发现拷入引擎成为**活体**
  (有自己的 MEMORY/LOG);包升级**不覆盖**用户已改的 SOUL/记忆,卸载包也**保留** agent(用户可在 Agents 页手动删)。
  因此 onboarding 里**不要**再 recommends 自家已内嵌的 agent/skill(会引导去商店重复装)。
- **指纹自愈**(Agent 的 `skills/`,2026-08-25 起):「播种一次」的**唯一例外**。每次启动比对指纹 ——
  用户没动过的技能副本跟着包更新,动过的(含无指纹的老副本)保护不覆盖并在引擎日志里报出来。
  没有这条,你改了 agent 技能的 SKILL.md,已装机器上永远看不到。

## 能力该放哪一层(2026-08-24 拍板)

**动作性能力住引擎侧,渲染端命令只做导航。**注册 `registerCommand` 前先问:这是导航(开视图)还是动作
(带参数、能 headless 跑完)?动作放进 `agents/` + `skills/` —— 人点工作台、聊天 agent `delegate`、
自动化 `agent_run` 三个入口共用同一条管线,零通道基建。详见内置技能「Forsion 扩展开发」的**通用纪律 5** 与
`docs/Function/生态内容制作指南.md` 的「动作性能力住引擎侧」一节;真实范例见下面「发布」一节的青鸟。

## 前置条件示范(onboarding.requires,2026-09-21 起)

manifest 的 `onboarding.requires` 写了一条 `{ "kind": "setting", "key": "nickname" }`:「打个招呼」不知道怎么称呼你就不工作,
所以它是**闸** —— 宿主实测 `plugin.sample-bundle.nickname` 是否非空且 ≠ 声明的默认值(`main.js` 里 `registerSetting` 的
`default: ''`),没填才弹检查卡、挂「待引导」徽标;填了徽标自己消失,没有「完成设置」按钮。

- 只为「不做就不工作」的东西写 `requires`;用法说明留在 `steps` 与本 README,不写励志句。
- 另两类:`{ "kind": "permission", "id": "microphone" }`(系统授权)与 `{ "kind": "check", "id": "…" }`
  (配 `ctx.registerReadiness?.({ id, label, check })`,拿不准回 `'unknown'`)。完整契约见
  `docs/Function/生态内容制作指南.md`「前置条件与使用说明」节。
- `check.mjs` 断言 requires 里的 setting key 都注册过、default 为空串 —— 漏注册宿主会永远显示「暂时无法检查」。

## 开发循环

1. 改代码。内嵌引擎插件构建:`cd tangu-plugins/sample-bundle-tool && npm i && npm run build`;
   没有本地 node_modules 时可借 Genesis:`../../../../Forsion-Genesis/tangu-agent/node_modules/.bin/tsc -p .`。
2. 自检:`node check.mjs`(UI 部分)+ 引擎部分 `tsc --noEmit`。
3. 整目录拷到 `~/.forsion-dev/plugins/sample-bundle/`,重启 desktop(引擎插件/Agent 变更需重启引擎;
   纯 UI 改动「重新加载」即可)。
4. 真机点验:统一插件页看捆绑徽章与级联启停;Agents 页看播种;ribbon 看 Space。

## 发布

zip 整个目录(单顶层文件夹)上架商店 **amadeus-plugin** 类;桌面安装路由按包内 manifest 实测
(最浅的 manifest.json 优先),bundle 自然落到 `~/.forsion/plugins/<slug>/`。
真实范例:`Forsion-Instrumentality-Project/bluebird/`(视频分析四件套的捆绑化)。

## Mini Panel

模板附带一个显式适配的计数器 Space，`counter` 为完整视图，`mini-counter` 为紧凑视图。两者通过 `counterId` 定位，复用 `ctx.loadData/saveData`；顶部“在主面板显示”会携带当前参数。未提供 `mini` 的旧 Space 不会出现在 Mini 中。

The sample includes an opt-in counter Space. Its full and compact views share data and the `counterId` parameter. The host's “Show in main panel” action preserves that parameter. Legacy Spaces remain absent from Mini until adapted.
