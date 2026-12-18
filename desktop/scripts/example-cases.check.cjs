/**
 * 模板:新的界面检查照这个文件写 —— 各项是具名用例,能单跑;应用开着就附着上去,不重启。说明见 scripts/README.md。
 *
 *   npm run build && node scripts/example-cases.check.cjs                 全跑(新起一个隔离的 Electron)
 *   node scripts/example-cases.check.cjs --only ribbon-spaces            只跑一项
 *   node scripts/example-cases.check.cjs --list                          列出用例名,不起应用
 *   node scripts/example-cases.check.cjs --attach[=9333] --only …        附着到带 --remote-debugging-port 开着的实例
 *
 * 本文件的用例都只读:附着时连的是那个实例的真实数据,`fresh` 附着时不重载、新起时只重载主窗,不写任何东西。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const { runCases } = require('./lib/check-cases.cjs')

const ROOT = path.resolve(__dirname, '..')

/** 主壳露出来了(引导关掉、.shell-host 可见)。 */
const shellReady = (win, timeout = 20_000) => win.waitForFunction(() => {
  const host = document.querySelector('.shell-host')
  return !!host && getComputedStyle(host).visibility !== 'hidden' && !document.querySelector('.ob-shell')
}, null, { timeout }).then(() => true, () => false)

runCases({
  // 整轮一次:附着或新起。新起的用隔离的 TANGU_HOME / user-data-dir / 工作区,引导点掉一次。
  async setup() {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-example-cases-'))
    // 继承来的 FORSION_WORKSPACE_DIR 会被 workspaceEnv 原样保留,新起的实例就会打开那个真实工作区:去掉它。
    const { FORSION_WORKSPACE_DIR: _drop, ...env } = process.env
    let s
    try {
      s = await electron.launchOrAttach({
        args: [`--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', ROOT],
        cwd: ROOT,
        env: { ...env, TANGU_HOME: home, TANGU_BACKEND_URL: 'http://127.0.0.1:1' },
      })
      if (!s.attached) {
        await s.win.waitForSelector('#root', { timeout: 30_000 })
        if (!(await skipOnboarding(s.win))) throw new Error('首启引导没点掉')
      }
    } catch (e) {
      await s?.close().catch(() => {})
      fs.rmSync(home, { recursive: true, force: true })
      throw e
    }
    return { ...s, home }
  },

  // 每个用例一次:回到干净界面,不依赖上一个用例留下的状态。
  // 新起的实例重载主窗;附着时**不重载**(重载会把用户未保存的编辑落盘),只等主壳就绪。
  // 重载不清 localStorage 和主进程里的状态:用例要改这些的话,在这里自己复原,或者每个用例新起一个实例。
  async fresh(s) {
    if (!s.attached) await s.win.reload({ waitUntil: 'domcontentloaded' })
    if (!(await shellReady(s.win))) throw new Error('主壳没露出来')
    const errors = []
    const onError = (e) => errors.push(e.message)
    s.win.on('pageerror', onError)
    return { win: s.win, attached: s.attached, errors, off: () => s.win.off('pageerror', onError) }
  },
  cleanup: (ctx) => ctx.off(),

  cases: {
    'main-window': async ({ win, errors }, t) => {
      const r = await win.evaluate(() => ({ kind: document.documentElement.dataset.window, lang: document.documentElement.lang }))
      t.check('主窗标记 data-window=main', r.kind === 'main', JSON.stringify(r))
      t.check('<html lang> 已按语言设好', r.lang === 'zh-CN' || r.lang === 'en', r.lang)
      t.check('用例期间没有页面错误', errors.length === 0, errors.join(' / '))
    },
    'ribbon-spaces': async ({ win }, t) => {
      const n = await win.locator('.rb-slot[data-id^="space:"]').count()
      t.check('Ribbon 上至少有一个 Space 槽', n > 0, `n=${n}`)
    },
  },

  async teardown(s) {
    if (!s) return
    await s.close()
    fs.rmSync(s.home, { recursive: true, force: true })
  },
})
