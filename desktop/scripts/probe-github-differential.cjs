/**
 * 探针:用 electron-updater 6.8.9 真的差量下载器,按 updater.ts 钉 GitHub 的那份 feed,从 GitHub Release 取一次差量,
 * 看它是真差量完成,还是退回整包。只碰 --work 指定的目录:基准文件 clone 进 <work>/cache,不碰真实的更新缓存。
 *
 * 在 desktop/ 下跑(Electron 主进程脚本):
 *   mac zip / Windows exe(本机平台的 MacUpdater / NsisUpdater 整条下载路径;mac 交给 Squirrel 那一步换成桩,
 *   Windows 在 dev 下没有 publisherName、不验签):
 *     npx electron scripts/probe-github-differential.cjs --work=<空目录> --base-file=<旧版 update.zip / 安装包 exe> \
 *       --base-blockmap=<那个文件的 blockmap(current.blockmap 或 GitHub 上的 .blockmap)> --from=<旧版本号> --to=<新版本号>
 *     (基准文件按平台放成缓存里的 update.zip / installer.exe;--base-zip 是 --base-file 的旧名)
 *   Linux AppImage(AppImageUpdater 用的内嵌 blockmap 下载器,在 mac 上直接跑这个类):
 *     npx electron scripts/probe-github-differential.cjs --work=<空目录> --appimage=<旧版 AppImage> --to=<新版本号>
 * 可选:
 *   --multi-range       不关多段 Range(改之前的 feed,负对照:应看到 501 + fallback to full download)
 *   --rtt=<毫秒>        经本机延迟代理,每个来回多加这么多(模拟远的网络;只加延迟、不限带宽)
 *   --estimate=<js>     先用 esbuild 打好的 differentialEstimate 估一次(和卡片上显示的同一份代码),再真下
 *   --repo=<owner/repo> 缺省 Changan-Su/Forsion
 * 结果打一行 JSON(也写进 <work>/summary.json)。
 */
const { app, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const crypto = require('node:crypto')

const args = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
  const i = a.indexOf('=')
  return i < 0 ? [a.slice(2), true] : [a.slice(2, i), a.slice(i + 1)]
}))
const fail = (msg) => { console.error(`[probe] ${msg}`); app.exit(2) }
const work = args.work && path.resolve(String(args.work))
if (!work || !args.to) { console.error('need --work and --to (see the header of this file)'); process.exit(2) }
fs.mkdirSync(work, { recursive: true })
const repo = String(args.repo || 'Changan-Su/Forsion')
const base = `https://github.com/${repo}/releases/download/v${args.to}`
// 和 updater.ts 的 feedFor('github') 同一份;--multi-range = 改之前的样子
const feed = { provider: 'generic', url: base, ...(args['multi-range'] ? {} : { useMultipleRangeRequest: false }) }

app.setName('forsion-diff-probe')
app.setPath('userData', path.join(work, 'userData'))
app.setPath('sessionData', path.join(work, 'sessionData'))
app.commandLine.appendSwitch('use-mock-keychain') // 不碰系统钥匙串
if (args.from) app.setVersion(String(args.from))

/** 本机 CONNECT 代理:每块数据两头各晚 rtt/2 再转发(顺序不变,不限带宽)。 */
function startDelayProxy(rttMs) {
  const half = rttMs / 2
  const pipeDelayed = (from, to) => {
    from.on('data', (chunk) => setTimeout(() => { if (!to.destroyed) to.write(chunk) }, half))
    from.on('end', () => setTimeout(() => to.end(), half))
  }
  const server = net.createServer((client) => {
    client.on('error', () => {})
    client.once('data', (head) => {
      const m = /^CONNECT ([^:\s]+):(\d+)/.exec(head.toString('latin1'))
      if (!m) { client.destroy(); return }
      const upstream = net.connect(Number(m[2]), m[1], () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        pipeDelayed(client, upstream)
        pipeDelayed(upstream, client)
      })
      upstream.on('error', () => client.destroy())
      client.on('close', () => upstream.destroy())
    })
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
}

function sha512(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha512')
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('base64'))).on('error', reject)
  })
}

function makeLog() {
  const t0 = Date.now()
  const lines = []
  const stats = { ranges: 0, redirects: 0, full: null, fallback: null }
  const put = (level, msg) => {
    const s = String(msg)
    if (s.startsWith('download range:')) { stats.ranges++; return }
    if (s.startsWith('[') && s.length > 2000) return // computeOperations 的整份计划(debug)
    if (s.startsWith('Redirect to')) stats.redirects++
    if (s.startsWith('Full: ')) stats.full = s
    if (s.includes('Cannot download differentially')) stats.fallback = s.split('\n')[0]
    const line = `+${((Date.now() - t0) / 1000).toFixed(1)}s ${level} ${s.split('\n')[0].slice(0, 300)}`
    lines.push(line)
    if (!s.startsWith('Redirect to') || stats.redirects <= 3) console.log(line)
  }
  return {
    lines, stats,
    logger: { info: (m) => put('info', m), warn: (m) => put('warn', m), error: (m) => put('error', m), debug: (m) => put('debug', m) },
  }
}

function progressTracker() {
  const p = { start: 0, first: null, lastAt: 0, maxGap: 0, events: 0, last: null }
  return {
    p,
    begin() { p.start = Date.now(); p.lastAt = p.start },
    on(info) {
      const now = Date.now()
      if (p.first == null) p.first = now - p.start
      else p.maxGap = Math.max(p.maxGap, now - p.lastAt)
      p.lastAt = now
      p.events++
      p.last = { transferred: info.transferred, total: info.total }
    },
  }
}

async function runCached(log, prog) {
  const baseFile = args['base-file'] || args['base-zip']
  const oldName = process.platform === 'win32' ? 'installer.exe' : process.platform === 'darwin' ? 'update.zip' : null
  if (!oldName) return fail('--base-file is for mac / Windows; use --appimage on Linux')
  if (!baseFile) return fail('needs --base-file')
  for (const k of ['base-blockmap', 'from']) if (!args[k]) return fail(`needs --${k}`)
  const cacheRoot = path.join(work, 'cache')
  const cacheDir = path.join(cacheRoot, 'forsion-desktop-updater')
  fs.mkdirSync(cacheDir, { recursive: true })
  // APFS 上是 clone,不占空间;基准文件本身只读
  fs.copyFileSync(path.resolve(String(baseFile)), path.join(cacheDir, oldName), fs.constants.COPYFILE_FICLONE)
  fs.copyFileSync(path.resolve(String(args['base-blockmap'])), path.join(cacheDir, 'current.blockmap'), fs.constants.COPYFILE_FICLONE)
  const cfg = path.join(work, 'dev-app-update.yml')
  fs.writeFileSync(cfg, 'provider: generic\nurl: https://example.invalid\nupdaterCacheDirName: forsion-desktop-updater\n')

  const { autoUpdater } = require('electron-updater')
  autoUpdater.logger = log.logger
  autoUpdater.forceDevUpdateConfig = true
  autoUpdater.updateConfigPath = cfg
  Object.defineProperty(autoUpdater.app, 'baseCachePath', { get: () => cacheRoot })
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.channel = 'latest' // 和 updater.ts 一样(标准包;Windows 的 yml 不带平台后缀)
  autoUpdater.disableDifferentialDownload = false
  // 下完交给 Squirrel.Mac 验签装包那一步不做(只 mac 有):只要下载结果
  let downloaded = null
  autoUpdater.updateDownloaded = async (_zip, event) => { downloaded = event.downloadedFile; return [event.downloadedFile] }
  autoUpdater.on('download-progress', (i) => prog.on(i))

  const helper = await autoUpdater.getOrCreateDownloadHelper()
  if (!helper.cacheDir || !path.resolve(helper.cacheDir).startsWith(work + path.sep)) return fail(`cache dir ${helper.cacheDir} is outside --work, refusing`)
  autoUpdater.setFeedURL(feed)
  const r = await autoUpdater.checkForUpdates()
  if (r?.updateInfo?.version !== args.to || r.isUpdateAvailable === false) return fail(`check answered ${r?.updateInfo?.version} (available=${r?.isUpdateAvailable})`)
  let estimate = null
  if (args.estimate) {
    const { estimateDifferentialDownload } = require(path.resolve(String(args.estimate)))
    const t = Date.now()
    estimate = await estimateDifferentialDownload(autoUpdater, process.platform, String(args.from))
    estimate = estimate && { ...estimate, ms: Date.now() - t }
    console.log(`[probe] estimate: ${JSON.stringify(estimate)}`)
  }
  prog.begin()
  const paths = await autoUpdater.downloadUpdate()
  downloaded ??= paths?.[0] ?? null
  const ms = Date.now() - prog.p.start
  // 按真下到的那个文件(MacUpdater 按架构挑过)对 yml 里的 sha512
  const zip = downloaded && r.updateInfo.files.find((f) => path.basename(f.url) === path.basename(downloaded))
  const ok = !!zip && (await sha512(downloaded)) === zip.sha512
  return { file: zip?.url ?? null, size: zip?.size ?? null, ms, sha512ok: ok, estimate }
}

async function runAppImage(log, prog) {
  const yaml = require('js-yaml')
  const { ElectronHttpExecutor } = require('electron-updater/out/electronHttpExecutor')
  const { createClient } = require('electron-updater/out/providerFactory')
  const { FileWithEmbeddedBlockMapDifferentialDownloader } = require('electron-updater/out/differentialDownloader/FileWithEmbeddedBlockMapDifferentialDownloader')
  const { CancellationToken } = require('builder-util-runtime')
  const res = await fetch(`${base}/latest-linux.yml`)
  if (!res.ok) return fail(`latest-linux.yml ${res.status}`)
  const info = yaml.load(await res.text())
  const file = info.files.find((f) => /\.AppImage$/.test(f.url))
  // 和 AppImageUpdater.downloadDifferential 一样:多段与否取自 feed 建出来的 provider
  const provider = createClient(feed, { channel: 'latest' }, { platform: 'linux', executor: null, isUseMultipleRangeRequest: true })
  // 文件名来自远端 yml:只取 basename,且不许和基准文件同一个(下载器会先截断输出文件)
  const out = path.join(work, path.basename(file.url))
  if (out === path.resolve(String(args.appimage))) return fail('the output would overwrite --appimage, refusing')
  const opts = {
    newUrl: new URL(`${base}/${file.url}`), oldFile: path.resolve(String(args.appimage)), logger: log.logger, newFile: out,
    isUseMultipleRangeRequest: provider.isUseMultipleRangeRequest, requestHeaders: null, cancellationToken: new CancellationToken(),
    onProgress: (i) => prog.on(i),
  }
  prog.begin()
  try {
    await new FileWithEmbeddedBlockMapDifferentialDownloader(file, new ElectronHttpExecutor(), opts).download()
  } catch (e) {
    log.logger.error(`Cannot download differentially, fallback to full download: ${e && (e.stack || e)}`)
    return { file: file.url, size: file.size, ms: Date.now() - prog.p.start, sha512ok: false }
  }
  const ms = Date.now() - prog.p.start
  return { file: file.url, size: file.size, ms, sha512ok: (await sha512(out)) === file.sha512 }
}

app.whenReady().then(async () => {
  app.dock?.hide()
  const ses = session.fromPartition('electron-updater', { cache: false }) // electron-updater 自己用的那个分区
  let rtt = 0
  if (args.rtt) {
    rtt = Number(args.rtt)
    const port = await startDelayProxy(rtt)
    await ses.setProxy({ proxyRules: `http://127.0.0.1:${port}` })
  }
  const log = makeLog()
  const prog = progressTracker()
  let result
  try {
    result = args.appimage ? await runAppImage(log, prog) : await runCached(log, prog)
  } catch (e) {
    result = { error: String(e && (e.stack || e)).split('\n')[0] }
  }
  if (!result) return
  const summary = {
    mode: args.appimage ? 'appimage' : process.platform === 'win32' ? 'win-exe' : 'mac-zip', to: args.to, from: args.from ?? null,
    multiRange: !!args['multi-range'], addedRttMs: rtt, ...result,
    differential: !!log.stats.full && !log.stats.fallback, fullLine: log.stats.full, fallback: log.stats.fallback,
    rangeRequests: log.stats.ranges, redirects: log.stats.redirects,
    firstProgressMs: prog.p.first, maxProgressGapMs: prog.p.maxGap, progressEvents: prog.p.events, lastProgress: prog.p.last,
  }
  fs.writeFileSync(path.join(work, 'summary.json'), JSON.stringify(summary, null, 2))
  fs.writeFileSync(path.join(work, 'log.txt'), log.lines.join('\n') + '\n')
  console.log(`[probe] summary ${JSON.stringify(summary)}`)
  app.exit(summary.sha512ok ? 0 : 1)
})
