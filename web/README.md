# Forsion Web

官方浏览器入口使用 **Unit + 插件**。现有 `tangu_web` 容器保留为同源 Nginx 网关；`/` 跳到 `/web/`，界面、已签名 Extend、账号及商店由后端 Unit 发布。
共享渲染层仍经 Vite 复用 desktop/mobile，但官方入口不再启动旧 `webShim` 空插件宿主。

```
浏览器 ──▶ Forsion Web(nginx :80)
             ├─ / → /web/    Unit 公共界面及插件
             └─ /api /auth … 同源反代 ──▶ 同一个 Forsion server(:3001) ──▶ worker
```

---

## 官方入口升级

先升级 Unit 宿主，再使用 Server 仓的 `unit:prepare -- --web`、公共 Web 镜像目标和显式 `enable-web` 步骤，将业务界面包装到**现有**实例。
原 `/admin/`、实例 ID、后台配置和账号存储保持原位置。普通后台镜像不会自动装入 Web 包，也不会在启动时改旧实例的发布配置。
Server 仓 `scripts/genesis-web-README.md` 给出具体命令。

**在替换当前 Web 容器之前**，从能访问后端的位置执行：

```sh
node web/scripts/check-unit-upstream.mjs https://api.forsion.net
```

门禁必须同时看到活动账号与云服务、已验签的 Extend、蓬洲云 Space，且公共插件清单没有 server-admin；不通过就保留当前容器。
之后才以固定镜像 SHA 执行既有 pull + Compose `--no-build` 切换。默认 `WEB_ENTRY_MODE=unit`；`legacy` 仅供显式回退旧静态入口。
网关返回相对重定向，保留外层 HTTPS、端口和 UI 查询参数。下文旧 `webShim` 路径仅用于本地调试与该回退模式。

## 移动布局 / Mobile layout

触屏为主（`pointer: coarse`，不看宽度）或 `?ui=mobile` 使用 `mobile/src/MobileRoot.tsx`。浏览器的 `browserChrome` / `browserSheet` 消费 Android 同一份顶栏、Space 导航与半屏请求：竖屏是底部 Dock，宽屏（平板横屏，与壳的并排左栏同一条线）是左侧 76px 竖条（Space 格子、放不下时固定的优先、最后一格「全部」、头像在底），整个壳从竖条右边开始，与 Android Pad 方案 A2 一致；列表层、详情返回、搜索与智库标题入口、头像设置菜单、固定项偏好由共享壳与视图管理。浏览器返回先走应用内返回链，回主页后恢复正常离站。

Browser mobile mode (a coarse primary pointer, any width) uses the same navigation and sheet contracts as Android: a bottom dock in portrait, and on wide layouts (a tablet on its side) the left Space rail with the avatar at its foot and the shell after it, as Android's Pad layout A2; also list/detail levels, view search and vault actions, account/settings access and dock preferences. Browser Back follows the app's back chain and can leave normally from Home. Platform capabilities still come from the actual host: launcher shortcuts, system sharing, live notifications and phone control require native support; Web's cloud vault and account bridges remain authoritative.

验收 / Verification: `npm run build` 后运行 `npm run e2e:mobile`。真实 Chromium 在隔离存储与夹具 API 上检查中文浅色 390px、英文深色 320px、实际点击与返回链，以及平板视口（820×1180 竖屏 = 手机布局 + 底部 Dock；转到 1180×820 横屏 = 左侧竖条、没有 Dock、壳在竖条右边、并排左栏，标题胶囊排在左栏右边，白板顶排绕开胶囊；换 Space、刷新后保持）；截图与报告在 `web/outputs/mobile-parity/`。CI 为 `web mobile parity`。Pad 版式另有 `npm run e2e:pad`。

浏览器移动 chrome 只在网页宿主(webShim / unitShim)里装；移动 App 自己的包（`mobile/`，mobileShim 带 `tangu.mobile`）在普通浏览器里跑时（mobile 的 `e2e:*`、phone-stage 出图台架）照旧是壳自带的 Web 顶栏回落。The browser mobile chrome is installed by the Web hosts only; the mobile app bundle in a plain browser (mobile `e2e:*`, phone-stage) keeps the shell's own web bar fallback.

---

## 本地开发

连一个本地在跑的 Forsion server(默认 `http://localhost:3001`)。

```bash
cd Forsion-Genesis/web
npm install
npm run dev            # vite dev server，默认 http://localhost:5273
```

- 端口默认 **5273**、`strictPort`(占用即报错,不静默漂移)。撞端口就在 `web/.env` 里设 `PORT=`。
- dev 阶段 vite 把 `/api /auth /account /shared /oauth /shop /pay /legal` 反代到 `TANGU_DEV_PROXY`(默认 `http://localhost:3001`),前端同源、免 CORS。
- 配置从 `web/.env` 读(见 [`.env.example`](./.env.example));复制一份即可:`cp .env.example .env`。

---

## 生产部署(Docker)

⚠️ **构建上下文必须是 `Forsion-Genesis/`,不是 `web/`。** 因为 web 复用了上层 `desktop/frontend`、`desktop/shared`、`lcl` 的源码,构建时要一起 COPY 进镜像。在 `web/` 下 build 会因找不到这些目录而失败。

### 方式一:docker compose(推荐)

```bash
cd Forsion-Genesis
BACKEND_URL=http://host.docker.internal:3001 \
  docker compose -f web/docker-compose.yml up -d --build
```

站点默认发布在宿主机 **`:8090`**(`WEB_PORT` 可改)。

### 方式零:服务器免构建(推荐,CI 出镜像只管 pull)

**小内存服务器别现场 `--build`**:vite 打包吃内存,2G 机器会 swap 卡死(实测 25min+ 出不来)。GitHub Actions `build-web` 在 `web/**` 推 main 时自动构建并推 `ghcr.io/changan-su/forsion-web:latest`(desktop 渲染层/lcl 改了想吃到新代码:GitHub → Actions → build-web → Run workflow)。

```bash
cd Forsion-Genesis
docker compose -f web/docker-compose.yml pull
BACKEND_URL=... docker compose -f web/docker-compose.yml up -d --no-build
```

首次注意:ghcr 的 package 默认 private——要么去 GitHub → 头像 → Packages → forsion-web → Package settings 把 visibility 改 public(之后服务器免登录),要么服务器 `docker login ghcr.io -u <用户名> -p <有 read:packages 的 PAT>`。想钉住版本:`WEB_IMAGE=ghcr.io/changan-su/forsion-web:<commit-sha>`。

### 方式二:docker build / run

```bash
cd Forsion-Genesis
docker build -f web/Dockerfile -t tangu-web .
# 基础镜像缺省从 Docker Hub 拉;拉不动 / 被限流时换来源(CI 用的就是这个):
#   docker build --build-arg BASE_REGISTRY=public.ecr.aws/docker/library -f web/Dockerfile -t tangu-web .
docker run -d --name tangu_web -p 8090:80 \
  --add-host=host.docker.internal:host-gateway \
  -e BACKEND_URL=http://host.docker.internal:3001 \
  tangu-web
```

镜像是两段式:`node:22-alpine` 构建 → `nginx:alpine` 托管。容器启动时 `docker-entrypoint.sh` 用 `envsubst` 把 `BACKEND_URL` / `NGINX_RESOLVER` / `PORT` 注入 nginx 配置(见 [`nginx.conf.template`](./nginx.conf.template))。

---

## 环境变量

| 变量 | 层 | 默认 | 说明 |
|---|---|---|---|
| `PORT` | dev | `5273` | vite dev server 端口(`strictPort`) |
| `TANGU_DEV_PROXY` | dev | `http://localhost:3001` | dev 反代目标 = Forsion server |
| `VITE_API_URL` | 运行时 | 空 = `location.origin + /api` | 仅「前端与后端不同源」时才设(如直连远端 `https://api.forsion.net/api`)。须 `VITE_` 前缀才进 bundle |
| `WEB_PORT` | prod(compose) | `8090` | 宿主机映射端口 |
| `BACKEND_URL` | prod(容器) | `http://host.docker.internal:3001` | nginx 把 `/api` `/auth` 等反代到的 server 地址 |
| `PORT` | prod(容器) | `80` | 容器内 nginx 监听端口(改了要同步 `-p <host>:<PORT>`) |
| `NGINX_RESOLVER` | prod(容器) | 取容器 `resolv.conf`,兜底 `127.0.0.11` | 变量式 `proxy_pass` 所需 DNS |

`BACKEND_URL` 取值示例:
- 同机 server:`http://host.docker.internal:3001`(compose 已配 `extra_hosts`,Linux 也能解析)
- 局域网:`http://192.168.1.100:3001`
- 已上线后端:`https://api.forsion.net`

---

## 域名 / HTTPS / 登录回跳

生产建议在容器前再套一层反代(Caddy / nginx / Traefik)做 TLS:`https://app.forsion.net` → 容器 `:8090`。

**登录流程**:web 无 token 时跳同源 `/auth`(由容器 nginx 反代到 server 的登录页),登录成功带 `?token` 回跳本站。所以只要 `/auth` 能正常反代到 server,跨域名部署也不需要额外配置。

**Amadeus 分享/邀请链接**:桌面端生成的邀请链接指向 web 应用域名。若同时部署了桌面共享功能,需在 **server 端**设 `AMADEUS_WEB_ORIGIN` = 本站公网地址(如 `https://app.forsion.net`),否则邀请链接会 404。

---

## 公开分享卡片

正式站点用 Unit 的 `/web/share/<token>`。网关将 `/share/<token>` 重定向至此。Unit 在初始 HTML 中提供 Open Graph 预览，通过本机已启用的公开接口读取卡片，不转发访客登录状态。独立 nginx 模式在页面运行后补上标签。预览失败不影响打开原页面，邀请页不接入分享 SDK。

1. 后端和 Unit 进程设置相同的 `AMADEUS_WEB_ORIGIN`，值为分享站点的 HTTPS 源，不加路径。Unit 默认只接受 `https://ai.forsion.net` 的预览地址，浏览器只接受当前站点的地址。确认 `/api/amadeus/public/shares/<token>/card` 和 `/shared/forsion-share.png` 可供访客读取。预览使用该接口返回的 `title`、`description`、`imageUrl` 与 `url`，不从编辑器或页面正文提取。
2. 微信内自定义转发需要[公众号 JS-SDK 分享权限](https://developers.weixin.qq.com/doc/service/guide/h5/jssdk.html)。登记分享页的 JS 接口安全域名和服务器出口 IP，在后端配置 `WECHAT_JS_APPID`、`WECHAT_JS_SECRET`。这两个值与 Android 的构建变量分开。普通浏览器和未启用签名的站点不加载微信脚本。
3. 在微信中打开公开页，从右上角转发给朋友或发到朋友圈。请分别核对标题、缩略图、落地页和已公开的子页定位。登录回跳参数不加入转发链接。升级 JS-SDK 时同步更新 `src/sharePreview.ts` 的完整性摘要、Unit 和 nginx 的分享页脚本来源。

## 四个坑(已在配置里处理,排障时对照)

1. **build context** — 必须在 `Forsion-Genesis/` 下 build(见上)。`web/Dockerfile.dockerignore` 专门放行 `desktop/frontend`(根 `.dockerignore` 默认排除整个 `desktop`)。
2. **nginx resolver** — 变量式 `proxy_pass` 需要 `resolver`。entrypoint 取容器**实际** `resolv.conf` 的 nameserver;硬编码 `127.0.0.11` 在默认桥接网会 `Connection refused` → `/api` 502。
3. **React 单实例** — web 与 desktop 各有 `node_modules/react`,跨目录复用会加载两份 React → hooks 报 `Cannot read properties of null (reading 'useState')` + 白屏。`vite.config.ts` 里 `dedupe: ['react','react-dom']` 强制单实例。
4. **⚠️ 被复用的 desktop 源新引入的依赖,必须同步进 `web/package.json`** — 镜像只在 `/app` 装 web 自己的依赖,**没有 `desktop/node_modules`**;本地 `npm run build` 能过纯属被它兜底,容器里直接 `Rollup failed to resolve import "X"`。哪怕是 `lazy(() => import(...))` 里的、web 端 `available()` 恒 false 永不加载的模块也一样 —— rollup 要**解析**才能产出 chunk。2026-07-27 的 `@xterm/xterm`(内置终端)就是这么把 build-web 打红的,现已随 `@xterm/addon-fit` 一并列进依赖(多一个永不下载的 lazy chunk,比造一套 stub 便宜)。

---

## 排障

```bash
docker compose -f web/docker-compose.yml logs -f   # 看容器日志
curl -I http://localhost:8090/                     # 站点是否起来(healthcheck 同款)
curl -I http://localhost:8090/api/health           # /api 反代是否通(通=后端 server 正常)
```

- **白屏 + 控制台 useState null** → React 两份,查 `dedupe`。
- **`/api` 502** → `BACKEND_URL` 不可达,或 resolver 问题;Linux 上 `host.docker.internal` 不解析要确认 `extra_hosts` / `--add-host`。
- **登录跳转打不开** → `/auth` 没反代到 server,查 `BACKEND_URL` 与 nginx `location ~ ^/(auth|account|shared|oauth)`。

> 云端 web 的语音消息插件探测已门禁(cloudWeb 直接视为关),不再向 localhost:8787 发探测。

### Inbox regression check

Build this Web checkout and the matching Forsion Extend checkout, then run
`EXTEND_BUNDLE=/absolute/Forsion-Extend/dist/main.js npm run e2e:inbox`.
The built desktop and mobile browser shells load the real Extend bundle into a public Unit fixture.
The check covers inbox entry, cloud read/claim/archive state across two isolated clients, reload,
account separation and the absence of engine-only inbox calls. APIs and reward grants are fixtures;
server SQL/authorization is covered by `microserver/brain-api/cloudInbox.test.ts` in the backend repository.
Screenshots and the report are written to `outputs/inbox/`.

The standalone Web distribution uses a compatibility account adapter for the same server inbox API, since it has no external plugin loader. Public Unit Web and native clients receive their provider from Forsion Extend.
