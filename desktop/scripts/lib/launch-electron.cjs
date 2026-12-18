/**
 * 台架启动 Electron 的唯一入口:`const electron = require('./lib/launch-electron.cjs')`,用法同 playwright 的 `_electron`。
 *
 * macOS 上追加 `-ApplePersistenceIgnoreState YES`。台架与用户的 dev 实例共用 node_modules/electron/dist/Electron.app
 * (bundle id com.github.Electron),任何一个实例崩过或被强杀后,之后每次启动都会在 ready 之前弹「重新打开窗口」模态框
 * (NSPersistentUIRestorer → NSAlert runModal)。台架窗口不在前台,没人点,主进程就卡死,表现为 firstWindow 超时、
 * app.isReady() 一直 false。这是 Cocoa 参数域,只作用于本进程,不改系统设置。
 * 必须排在应用路径之后(放在前面 `YES` 会被当成应用路径),所以一律追加到 args 末尾。主进程读 argv 只认 forsion:// 链接
 * 和存在的文件(deepLink.ts filesFromArgv;`YES` 按 cwd 解析不到文件,不会被当成要打开的文件)。
 * electron/harnessLaunch.test.ts 钉住:scripts/ 里别的脚本不许再直接用 playwright 的 `_electron`。
 *
 * 小检查用 `launchOrAttach`:有带 --remote-debugging-port 开着的实例就附着上去跑,不再起应用(见下方注释与 scripts/README.md)。
 *
 * 默认工作区跟着临时 TANGU_HOME 走(`workspaceEnv`)。主进程的默认工作区按系统用户目录算(dev = ~/Forsion-Dev,
 * 下面有默认笔记库 Amadeus/ 和 Project/),临时 TANGU_HOME 管不到它:没预置库配置的台架一恢复库(进笔记 / 日历 / Tangu,
 * 或点 ＋),打开的就是开发者真实的库。这里补上 FORSION_WORKSPACE_DIR(electron/forsionHome.ts 的 defaultWorkspaceDir 认它),
 * 主进程照「全新用户」那条路在临时目录里建默认库。
 *
 * ⚠️ 预置的 userData 文件(tangu-desktop-config.json 等)写进 `<--user-data-dir>-dev`:未打包的构建把 userData 改成了它
 * (electron/main.ts)。只写在 `--user-data-dir` 里应用读不到 —— 外部模式的令牌是空的,开机不连,只有点掉首启引导那一下
 * 不看令牌连一次,主窗之后一重载就连不回假引擎(10-14 取证)。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { _electron } = require('playwright-core')

const MAC_FLAGS = exports.MAC_FLAGS = process.platform === 'darwin' ? ['-ApplePersistenceIgnoreState', 'YES'] : []

/** 给台架的 env 补上临时默认工作区;下面三种情况原样返回:
 *   · 没给 TANGU_HOME,或它不在系统临时目录下 —— 只认得临时夹具这一种形态,别的不替它拿主意;
 *   · 调用方自己设了 FORSION_WORKSPACE_DIR;
 *   · 调用方自己覆写了 HOME(check:artificial / check:sandbox / e2e:computerhistory:夹具就摆在 <HOME>/Forsion-Dev 下)。
 *  放在 Forsion 根的**旁边**而不是里面:和真机的 ~/.forsion-dev ↔ ~/Forsion-Dev 一样 —— Forsion 根是受保护目录,
 *  库落在它里面的话,设备页读文件那条路(unitHostScope)会一律拒掉,台架量到的就不是真机的行为了。
 *  根的算法同 forsionHomeDir():TANGU_HOME 的目录名叫 tangu → 根是它的父目录,否则就是它自己。 */
const real = (p) => { try { return fs.realpathSync(p) } catch { return path.resolve(p) } }
/** 在系统临时目录下?字面路径和 realpath 两种写法都认(macOS 的 /var/folders ↔ /private/var/folders):
 *  认漏了不会报错,只会悄悄回落到真实的 ~/Forsion-Dev。 */
const underTmp = (p) => [p, real(p)].some((x) => [path.resolve(os.tmpdir()), real(os.tmpdir())].some((t) => x.startsWith(t + path.sep)))

const workspaceEnv = exports.workspaceEnv = (env) => {
  const home = env && env.TANGU_HOME && path.resolve(env.TANGU_HOME)
  // 空白值按没设算:主进程那头是 trim 之后判空的,这里放过去就等于没隔离。
  if (!home || (env.FORSION_WORKSPACE_DIR || '').trim() || (env.HOME !== undefined && env.HOME !== process.env.HOME)) return env
  const root = path.basename(home) === 'tangu' ? path.dirname(home) : home
  if (!underTmp(root)) return env
  return { ...env, FORSION_WORKSPACE_DIR: `${root}-workspace` }
}

/** Intelligent UI 卡片嵌在壳里(sketchWrapper.ts),两层都是沙箱帧。默认进程隔离下 Playwright 认不到第二层,frameLocator / win.frames()
 *  进不去(10-31 实测;应用里 --disable-features=IsolateSandboxedIframes 不起作用)。要摸卡内元素的台架加上这个参数。 */
exports.NESTED_SANDBOX_ARGS = ['--disable-site-isolation-trials']

exports.launch = (opts = {}) => {
  // 台架实例缺省不开 Forsion Clip 的本机固定口(8792 / 8794):否则用户真浏览器里的 Clip 会找到它、向它请求配对。
  // 要测 Clip 连接的台架显式传 FORSION_CLIP_ENTRANCE=1。
  const env = { FORSION_CLIP_ENTRANCE: '0', ...(workspaceEnv(opts.env) ?? process.env) }
  const desktop = env?.FORSION_TEST_DESKTOP === 'left' && process.platform === 'win32'
    ? ['-r', path.join(__dirname, 'background-desktop.cjs')] : []
  return _electron.launch({ ...opts, env, args: [...desktop, ...(opts.args ?? []), ...MAC_FLAGS] })
}

/** 附着端口:显式参数 > 命令行 `--attach[=端口]` > 环境变量 FORSION_ATTACH_CDP。只写 `--attach` = 9333(plan-live 的约定)。
 *  写了却不是合法端口(`--attach=`、`--attach=oops`)直接报错:否则悄悄回落新起,看着绿了却没测到附着。 */
const attachPort = exports.attachPort = (explicit, argv = process.argv, env = process.env) => {
  if (explicit === false) return null
  const a = argv.find((x) => x === '--attach' || x.startsWith('--attach='))
  const raw = explicit != null ? String(explicit) : a ? (a === '--attach' ? '9333' : a.slice('--attach='.length)) : (env.FORSION_ATTACH_CDP || '').trim()
  if (!raw && explicit == null && !a) return null
  const n = Number(raw)
  if (!/^\d+$/.test(raw) || n < 1 || n > 65535) throw new Error(`附着端口不合法:${JSON.stringify(raw)}`)
  return raw
}

/** 端口上是不是一个 Electron 的 CDP:/json/version 的 User-Agent 带 Electron/(同端口上是 Chrome 时别把网页版当成桌面主窗)。
 *  整体限时,不只是 socket 空闲超时。 */
function probeElectronCdp(port, ms = 1500) {
  return new Promise((resolve) => {
    let body = ''
    const req = require('http').get({ host: '127.0.0.1', port: Number(port), path: '/json/version' }, (r) => {
      r.setEncoding('utf8')
      r.on('data', (d) => { body += d })
      r.on('end', () => {
        try { resolve(r.statusCode === 200 && /\bElectron\//.test(JSON.parse(body)['User-Agent'] || '')) } catch { resolve(false) }
      })
    })
    const timer = setTimeout(() => { req.destroy(); resolve(false) }, ms)
    req.on('close', () => clearTimeout(timer))
    req.on('error', () => resolve(false))
  })
}

const withTimeout = (p, ms, fallback) => Promise.race([p, new Promise((r) => setTimeout(() => r(fallback), ms).unref())])
/** 打日志只留 origin + 路径:页面地址的查询串里可能带令牌。 */
const safeUrl = (u) => { try { const x = new URL(u); return x.protocol === 'file:' ? x.pathname : `${x.origin}${x.pathname}` } catch { return '(unparsable)' } }

/**
 * 小检查用的起手式:有可附着的实例就连上去,没有就照 `launch` 新起一个。返回 `{ win, attached, app, close }`:
 *   · win      主窗(document.documentElement.dataset.window === 'main' 的那张页)
 *   · attached true = 连的是已经开着的实例;false = 新起的(app 是 playwright 的 ElectronApplication)
 *   · close()  附着时**只断开连接**,不关那个实例;新起时关掉它
 *
 * 附着需要那个实例带 `--remote-debugging-port=<端口>` 起(dev:`npm run dev -- -- --remote-debugging-port=9333`)。
 * 连接用 noDefaults:不改那个实例的下载目录、焦点 / 配色模拟。端口上不是 Electron、连不上 → 回落新起;
 * 连上了却找不到主窗 → 报错(要求附着的人得知道没附着上)。
 * ⚠️ 附着的是那个进程跑的代码 —— 用户主检出起的 dev 不是你 worktree 的代码;连上后会打印窗口地址,自己核对。
 * ⚠️ 附着的实例用的是它自己的真实数据(不是临时 TANGU_HOME):附着下跑的用例只读、或者只动不落盘的界面状态;
 *    也别重载它的窗口 —— 重载会触发未保存编辑的落盘。
 * `launch` 本身不变:几百个脚本靠它的 app.evaluate / app.process(),附着只给显式调这个入口的小检查用。
 */
exports.launchOrAttach = async (opts = {}) => {
  const port = attachPort(opts.attach)
  if (port) {
    let browser = null
    if (await probeElectronCdp(port)) {
      const { chromium } = require('playwright-core')
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { noDefaults: true, timeout: 5000 }).catch((e) => {
        console.log(`[launch-electron] 连 127.0.0.1:${port} 失败(${e.message.split('\n')[0]})`)
        return null
      })
    }
    if (browser) {
      const pages = browser.contexts().flatMap((c) => c.pages())
      let win = null
      for (const p of pages) {
        const isMain = p.evaluate(() => document.documentElement.dataset.window === 'main' && !!window.tangu).catch(() => false)
        if (await withTimeout(isMain, 2000, false)) { win = p; break }
      }
      if (!win) {
        await browser.close().catch(() => {})
        throw new Error(`127.0.0.1:${port} 上连上了 Electron,但没有 Forsion 主窗(${pages.length} 张页:${pages.map((p) => safeUrl(p.url())).join(', ')})`)
      }
      console.log(`[launch-electron] 附着到 127.0.0.1:${port} 已开着的实例,主窗 ${safeUrl(win.url())}`)
      return { win, attached: true, app: null, close: () => browser.close().catch(() => {}) }
    }
    console.log(`[launch-electron] 127.0.0.1:${port} 上没有可附着的 Electron,改为新起`)
  }
  const app = await exports.launch(opts)
  try {
    const win = await app.firstWindow()
    return { win, attached: false, app, close: () => app.close() }
  } catch (e) {
    await app.close().catch(() => {})
    throw e
  }
}
