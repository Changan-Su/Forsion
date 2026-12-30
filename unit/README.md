# Forsion Unit

Unit 是独立运行的 Forsion 基础框架，复用 Genesis Desktop 的界面、笔记处理器与 Tangu 引擎。它提供插件宿主和 Web UI；已安装的插件决定业务功能。本分支与独立发行包不包含商业 Forsion Server、Admin 管理界面或商业部署组合，相关产品在独立仓库装配。

Unit is the independently runnable Forsion framework, sharing the Genesis Desktop renderer, note handlers and Tangu engine. It provides the plugin host and Web UI; installed plugins supply business capabilities. This branch and its standalone releases exclude the commercial Forsion Server, its Admin UI and commercial deployment compositions. Those products are assembled in separate repositories.

## Desktop 同步 / Desktop synchronization

已有后台 Unit 可在同一个 listener 上增加 `webEntries`，每个入口声明自己的 `basePath`、`plugins` 和 `defaultSpace`。
主入口仍按原 `publish` 设置发布；附加入口只能列出其显式插件及依赖，不能读取主机文件或公开后台插件。
两者共用同一份后端生命周期和账号存储。更新插件时会重新校验所有入口，避免一次热更新留下无法重启的配置。
`inheritWebAccount: true` 仅供同源官方 Web 迁移：先经 Unit 验证旧登录，再恢复经权限核对的智库选择，不复制无归属的内容缓存。该入口的登录存在 Unit 自己的 `localStorage` 键里，跨标签页、重启浏览器都保持（与旧 Web 一致，`/auth` 页不读也不转发这个键）；其余入口仍按标签页隔离。
官方 Extend 在装载及更新时必须通过桌面同一固定公钥验签；自建的普通插件仍由运营方安装并列入允许清单。

An existing Unit can add explicit `webEntries` on the same listener while retaining its original Admin projection.
Each surface publishes only its selected packages; the backend and per-account storage are shared.
Hot updates validate every surface before committing. Official Extend packages must pass the pinned publisher signature.
Legacy same-origin login inheritance is opt-in and never copies unattributed content caches.

### 不和 Server 同进程的公开站点 / Public sites without an in-process Server

公开 Unit 可以不装 Server 插件，改用 `"remoteAccount": { "origin": "https://api.example.com", "loginVia": "https://www.example.com/web/" }` 远程验登录：
Unit 拿访客的令牌问 `GET <origin>/api/auth/unit-identity`，只有明确的 401 / 403 才算没登录；超时、5xx、断网回 503，不会让浏览器清掉登录。
例外是 403 且回包为 `{ "code": "ACCESS_STOPPED" }`：账号服务停用了这个账号在本 Unit 的访问。这样的访客在 `<base>/engine/*` 和 `/unit/account`（以及 `/unit/config`、`/unit/plugin-data/*`）上拿到 403 `{ "code": "ACCESS_STOPPED", "error", "detail" }`，不是 401；
网页启动时据此显示「这座 Unit 已对你停用」页（说明运营方停用了这个账号在这里的访问、数据仍然保留），留着登录、不自动跳登录页（重试 / 退出登录由访客点），不会在登录页和本页之间来回跳；官方入口继承来的旧网页登录被停用时同样显示这一页。
换模型票（见下）遇到同样的回包当作拒绝：不发票、不算服务故障，一分钟后才再问。这条拒绝只在 Unit 内部带出，插件实现的 `BackendAccount.resolve` 契约不变（照旧返回 null）。
配了设备凭据（`visitorEngine.deviceCredential`）时，验身份的请求也带 `X-Unit-Id` / `X-Unit-Secret`，让账号服务知道是哪个 Unit 在问；凭据刚轮换导致 401 时重读一次、换了才重试一次。
验过的身份缓存 30 秒（吊销最多晚 30 秒生效）。浏览器侧的 `/api` 仍是同源路径，要由站点前面的反向代理转给 `origin`。
`loginVia` 是同一运营方另一个入口上的登录处：没登录的访客去那里登录（已经登录就直接回来），带回一张一次性交接码，本页用它换令牌；
本页只认自己这一标签页发起的那次登录（一次性 state），别人发来的带码链接一律丢弃。提供登录的入口要在它的 `webEntries` 项里列出
`"handoffTargets": ["https://ai.example.com/web/"]`（https 源加入口路径，码只送进这个路径下面，不会落到那个源上会跳转的别的路由），且只把码交给带着 state 回来要的页面。两边拿到的是同一枚令牌，在任一边退出两边一起退出。

`"visitorEngine": { "plugin": "tangu" }` 让公开 Unit 用多账号模式拉起这个包的引擎（`TANGU_MULTI_ACCOUNT=1`，没有主人、没有单一数据库路径）。
访客经 `<base>/engine/*` 访问：Unit 先用访客自己的令牌验身份，再重建请求头，只带引擎口令和 `X-Forsion-User: <server userId>`；
入站的同名头、访客令牌都不转发。userId 不合 `^[a-z0-9][a-z0-9_-]{0,63}$`（不做大小写归一）或是受限的管理员令牌 → 403。
公开 Unit 上只有这一个运行时会启动，智库、主人账号等单主人运行时一律不起。两个开关都只给公开 Unit，本机工作区（`workspace: local`）配了直接拒绝启动。

托管的公开 Unit 可以在 `visitorEngine` 里加 `"deviceCredential": "<相对 dataDir 的路径>"`，指向托管方写进数据目录的设备凭据（`{ "unitId", "unitSecret", "gen" }`，要同时配 `remoteAccount`）。
配了它，Unit 在验过访客身份之后拿设备凭据 + 访客自己的令牌向 `POST <remoteAccount.origin>/api/units/model-ticket` 换一张短期模型票（按访客、按登录缓存，剩不到 30 分钟就换新的），
以 `X-Forsion-Model-Ticket` 随请求转给引擎；引擎拿它当这个账号调模型的凭据，没票 / 过期就报错让人重新登录，不回落到任何进程凭据。票不回给浏览器、不进日志；浏览器自己带的同名头不转发。
设备凭据只有 Unit 主进程读（每次换票前按路径重读，托管方轮换时整份替换文件），不进引擎环境；引擎另收 `TANGU_CLOUD_URL` 和 `TANGU_SCRIPT_ISOLATION=required`（插件脚本换非特权用户跑，读不到这份凭据）。不配就不换票、不开脚本隔离。
脚本用户要一路穿过数据目录走到自己的账号文件夹：Unit 自己建的 `plugins/` 和 `plugins/<引擎>/` 会给其他人「穿过」（o+x，不能列出），这两层里其余的东西对其他人一律关掉；引擎把自己的根和 `accounts/` 收成只能穿过，根里其余的（`session-owners.db*`、`.env`…）只给引擎自己。数据目录和它的上级归部署方，哪一层别人穿不过，Unit 启动时会点名报出来（不开就跑不了脚本）；部署方给数据目录开了穿过，直接放在里面的文件就能按名字够到，所以数据目录里的文件自己要关好，设备凭据也不能放在 `plugins/` 下（Unit 会拒绝启动）。

配了设备凭据的还可以加 `"accountSandbox": {}`：账号服务那边选中的账号各有一台自己的远程沙箱。这些账号的 `workspace` 和 `uploads` 搬到沙箱的 `/work`，命令、文件工具和文件面板都在那里；本机这两个文件夹只在第一次打开时拷进去，之后不再读写，看文件、做备份别认它们。Agent、技能、记忆和对话仍在本机的账号文件夹。状态看 `GET /agent/account-sandbox`，提前打开用 `POST /agent/account-sandbox/open`。引擎通过一个只听本机的中转去要（`TANGU_ACCOUNT_SANDBOX_URL` / `TANGU_ACCOUNT_SANDBOX_TOKEN`，引擎读完就从环境里删掉），
Unit 加上设备凭据和「24 小时内本人登录过」的证明；文件由沙箱和文件存储直传。不配，或者账号没被选中，一切照旧。

配了设备凭据的还可以再加 `"backup": {}`（可调 `intervalMinutes` 缺省 15、`idleMinutes` 缺省 2、`coldAfterDays` 缺省 90），按账号备份到账号服务的备份接口：
Unit 签地址、搬字节（凭据只在它手里），引擎只做要用到账号库的那几步（一致副本、回灌、清本机），走另一枚只给宿主的口令 `TANGU_HOST_CONTROL_TOKEN`，访客的口令打不开，`<base>/engine/_host*` 一律 404。
访客用过之后闲 `idleMinutes`、或一直在用每 `intervalMinutes`，Unit 让引擎做一份副本（没变就不传），向 `POST /api/units/backups` 要一次性上传地址、原样流过去、再登记；失败保住上一个恢复点。
`coldAfterDays` 没来、本机副本自上次备份没变、账号服务核实了最新恢复点，才清掉本机副本。开了备份后引擎不再自己给没见过的账号开户：
访客的第一次请求前 Unit 先问账号服务（用访客自己的令牌）——有恢复点就先恢复（全 Unit 同一时间一个），确认从没备份过才当新人开户；答不上来回 503，绝不用空账号顶上。
最近一次使用时间记在数据目录的 `visitor-backups.json`（原子写），读不出来就谁都不清。

A public Unit can verify Forsion logins remotely instead of hosting the Server plugin: `remoteAccount.origin` is asked
`GET /api/auth/unit-identity` with the visitor's token; only an explicit 401 / 403 means signed out, every other failure is a 503
that keeps the browser's login. The exception is a 403 whose body is `{ "code": "ACCESS_STOPPED" }`: the account service stopped this
account's access to this Unit. Such a visitor gets 403 `{ "code": "ACCESS_STOPPED", "error", "detail" }` instead of 401 from `<base>/engine/*`
and `/unit/account` (also `/unit/config` and `/unit/plugin-data/*`); the web page then shows "This Unit has stopped access for your account"
(the operator stopped access for this account; the data is kept), keeps the login and never sends the visitor to sign in by itself (retry and
sign out are the visitor's choice), so it cannot bounce between the two pages. A model ticket request answered the same way is a refusal: no
ticket, not a service failure, asked again after a minute. The refusal is carried inside the Unit only; the `BackendAccount.resolve` contract
plugins implement is unchanged (it still returns null). With a device credential (`visitorEngine.deviceCredential`), identity lookups also send
`X-Unit-Id` / `X-Unit-Secret`; a 401 right after a rotation re-reads the credential and retries once only if it changed.
Verified identities are reused for 30 seconds. `/api` stays a same-origin path, so a reverse proxy in
front of the site forwards it to `origin`. With `loginVia`, visitors sign in on another entry of the same operator and come back with a
one-time handoff code that only completes a login this tab started; that entry lists the receiving entry URLs (origin plus base path) in `handoffTargets`.
`visitorEngine` starts the named package's engine in multi-account mode; `<base>/engine/*` resolves the visitor's own token and forwards
with the engine credential and `X-Forsion-User` only. Both options are refused on a local workspace Unit.
A hosted public Unit may add `visitorEngine.deviceCredential` (a path relative to the data directory, requires `remoteAccount`) naming the
device credential its host writes there. After verifying a visitor, the Unit exchanges it plus the visitor's own token for a short-lived model
ticket (`POST <remoteAccount.origin>/api/units/model-ticket`, cached per sign-in, renewed under 30 minutes left) and forwards it as
`X-Forsion-Model-Ticket`; the engine uses it as that account's model credential and fails closed without one. Tickets never go back to the
browser or into logs, and a browser-sent header of that name is not forwarded. Only the Unit process reads the credential (again before each
exchange, so rotation needs no restart); the engine gets `TANGU_CLOUD_URL` and `TANGU_SCRIPT_ISOLATION=required` instead.
The script user has to pass through every folder down to its account folder: the Unit lets others pass through (o+x, no listing) the
`plugins/` and `plugins/<engine>/` folders it creates and closes everything else in them to others, and the engine keeps its own root
and `accounts/` pass-through only and everything else in its root (`session-owners.db*`, `.env`…) to itself. The data folder and its
parents belong to the deployment; the Unit names any of them others cannot pass. Once others can pass the data folder, files directly
in it can be reached by name, so keep them closed; the device credential must not sit under `plugins/` (the Unit refuses to start).
`visitorEngine.accountSandbox: {}` (requires the device credential) gives accounts chosen on the account server a remote sandbox of their own.
The `workspace` and `uploads` of such an account move to `/work` in the sandbox: commands, file tools and the file panel work there. The two
folders on this machine are copied in when the sandbox is first opened and are out of date from then on, so do not inspect or back them up as the
account's files. Agents, skills, memory and conversations stay in the account's folder here. `GET /agent/account-sandbox` tells the state, `POST
/agent/account-sandbox/open` opens it ahead of use. The engine asks for it through a relay that listens on this machine only (`TANGU_ACCOUNT_SANDBOX_URL` and
`TANGU_ACCOUNT_SANDBOX_TOKEN`); the Unit adds the device credential, and a proof that the visitor signed in here within the last 24 hours. Files
travel between the sandbox and the file storage directly. Without the setting, and for every other account, nothing changes.
With the device credential, `visitorEngine.backup` (`{}` or `{ intervalMinutes: 15, idleMinutes: 2, coldAfterDays: 90 }`) backs every visitor's
account up through the account server's backup service. The Unit signs and moves the bytes; the engine only snapshots, restores and removes local
copies, behind a second, host-only credential (`TANGU_HOST_CONTROL_TOKEN`) that visitors' requests never carry (`<base>/engine/_host*` is 404).
Quiet or long-used accounts are snapshotted (unchanged ones are skipped), uploaded to a one-time address from `POST /api/units/backups` and
registered; a failure keeps the previous restore point. Accounts unused for `coldAfterDays` lose their local copy only when it is unchanged since
the last backup and the service confirms that restore point. With backups on, the engine no longer creates accounts by itself: before a visitor's
first request the Unit asks the service (with the visitor's token) and restores, or admits a new account only when there never was a backup; when
the service cannot answer, the visitor gets a 503, never an empty account. Last-use times live in `visitor-backups.json`; if it cannot be read,
nothing is archived.

Desktop 基线不再手工维护：构建时由 git 推导，取检出历史里最新的 `v*` 稳定版标签作基线，距它的提交数作 Unit 修订号。同步方向为 Desktop → Unit；共享功能复用源码，Unit 维护宿主适配。本分支不向 Desktop 主线自动回合，也不从商业 Server 仓库同步代码。

The Desktop baseline is no longer hand-maintained: the build derives it from git, taking the newest `v*` stable tag contained in the checkout as the baseline and the number of commits since it as the Unit revision. Synchronization flows from Desktop into Unit. Shared features reuse source code; Unit maintains its host adapters. This branch does not automatically merge back into Desktop or import the commercial Server repository.

```sh
# Refresh upstream refs, then inspect drift without changing source.
git fetch origin main --tags
node unit/check-sync.mjs
```

发现新稳定版后，合并对应标签并处理冲突，运行类型、插件、账号和本地安装验收，再构建发行。尤其检查已抽取的共享处理器是否接到了上游修复。构建前的检查只拦一种情况：仓里已有比当前检出更新的稳定版标签而它不在 HEAD 历史里（在旧检出上打包）。不是恰好在稳定版标签提交上的构建（有后续提交，或 package.json 版本已越过标签）都记为预发布，写进 `release.json` 而不报错；package.json 版本低于基线标签则拒绝。检查基于已获取的标签；它不会自行联网或自动合并。

When a new stable release is available, merge its tag, resolve conflicts, and run type, plugin, account and local installation checks before building. Verify that fixes in extracted shared handlers are carried forward. The pre-build check refuses exactly one situation: a newer stable tag exists in the repository but not in HEAD's history (packaging from a stale checkout). Any build that is not exactly the tagged commit (later commits, or a package version already bumped past the tag) is recorded in `release.json` as a pre-release rather than refused; a package version behind the baseline tag is refused. It checks fetched tags and does not fetch or merge automatically.

`.github/workflows/check-unit.yml` 提供分支检查和手动构建；发行包中的 `release.json` 记录 Desktop 基线标签与提交、独立的 `engineVersion`、Unit 修订号、是否预发布及源码提交。桌面与引擎不要求同号，Unit npm 版本仍跟随桌面。检查本身不发布版本。

`.github/workflows/check-unit.yml` provides branch validation and manual builds. Each distribution contains `release.json` with its Desktop baseline tag and commit, independent `engineVersion`, Unit revision, pre-release flag and source commit. Desktop and engine need not share a version; the Unit npm version still follows Desktop. Validation does not publish a release.

## 构建与安装 / Build and install

```sh
# Framework + Web UI only.
node unit/build.mjs --package
# Framework + Web UI + optional local business plugin packages.
node unit/build.mjs --package --local-plugins
```

构建使用全新的暂存目录，通过检查后替换 `unit/dist`，不会继承旧发行目录中的额外插件。构建失败保留上一份完整发行。依赖安装后可直接构建，无需商业后端源码、数据库或凭据。Node 20+ 可运行框架；插件的原生依赖须匹配目标系统、CPU 和 Node ABI。

Builds use a fresh staging directory and replace `unit/dist` after validation, preventing leftover plugins from entering the next release. Failed builds preserve the previous distribution. Once dependencies are installed, building requires no commercial backend source, database or credentials. The framework runs on Node 20+; native plugin dependencies must match the target OS, CPU and Node ABI.

复制整个 `unit/dist` 到设备后，在发行目录中执行：

Copy the entire `unit/dist` directory to the device, then run from that directory:

```sh
node main.mjs init /absolute/path/my-unit --mode local --port 3002 --base /web/
node main.mjs install /absolute/path/my-unit/unit.json ./plugins/amadeus
node main.mjs install /absolute/path/my-unit/unit.json ./plugins/tangu
node main.mjs install /absolute/path/my-unit/unit.json ./plugins/calendar
node main.mjs run /absolute/path/my-unit/unit.json
# From another terminal, get this device owner's browser access link.
node main.mjs access /absolute/path/my-unit/unit.json
```

`--local-plugins` 提供 Amadeus、Tangu、Calendar、Automation、Public 的安装包，安装哪些由设备所有者决定。Amadeus 和 Tangu 包含本地运行实现；`unit/plugins` 中的源 manifest 仅为前端声明，不等于完整本地运行包。

`--local-plugins` supplies Amadeus, Tangu, Calendar, Automation and Public packages for the owner to choose from. Amadeus and Tangu include local runtimes. Source manifests in `unit/plugins` are frontend declarations, not complete local runtime packages.

默认仅监听回环地址。设备所有者密钥保存在私有数据目录；访问链接用 fragment 传递密钥，网页消费后移除，仅保留在当前标签会话。实例数据目录应在发行目录外，更新代码不会覆盖数据。`init` 拒绝覆盖已有配置。

The default listener is loopback-only. The owner key stays in private instance data; the browser consumes it from the URL fragment, removes it and retains it only for that tab session. Keep instance data outside the release directory so code updates preserve data. `init` refuses to overwrite existing configuration.

## 云账号 / Cloud account

本地模式（`--mode local`）的 Unit 可以托管 Forsion Extend 的 Node 层，不需要 Electron：同一份签名包、同一个 `registerCloud` 入口。装上它之后，这台 Unit 就能登录账号、同步笔记，并通过云端中转被同账号的其他设备访问。它在这里只是宿主服务，不进主人的网页。Extend 不随发行包提供，从 npm 取，装载时用桌面同一把固定公钥验签。

A local-mode Unit can host the Node half of Forsion Extend without Electron: the same signed package and the same `registerCloud` entry. Once installed, the Unit can sign in, sync notes, and be reached by the account's other devices through the cloud relay. Here it is a host service and adds nothing to the owner's page. Extend is not part of the release; take it from npm. It is verified against the same pinned key as the desktop.

```sh
npm pack @forsion/extend && tar -xzf forsion-extend-*.tgz
node main.mjs install /absolute/path/my-unit/unit.json ./package
node main.mjs run /absolute/path/my-unit/unit.json
# From another terminal. Prints a link and a code; confirm them in any browser.
node main.mjs login /absolute/path/my-unit/unit.json https://api.forsion.net
node main.mjs account /absolute/path/my-unit/unit.json
node main.mjs logout /absolute/path/my-unit/unit.json
```

凭据、配对和同步状态都在 `data/cloud/`，文件权限 0600，不加密（无头设备没有钥匙串），只有本机主人经控制通道能操作，网页和本地引擎都读不到。其中任何一个文件读不出来时都按「不知道」处理：保持原样、拒绝写入，由主人修复或删除。

Credentials, the relay pairing and sync state live in `data/cloud/` with mode 0600 and without encryption, since a headless device has no keychain. Only the owner can operate them, through the local control channel; neither the Web UI nor the local engine can read them. A file that cannot be read counts as unknown: it stays as it is, writes are refused, and the owner repairs or removes it.

**笔记同步**：Unit 只有一个智库，所以它只能是一个账号的云镜像。第一个登录的账号绑定它，前提是智库为空（隐藏文件也算内容，只有 `.DS_Store` 不算），或者 `unit.json` 里设了 `"cloud": { "syncVault": true }`。已有笔记不会被悄悄上传。没绑定时同步落在 `data/cloud` 里的私有镜像，网页和引擎看不到；之后登录的其他账号也一样，一个账号的笔记不会进另一个账号的云端。解绑要先停 Unit，再删 `data/cloud/vault-account.json`。

**Note sync**: a Unit has one vault, so it can mirror exactly one account. The first account to sign in binds it, provided the vault is empty (hidden files count as content, only `.DS_Store` does not) or `unit.json` sets `"cloud": { "syncVault": true }`. Existing notes are never uploaded silently. Without a binding, sync goes to a private mirror under `data/cloud`, which the Web UI and the engine do not see; the same applies to any later account, so one account's notes never reach another's cloud. To unbind, stop the Unit and delete `data/cloud/vault-account.json`.

**先问再连笔记**（缺省关）：`"cloud": { "vaultConnect": "ask" }` 打开后，登录不再绑定智库，也不发任何笔记请求。账号主人经中转打开这台 Unit 的网页，在笔记首页或左栏底部点「连接我的笔记」，才绑定并开始双向同步。连接前已有的文件会合进去，同名但内容不同的两份都留着。已经绑定过的智库照常同步。这个字段写了但不认识的值也按 `ask` 处理，这时 `syncVault` 不起作用。`data/cloud/vault-account.json` 读不出来，或者记的是别的账号、别的文件夹时，不同步、不改写，也不让连接。局域网、直连、代管的管理员和网页成员都不能查看或连接。

**Ask before connecting notes** (off by default): with `"cloud": { "vaultConnect": "ask" }`, signing in neither binds the vault nor sends any note request. The account owner opens this Unit's page through the relay and chooses "Connect my notes" on the notes home or at the bottom of the side rail; only then is the vault bound and synced both ways. Files already here are merged in, and where a name matches but the content differs, both copies are kept. A vault that is already bound keeps syncing. An unknown value counts as `ask`, and `syncVault` has no effect while the field is set. If `data/cloud/vault-account.json` cannot be read, or names another account or folder, nothing is synced, rewritten or connected. LAN devices, direct connections, delegated admins and member pages can neither read this state nor connect.

**设备中转**：登录后默认打开，`"cloud": { "relay": false }` 关闭。中转来的请求算另一台设备，不算工作区主人：引擎只放基础档并盖远端标记，不可逆删除只许本机。进程恢复（SIGCONT，或定时器迟到）和网络地址变化时立刻重连并重启同步，不等 45 秒看门狗。目前经中转能用 `/unit`、`/vault`、`/engine` 这些接口。经中转打开网页时，`index.html` 的 `<base>` 按请求深度给相对地址（本机与局域网仍是绝对的 `basePath`），资源能经中转找回这台设备；网页里的登录态由打开它的那一端负责。

**Device relay**: on once signed in; `"cloud": { "relay": false }` turns it off. A relayed request is another device, not the workspace owner: the engine allows only the base tier and marks it as remote, and irreversible deletes stay local. When the process resumes (SIGCONT or a late timer) or the network address changes, the Unit redials and restarts sync at once rather than waiting for the 45-second watchdog. Through the relay the `/unit`, `/vault` and `/engine` interfaces work. A page opened through the relay gets a relative `<base>` in `index.html` that follows the request depth (local and LAN requests keep the absolute `basePath`), so its assets resolve back to this Unit through the relay; signing the page in is up to whoever opens it.

**经中转发起会话**（缺省关）：`"cloud": { "relayedSessions": true }` 打开后，能经中转进入这台 Unit 的人可以新建会话、发消息、起任务。桌面端放开这一档之前会在本机屏幕上问一次；这个开关给没有屏幕、只从中转进的 Unit 用。接口允许清单、远端标记和审批上限照旧，只许本机的操作仍然不放。启动时从 `unit.json` 读一次。

**Relayed sessions** (off by default): with `"cloud": { "relayedSessions": true }`, whoever can reach this Unit through the relay may create sessions, send messages and start tasks. A desktop asks on its own screen before allowing this; the switch is for a Unit that has no screen and is only reached through the relay. The route allow-list, the remote mark and the approval ceiling still apply, and device-only actions stay refused. Read once from `unit.json` at start.

**委托管理员**（缺省关）：`"cloud": { "delegatedAdmin": true }` 打开后，这台 Unit 在中转的能力声明里报 `delegated-admin`，并接收中转签发的操作者声明。带 `role: admin` 声明的中转请求只能管 Agent：名册与人设、建 / 改 / 删、头像、按 Agent 启停技能、查看与删除 Agent 日程，加上网页外壳的几条只读接口与静态资源；其余一律 403（GET 也算），包括新建或修改日程（到点无人值守地运行）、会话与消息、记忆、笔记库、Hooks、MCP、审批规则、插件、`/unit/config` 的写和同步。改 Agent 的审批档照本机引擎的远端审批上限（引擎配置 `remote.maxApprovalMode`，缺省 `auto-edit`）钳，`custom` 不收。每次写在 Unit 的日志里留一行 `delegated admin write`（操作者、方法、路径、结果码、时刻，不含请求体）。开关只在启动时读；关着时操作者声明一律无视，中转请求照上面的普通档走。

**Delegated admin** (off by default): with `"cloud": { "delegatedAdmin": true }` the Unit declares `delegated-admin` in its relay capabilities and accepts operator claims signed by the relay. A relayed request carrying a `role: admin` claim can only manage Agents: the roster and personas, create / edit / delete, avatars, per-Agent skill toggles, and viewing and deleting Agent schedules, plus the page shell's few read-only interfaces and static assets. Everything else is refused with 403, reads included: creating or editing schedules (they run unattended when due), sessions and messages, memory, the vault, Hooks, MCP, approval rules, plugins, writes to `/unit/config`, and sync. Approval modes written to an Agent are clamped to the engine's remote approval cap (engine config `remote.maxApprovalMode`, `auto-edit` by default), and `custom` is not accepted. Every write leaves one `delegated admin write` line in the Unit log (operator, method, path, status, time; never the body). The switch is read at start; while it is off, operator claims are ignored and relayed requests take the ordinary tier above.

`unit/verify-cloud.mjs` 用两台真实 Unit、一个签名包和本机 server 跑完整条链路，只认本机地址。

`unit/verify-cloud.mjs` runs the whole chain with two real Units, a signed package and a local server. It accepts local addresses only.

## npm 发布 / npm package

每个桌面正式版（`v*` 标签）推上来后，`check-unit.yml` 的 `publish-npm` 把同一提交构建出的 Unit 发到 npm：`@forsion/unit`，版本号等于桌面版本号。包内是框架本体与网页壳（`main.mjs`、`backendWorker.mjs`、`web/`、`release.json`），不含按平台构建的本地插件。只发标签那一个提交的构建：`main` 上的构建与它跟着的正式版同号，`unit/check-publishable.mjs` 会拒绝。

After each stable Desktop release (`v*` tag), the `publish-npm` job in `check-unit.yml` publishes the Unit built from that commit as `@forsion/unit`, versioned like Desktop. The package holds the framework and its Web UI (`main.mjs`, `backendWorker.mjs`, `web/`, `release.json`) without the platform-specific local plugins. Only the tagged commit is published: a build from `main` shares the version of the release it follows, so `unit/check-publishable.mjs` refuses it.

```sh
# Take the prebuilt Unit without a Genesis checkout; it has no dependencies to install.
npm pack @forsion/unit@latest && tar -xzf forsion-unit-*.tgz   # → ./package/main.mjs
```

发布走 npm trusted publishing（OIDC），仓库里没有 npm 令牌。npm 规定包存在后才能登记，所以首个版本要人工发一次：从该标签的 `check-unit` 运行里下载产物 `forsion-unit-npm`，然后

Publishing uses npm trusted publishing (OIDC); the repository holds no npm token. npm only lets an existing package register a publisher, so the first version is published once by hand: download the `forsion-unit-npm` artifact from that tag's `check-unit` run, then

```sh
npm login
npm publish ./forsion-unit-<version>.tgz --access public
# --allow-publish is required; `npm trust` needs npm ≥ 11.15.
npx -y npm@11 trust github @forsion/unit --repo Changan-Su/Forsion --file check-unit.yml --allow-publish
```

## 插件与生命周期 / Plugins and lifecycle

```sh
node main.mjs status /absolute/path/my-unit/unit.json
node main.mjs disable /absolute/path/my-unit/unit.json calendar
node main.mjs enable /absolute/path/my-unit/unit.json calendar
node main.mjs restart /absolute/path/my-unit/unit.json tangu
node main.mjs update /absolute/path/my-unit/unit.json calendar /absolute/path/calendar-package
node main.mjs install /absolute/path/my-unit/unit.json /absolute/path/new-plugin-package
```

相同 ID 的新包是更新；已运行的插件可在线替换，激活失败恢复旧版本。依赖按顺序启停，不能先停用仍被其他活跃插件依赖的包。安装全新插件前停止 Unit。迁移命令 `migrate <config> <plugin-id>` 仅用于提供迁移能力且未激活的插件。控制通道仅对本机所有者开放，独立于网页访问者。

Installing a new package with the same ID updates it. Running plugins can be replaced live, with rollback on activation failure. Dependencies determine lifecycle order; a dependency cannot be disabled while its dependents are active. Stop Unit before adding a new plugin. `migrate <config> <plugin-id>` applies only to inactive plugins that provide migrations. The local owner control channel is separate from browser visitor access.

显式在线更新使用 `update <unit.json> <plugin-id> <package-path>`。ID 必须已安装且与新包 manifest 一致；Unit 未运行时命令直接失败，不修改配置或执行迁移。包路径相对当前工作目录解析，必须指向已解包的插件目录。更新复用安装器的包、依赖与路径检查，将包复制到实例下独立的版本目录，再通过本机控制通道切换并持久化；之后移动或删除源包不会影响已安装版本。Unit 的进程和端口保持不变，更新包及其活跃依赖方按依赖顺序重启；无关插件继续运行。新包激活失败时恢复旧版服务，配置保留旧路径。离线替换仍可使用 `install`，下次启动时加载。

Use `update <unit.json> <plugin-id> <package-path>` for an explicit live update. The ID must already be installed and match the new manifest. If Unit is offline, the command fails without changing configuration or running migrations. The package path resolves from the current working directory and must name an unpacked plugin directory. Updates reuse the installer's package, dependency and path checks, copy the package into a separate instance version directory, then activate and persist it through the local control channel. Moving or deleting the source package afterward does not affect the installed version. Unit keeps its process and port; the updated plugin and its active dependents restart in dependency order while unrelated plugins keep running. Failed activation restores the previous service and keeps its configured path. Use `install` for an offline replacement that loads at the next startup.

### 按引用安装 / Install by reference

同一台宿主上跑多个实例时（NAS、VPS、多实例部署），不必每个实例各拷一份包。给 `install` 或 `update` 加 `--reference`，配置里记的就是包目录解析后的绝对路径，实例下不再产生 `plugins/` 副本：

Several instances on one host (a NAS, a VPS, any multi-instance setup) need not each keep a copy of a package. With `--reference`, `install` and `update` record the package directory's resolved absolute path and create no copy under the instance's `plugins/`:

```sh
node main.mjs install /absolute/path/my-unit/unit.json /opt/forsion/packages/calendar/1.0.0 --reference
node main.mjs update /absolute/path/my-unit/unit.json calendar /opt/forsion/packages/calendar/1.1.0 --reference
```

- 包目录可以是只读挂载，Unit 不往里写任何东西，也不删除：更新只切换配置里的路径，旧目录原样留给还在用它的实例。清理旧版本由运维决定。校验与普通安装相同（manifest、版本、私密环境文件、逃逸的软链）。
- 路径按解析软链之后记录，把 `current` 这类软链改指向别的版本不会悄悄换掉实例的代码，要显式 `update`。
- 目录不存在或读不了时，命令报错，Unit 拒绝启动，`unit.json` 保持原样；挂载恢复后照常运行。不要把已被实例引用的目录删掉：恢复目录或手动改 `unit.json` 才能继续。
- `backend.dependencies.mode` 为 `npm-ci` 的包要往包里装依赖，仍走私有拷贝；输出里的 `reference` 字段为 `false`，`path` 指向拷贝。
- 不带 `--reference` 的 `update`，以及 `unit_update` 的暂存发行，都走私有拷贝，该实例从此不再共用目录。之后再 `update --reference` 可切回。
- 插件必须把数据写到 `dataDir`：`packageDir` 可能只读，也可能被别的实例共用。

- The directory may be a read-only mount. Unit writes nothing there and deletes nothing: an update only switches the configured path, leaving the old directory for any instance still using it. Removing old versions is the operator's call. Validation matches an ordinary install (manifest, version, private environment files, escaping links).
- The path is recorded after resolving links, so repointing a link such as `current` never swaps an instance's code silently; run `update` explicitly.
- If the directory is missing or unreadable, commands fail, Unit refuses to start and `unit.json` stays as it was; once the mount is back everything runs as before. Do not delete a directory an instance references: recovery means restoring it or editing `unit.json` by hand.
- Packages with `backend.dependencies.mode` set to `npm-ci` install dependencies into the package, so they still get a private copy; the output reports `reference: false` and `path` names the copy.
- `update` without `--reference`, and staged releases applied by `unit_update`, take a private copy, and that instance stops sharing the directory. A later `update --reference` switches it back.
- Plugins must write data under `dataDir`: `packageDir` may be read-only and may be shared with other instances.

插件继续使用 Forsion 的 `main`、Space 配方和插件 API。可选 `frontend.features` 激活共享界面中的 Amadeus、Tangu、Calendar、Automation、Public 功能；新增界面实现仍需更新 Unit。可信插件可声明 `runtime` 提供设备能力，或声明 `backend` 提供 HTTP 服务。接口分别见 `runtimeTypes.ts` 和 `backendTypes.ts`；支持这些通用接口不代表预装任何商业实现。

Plugins use Forsion's existing `main`, Space recipes and plugin API. Optional `frontend.features` activates Amadeus, Tangu, Calendar, Automation or Public in the shared renderer; new UI implementations still require a Unit update. Trusted plugins can declare `runtime` for device capabilities or `backend` for HTTP services, as defined in `runtimeTypes.ts` and `backendTypes.ts`. Supporting these generic contracts does not bundle a commercial implementation.

Unit 拥有投射端口，后端插件通过 worker 和进程内流接入；Tangu 的本地引擎由插件单独托管。未安装对应插件时不创建业务笔记库或启动引擎。账号身份可由外部插件提供，浏览器访问者的配置与插件数据按已验证身份隔离。公开投射与本地所有者模式必须显式选择，服务不可用不会回落到设备数据。

Unit owns the projection port and dispatches backend plugin requests through workers and in-process streams. The Tangu plugin manages its own local engine. Without the relevant plugin, Unit creates no business vault or engine. External plugins may provide account identities; visitor preferences and plugin data are scoped to verified identities. Public projection and local owner mode are explicit choices; service failure never falls back to device data.

本地运行时和后端插件采用可信代码模型，具有宿主用户权限；worker 提供生命周期隔离，不提供恶意代码沙箱。本地 Tangu 可使用直接配置的模型供应商，无需商业 Server；生成内容仍需要可用模型。

Local runtimes and backend plugins are trusted code with the host user's permissions. Workers isolate lifecycle, not malicious code. Local Tangu can use directly configured model providers without the commercial Server; generation still requires an available model.

## 验证 / Verification

```sh
node unit/check-sync.mjs
node --test unit/*.test.mjs
cd desktop
npm run typecheck
npm run check:parity
npx vitest run electron/unit*.test.ts electron/backendRunner.test.ts electron/basicUnit.test.ts
# Focused real-process CLI update, rollback and persistence checks.
npx vitest run electron/unitCli.test.ts
```

`node unit/verify-local.mjs --qbird /absolute/path/bluebird` 使用已构建的发行包，在临时目录验证安装、真实本地笔记、插件和引擎生命周期、重启持久化；不需要商业后端或数据库。`--serve` 可保留独立预览。必须使用与发行包原生模块匹配的 Node；构建时可用 `UNIT_SQLITE_PACKAGE` 指向同版本、目标 ABI 的 SQLite 包。

`node unit/verify-local.mjs --qbird /absolute/path/bluebird` verifies the built release in a temporary directory, including installation, real local notes, plugin and engine lifecycle, and restart persistence. It needs no commercial backend or database. `--serve` retains an isolated preview. Use a Node runtime matching the package's native modules; `UNIT_SQLITE_PACKAGE` can select the same locked SQLite version built for the target ABI.


`scripts/unit-boot-stall/bench.sh` 在 1 核、320 MB 的容器里跑一台真实 Unit，配一份生成的 821 个文件的笔记库，量页面经中转加载的时间、主进程占用；`verify` 子命令逐文件核对同步结果。用法见脚本开头。

`scripts/unit-boot-stall/bench.sh` runs a real Unit on 1 core and 320 MB with a generated 821-file vault. It measures page loads through the relay and main-process load; the `verify` command compares every synced file. Usage is at the top of the script.

## 管理 MCP 与 Unit 运维任务

Admin Panel MCP 新增 `unit_status`、`unit_releases`、`unit_operations`、`unit_operation_get`、`unit_plugin_action`、`unit_update`。
需同时更新 Unit 与 Server，并在实例私有 `unit.json` 顶层开启：

```json
{"management": {"enabled": true, "trustedKeys": ["-----BEGIN PUBLIC KEY-----\n…\n-----END PUBLIC KEY-----\n"]}}
```

`trustedKeys` 可选：远程安装 / 更新接受的 ed25519 公钥（PEM 字符串数组，最多 32 把）；开启管理时这一项格式不对，Unit 拒绝启动。只放公钥，私钥由发包方自己保管、不进任何仓库或 `unit.json`。

`installDir` 可选：安装与更新（本地 CLI 和远程任务都算）把包复制到哪里，相对 `unit.json` 所在目录解析，缺省是 `unit.json` 旁边的 `plugins/`（和以前一样）；保存回 `unit.json` 时写成绝对路径。
它不能和 `<dataDir>/plugins`（各插件的数据目录，访客引擎的账号文件夹也在里面）、`<dataDir>/accounts`（访客存储）以及 Unit 自己管的 `<dataDir>/releases`、`<dataDir>/release-uploads` 重叠，里外都不行、经软链也不行（插件自己那层目录是软链指过去的也拒绝）；配错了 Unit 拒绝启动，CLI 安装 / 更新直接报错。
开了脚本隔离（配了 `visitorEngine.deviceCredential`）时，脚本用户要读包里的脚本，所以复制出来的副本做完后对其他人只读（目录 o+rx、文件 o+r、原本可执行的 o+x，去掉组和其他人的写权限与 setuid / setgid），复制、验证、装依赖期间副本目录一直是 0700；插件自己那层目录和缺省的 `plugins/` 给其他人穿过（o+x，不能列出；以前的版本建成 0700 的，下次安装 / 更新时补上）。原地引用的包不改；以前的版本装好的副本，要等这个插件下次更新才换成新口径。配置的 `installDir` 本身和它的上级归部署方，要让其他人穿过。没开脚本隔离时照旧：插件目录 0700、副本保留源的权限。
`maxUploadMB` 可选：上传发行包 ZIP 的大小上限，1–1024 的整数，缺省 50；格式不对时 Unit 拒绝启动。

```json
{"management": {"enabled": true, "installDir": "../packages", "maxUploadMB": 50}}
```

`installDir` (optional) is where install and update copy packages, from the local CLI and remote jobs alike. It resolves against the folder of
`unit.json`, defaults to `plugins/` next to it as before, and is saved back as an absolute path. It must not overlap `<dataDir>/plugins` (every
plugin's data folder, the visitor engine's account folders included), `<dataDir>/accounts` (visitor storage) or the Unit's own `<dataDir>/releases`
and `<dataDir>/release-uploads`, in either direction or through a link (a plugin folder that links there is refused too): the Unit refuses to
start and CLI install / update fail. With script isolation (`visitorEngine.deviceCredential`) the script user reads the
package's scripts, so each copy is made read-only to others once it is complete (folders o+rx, files o+r, executables o+x; group and
others lose write, setuid / setgid dropped) and stays 0700 while it is copied, verified and given its dependencies; others may pass
through (o+x, no listing) each plugin's own folder and the default `plugins/`, fixing ones an older version left 0700 on the next
install or update. Referenced packages are left alone, and copies an older version made keep their modes until the plugin is updated.
A configured `installDir` and its parents belong to the deployment and must let others pass. Without script isolation nothing changes:
plugin folders stay 0700 and copies keep their source modes. `maxUploadMB` (optional, a whole number from 1 to 1024, default 50) caps an
uploaded release ZIP; an invalid value stops the Unit from starting.

默认关闭。重启 Unit 后生效；该配置不下发浏览器。Unit 自己接管 `/api/admin/unit/*`，使用活动账户提供者重新验证原 Bearer、当前 ADMIN 账户与令牌权限，拒绝普通用户/伪造身份，并在提交与实际执行前再次验证。服务端校验不依赖模型传入的角色。

准备一次后，操作顺序为：

1. 用 owner MCP 令牌上传并提交 unit-release ZIP，或直接 `POST /api/admin/unit/releases`（见下「上传发行包」），或在部署机用 CLI 登记可信、已包含依赖的发行包：`node main.mjs stage /path/to/unit.json /path/to/bundled-package`。
2. 调用 `unit_releases` 选择 releaseId，`unit_status` 检查目标版本、状态与依赖。
3. 生成 UUID v4 requestId，调用 `unit_update`，提供 pluginId、releaseId、requestId、confirm:true。
4. 用同一 requestId 调用 `unit_operation_get`；连接中断时仍用该编号查询或重试，不另建编号。

stage 将包复制到 Unit 私有发行目录并保存 SHA256；安装前与安装副本都会检查摘要。源目录移动不影响已登记包。MCP 不接受包路径、下载 URL 或 shell 命令；npm-ci 包先在目标平台安装依赖并封装，远程任务不执行 npm 安装。发行目录最多保留 200 项，满后由本机运维归档不用的条目。

任务由 Unit 主进程持有，状态为 queued/running/succeeded/failed/interrupted，更新还显示 verifying-release/applying 阶段；保存操作人、目标、发行编号与时间；不持久化 Bearer、私有配置或完整包路径。最近 100 条任务持久化，幂等检查限于这些保留记录；同一编号换参数或换操作人会被拒绝。Unit 重启将未完成任务标为 interrupted，须先检查实际状态再决定是否重试。当前串行执行，一个任务运行时其他新任务返回 409。

### 上传发行包 / Uploading a release package

`POST /api/admin/unit/releases`，请求体是插件包的 ZIP（`Content-Type: application/zip`，否则 415），`manifest.json` 在 ZIP 根上。和其他管理接口一样要开 `management.enabled`（否则 503）。
鉴权：ADMIN 直接过；ADMIN_SCOPED 除了每个管理接口都要的 `unit.read`，还要 `'*'` 或新权限 `unit.stage`（只有 `unit.update` 不够）。读请求体之前核一次，解包之后、登记之前再向账号服务现问一次（不用缓存，`unit.read` 与 `unit.stage` 要在同一次回答里都在；上传期间被撤权的什么都不登记）。
请求体先流进私有临时文件，超过 `maxUploadMB`（按实际收到的字节算，不信 Content-Length）回 413；同一时间只收一个上传（409）。解包拒绝：符号链接与特殊文件、绝对路径和 `..`、不寻常的文件名、重复条目、只差大小写或 Unicode 形式的同名路径、
同名的文件与目录、ZIP64 / 分卷 / 结尾带多余数据的包、超过 6 万个条目或展开超过 1 GiB；然后走和 CLI `stage` 同一条登记路径（同样的包检查、200 项上限、SHA256）。
成功回 201 `{ releaseId, pluginId, version, sha256, signature }`，`signature` 与 `GET /releases` 同口径（`trusted` / `untrusted` / `missing`，未签名的包照样登记，只是装不上）。任何一步失败都回 4xx、不留临时文件。登记不等于安装：安装 / 更新仍要单独提交任务。

`POST /api/admin/unit/releases` takes a plugin package ZIP (`Content-Type: application/zip`, `manifest.json` at its root) and requires
`management.enabled`. ADMIN passes; ADMIN_SCOPED needs `unit.read` like every management route plus `'*'` or the new `unit.stage` permission,
checked before the body is read and again, asking the authority afresh (both permissions in that one answer), before staging. The body streams to a private temporary file under `maxUploadMB` (counted on the bytes
received; 413 beyond it), one upload at a time (409). Extraction refuses links and special files, absolute or `..` paths, unusual names, repeated
entries, paths that differ only in case or Unicode form, a file and a folder of one name, ZIP64 / multi-part / trailing data, more than 60,000
entries or more than 1 GiB expanded; the result is staged exactly like CLI `stage`. 201 `{ releaseId, pluginId, version, sha256, signature }`,
where `signature` is the verdict `GET /releases` reports. Nothing is kept when a step fails. Installing it is a separate operation.

### 从原包生成成员网页模块 / Package a member module

```sh
node main.mjs package-ui /path/to/signed-package /path/to/output --work-folder
```

发布者用同一份已签名的目录分别执行 `stage` 和 `package-ui`。后者输出以网页摘要命名的脚本和描述网页接口、完整 Space 集合及目录权限的 `profile`。两次输出的包摘要须一致。将脚本交给受信网页分发服务，经逐版审核后在版本记录中保留原始 `profile`、包摘要和网页摘要。生成文件不会授予执行权限。安装时 Unit 验证暂存包签名，按原入口和布局重新生成网页摘要并核对批准记录。

新版原包安装和升级时，从 `packageDigests` 选出与商店核准的 ft1 一致的值，作为发布记录的 `packageDigest`。候选值仅区分商店包是否已带根目录的 SIGNATURE。发布者须在暂存前完成签名。旧记录缺少摘要时，保留已有安装，重新审核原包并补齐发布记录后才能新装或升级。按商品 ID、清单 ID 和版本匹配，不按安装目录名匹配。无法核对时不提供安装或升级。没有 Space 的插件使用空数组，变更后刷新加载新版本。

省略 `--work-folder` 时不授予目录权限。启用该选项需要已发布且支持成员文件操作的 Amadeus 运行时，成员还须能访问 Amadeus 空间。成员页使用固定目录，保留桌面端自定义设置。此接口只读写成员本人 `Plugins/<id>/` 下的 Markdown、JSON 和纯文本，单文件上限 1 MiB，请求另受传输大小限制。更新已有文件前须先读取，成功写入会消耗这次读取的版本。发生文件冲突、切换版本或停用后，请先复制草稿，再重新加载页面。含后端、未核准的特权能力或未支持依赖的包不能通过此命令启用。

Publishers run `stage` and `package-ui` on the same signed directory. The latter writes a digest-named script and prints a `profile` with the API version, complete Space set and folder access. Match the package digests. Give the script to the trusted Web distributor and retain the profile and both digests in the approved release record. Packaging grants no execution rights. At installation the Unit checks the staged signature and reproduces the approved module digest from the entry and layouts.

For a new installation or update, set the release record’s `packageDigest` to the value in `packageDigests` matching the approved store ft1. The candidates account for a root SIGNATURE added by the publisher before staging. Existing installs keep their pins. Reapprove an older package and supply the missing digest before enabling new installs or updates. Match the store item ID, manifest ID and version independently of the installation folder. Unknown identity blocks installation and updates. Use an empty Space list for contributions without a Space. Reload to load a new generation.

Omitting `--work-folder` grants no directory access. Enabling it requires a published Amadeus runtime with member file support and member access to the Amadeus Space. The member page uses a fixed folder and leaves desktop preferences intact. The interface covers Markdown, JSON and plain text under the member’s own `Plugins/<id>/` directory, up to 1 MiB per file, subject to transport limits. Read existing files before updating them. Each successful write consumes the read revision. Copy any drafts and reload after file conflicts, version changes or deactivation. Packages with backends, unapproved capabilities or unsupported dependencies are ineligible.

**中断后如何继续**　支持 `memberRecovery` 的成员页会为每次工作文件写入分配请求 ID。Unit 在写入前核对权限和文件版本，记录待写内容。每位成员的每个插件版本代次独立保存一份待写记录和最近 64 条回执。回包丢失时，页面凭同一 ID 查询。重新打开插件首次访问工作目录时，宿主会在当前授权下核对待写文件。内容已经一致时只补回执，基线仍匹配时才续写。遇到冲突或记录损坏，宿主停止写入，保留现场。请先另存草稿，再请管理员在停止 Unit 并备份成员目录后核对工作文件和成员目录下的 `work-<plugin>.<generation>.json`。不要跨代次搬用记录。

宿主只恢复已收到的单个文件。多次调用之间没有共同提交点，宿主不会回滚已保存的文件，也不会推断后续调用。Windows 支持文件刷盘，但 Node 在该平台不支持目录刷盘。

**内置日历与待办**　成员页只接受 `desktop/shared/memberCores.ts` 中核准的版本。发布前依据桌面锁文件核对官方包，在受信环境用同一打包函数复算网页摘要，复核能力和全部入口，再更新批准记录。日历包无需 `--work-folder`。日历和待办共用成员目录下的 `CALENDAR.db`，更新时按版本核对。此授权不允许写任意笔记数据库。

**Interrupted writes**  Member pages that support `memberRecovery` assign a request ID to each work file write. The Unit checks access and file revisions before recording the pending change. Each member, plugin and generation has a separate journal with one pending write and up to 64 recent receipts. After a lost reply, the page queries the same ID. On first folder access after reopening the plugin, the host checks the pending file under current permissions. It confirms identical contents or resumes against the original baseline. Conflicts and damaged journals stop writes. Save drafts separately. An administrator should stop the Unit and back up the member directory before comparing the file and its `work-<plugin>.<generation>.json` journal. Keep journals with their original generation.

Recovery covers individual submitted files. Separate calls have no common commit point. The host neither rolls back completed files nor guesses future requests. File sync is available on Windows, but Node cannot sync directories there.

**Built-in Calendar and ToDo**  Only versions approved in `desktop/shared/memberCores.ts` qualify. Verify the official package against the desktop lockfile, reproduce the module digest with the same packager in a trusted environment and review capabilities and all entry points before updating approval. Omit `--work-folder`. Both Spaces share the member's own version-checked `CALENDAR.db`. This grant does not allow arbitrary note database writes.

### 远程安装 / 卸载与签名

`POST /api/admin/unit/operations` 另有两个动作（`GET /status` 的 `management.actions` 会列出，面板据此探测）：

- `install`：带 `releaseId`，release 的 `pluginId` 须与请求一致，且该 id 未安装（已装 → 409，改用 update）；`requires` 须全部 active（否则 409）。Space id 不重复、原生功能依赖与 `webEntries` 校验通过后，包装进不可变版本目录、按依赖序激活，成功后才写进 `unit.json` 的 `plugins`；激活失败撤掉记录与版本目录，`unit.json` 不变，任务 failed。若撤销时停不下来或 runtime 同步失败，记录照样移除，但版本目录保留，任务 error 写明回滚不完整，重启 Unit 清掉。远程安装不改 `defaultSpace`。权限同 update（`unit.update`）。
- `uninstall`：账户提供者（`/status` 里 `protected: true` 的插件）一律 409；任何已安装插件（不论是否 active）`requires` 它 → 409 并列出这些插件；`unit.json` 的 `webEntries` 发布它、或它提供 `defaultSpace` 时任务 failed（否则下次启动会失败，先在 `unit.json` 改）。先停用再从 `plugins` 移除；`dataDir/plugins/<id>` 与已装的版本目录都保留，不删任何文件。停用、runtime 同步或写 `unit.json` 失败时整步撤回：记录、顺序与原运行状态恢复，任务 failed，可直接重试。权限同启停（`unit.lifecycle`）。

签名只针对远程 `install` 与 `update`：release 包根须带 `SIGNATURE`，格式同 `desktop/electron/bundleSignature.ts`（ed25519，列包内文件的 sha256），且须签到 `manifest.json` 与所有声明的入口（`main`、`backend.main`、`runtime.main`）。包还必须完整：除 `SIGNATURE` 外每个普通文件都在签名表里且摘要一致，多一个没签的文件、或包内有符号链接 / 特殊文件，都判 `untrusted`（Server 插件从自带的 node_modules 解析模块，没签的文件可能顶替已签的模块）。桌面端 Extend 播种 / 装载的口径不变。公钥依次试 `desktop/electron/builtinBundles.json` 里该 id 钉死的 `signingKey`、再试 `management.trustedKeys` 里任意一把；都不过 → 400 `Release is not signed by a trusted key`。提交时核一次；任务执行时把包复制进私有版本目录、摘要复核之后，对这个最终目录再做一次完整校验，通过才激活，update 同样如此。Server 插件带 bundled 依赖，这条路径的 SIGNATURE 文件数上限放宽到 200000（桌面端仍是 5000）。`GET /releases` 每项另给 `installed`（该 pluginId 当前是否已装）与 `signature`（`trusted` / `untrusted` / `missing`，按 release 摘要缓存到 Unit 重启）。本地 CLI 的 `install` / `stage` / `update` 不要求签名。

`unit_plugin_action` 支持 enable/disable/restart/migrate。迁移须先停用目标模块；更新不自动迁移，失败尝试恢复旧代码，不回滚数据库。为保持远程恢复入口，停用或迁移账户提供者本身只能用本地 CLI；允许重启和更新账户提供者。Server 自身更新时其 MCP 连接可能断开，账户服务恢复前查询可能短暂失败，恢复后可继续查 Unit 保存的任务。

所有运维写操作都要求 confirm:true；它只是显式意图参数，真人审批仍由调用客户端负责。MCP auditor 可读取，operator 可启停/重启/更新已暂存包，owner 另可上传暂存包和迁移。直接上传到 `POST /releases` 要 `unit.stage`（或 `'*'`）。账户提供者投射 ADMIN_SCOPED 与 adminPermissions；缺失权限时拒绝，账户解析须携带 administration 用途，旧 Unit 无法接收 scoped 身份，避免回滚后的越权。常规登录会话和旧未收窄令牌保留既有权限。

验收：`cd desktop && npx vitest run electron/unitManagement.test.ts electron/unitCli.test.ts electron/unitInstall.test.ts electron/unitRuntime.test.ts electron/unitReleaseUpload.test.ts electron/unitReleaseZip.test.ts`。
真实 Server/MCP/Bluebird/私有 PG 验收见相邻 server 的 `scripts/verify-unit-installation.mjs --management --bluebird ...`。

上传、角色和本地直传 helper 详见 [Admin MCP](../../server/microserver/admin-mcp/README.md)。上传只登记发行包，激活仍须独立调用 unit_update。
