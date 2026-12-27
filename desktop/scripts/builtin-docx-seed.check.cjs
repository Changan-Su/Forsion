/** 随包 Better Docs、Better Sheets、Better Slides 的首次安装与升级。
 *  真 Electron × 桩引擎,隔离 TANGU_HOME,不碰用户数据。
 *  ① 全新 home:播种出钉的版本(package.json 里那个包的精确版本),带 SIGNATURE 和引擎那半 tangu-plugins/;
 *  ② 已有旧版(--old 给一个旧版 tgz,解进 <home>/plugins/<插件 id>):启动后换成钉的版本,旧文件不残留;
 *  两种情况下都按 electron/pinnedPluginKeys.json 的钉公钥验播种出的整包(含引擎那半)。
 *  用法(desktop/):先 `npx electron-vite build`;
 *    node scripts/builtin-docx-seed.check.cjs [--pkg docx|xlsx|pptx] [--old <旧版 .tgz>] */
const assert = require('assert/strict')
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const { launch, sleep } = require('./lib/uiux-electron.cjs')

const DESK = path.resolve(__dirname, '..')
const argv = process.argv.slice(2)
const PKGS = {
  docx: { id: 'docx-reader', engine: 'tangu-plugins/better-docs-proposals/dist/index.mjs' },
  pptx: { id: 'pptx-reader', engine: 'tangu-plugins/better-slides-proposals/dist/index.mjs' },
  xlsx: { id: 'xlsx-reader', engine: 'tangu-plugins/better-sheets-proposals/dist/index.mjs' },
}
const P = PKGS[argv.includes('--pkg') ? argv[argv.indexOf('--pkg') + 1] : 'docx']
if (!P) throw new Error('--pkg docx|xlsx|pptx')
const ID = P.id
const PIN = require(path.join(DESK, 'package.json')).dependencies[`@forsion/${ID}`]
const oldTgz = argv.includes('--old') ? argv[argv.indexOf('--old') + 1] : null
const results = []
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`) }

/** 播种出的整包(含引擎那半 tangu-plugins/)按桌面钉的公钥(electron/pinnedPluginKeys.json)验 SIGNATURE、逐个核 sha256。
 *  注意:docx-reader / xlsx-reader 不在引擎的官方公钥表(tangu-agent/src/plugins/officialKeys.ts)里,引擎那半按第三方插件加载 —— 设计如此,
 *  Work / Coding 会话里可用,Chat 预设不给;这里核的是「播种出的字节就是签过名的那份」。 */
async function signatureOk(home) {
  const crypto = require('crypto')
  const root = path.join(home, 'plugins', ID)
  const sig = JSON.parse(fs.readFileSync(path.join(root, 'SIGNATURE'), 'utf8'))
  const key = require(path.join(DESK, 'electron/pinnedPluginKeys.json')).find((x) => x.id === ID).signingKey
  const files = Object.fromEntries(Object.keys(sig.files).sort().map((k) => [k, sig.files[k]]))
  if (!crypto.verify(null, Buffer.from(JSON.stringify(files)), crypto.createPublicKey(key), Buffer.from(sig.sig, 'base64'))) return 'signature does not verify'
  for (const [rel, h] of Object.entries(files)) {
    if (crypto.createHash('sha256').update(fs.readFileSync(path.join(root, rel))).digest('hex') !== h) return `${rel} hash differs`
  }
  if (!Object.keys(files).includes(P.engine)) return 'engine half not signed'
  return true
}

async function round(label, preseed) {
  const run = await launch({
    tag: `${ID}-seed`, windowTimeoutMs: 120_000,
    beforeLaunch: ({ home }) => {
      if (!preseed) return
      const to = path.join(home, 'plugins', ID)
      fs.mkdirSync(to, { recursive: true })
      execFileSync('tar', ['-xzf', preseed, '-C', to, '--strip-components=1'])
      fs.writeFileSync(path.join(to, 'stale-from-old.txt'), 'old')
    },
  })
  try {
    const root = path.join(run.home, 'plugins', ID)
    let m = null
    for (let i = 0; i < 60; i++) {
      try { m = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')) } catch { m = null }
      if (m && m.version === PIN) break
      await sleep(500)
    }
    check(`${label}:播种出钉的版本 ${PIN}`, m?.version === PIN, `实际 ${m?.version}`)
    check(`${label}:带 SIGNATURE 和引擎那半`, fs.existsSync(path.join(root, 'SIGNATURE')) && fs.existsSync(path.join(root, P.engine)))
    if (preseed) check(`${label}:旧版的文件没留下`, !fs.existsSync(path.join(root, 'stale-from-old.txt')))
    const sv = await signatureOk(run.home).catch((e) => String(e))
    check(`${label}:整包(含引擎那半)按钉公钥验签、逐个哈希一致`, sv === true, sv === true ? '' : sv)
    const bundles = await run.win.evaluate(() => window.forsion?.plugins?.list?.().catch?.(() => null) ?? null).catch(() => null)
    if (bundles) check(`${label}:插件列表里有 ${ID} ${PIN}`, JSON.stringify(bundles).includes(ID))
  } finally { await run.close() }
}

;(async () => {
  await round('全新 home', null)
  if (oldTgz) await round('从旧版升级', oldTgz)
  const ok = results.every(Boolean)
  console.log(ok ? `\nALL PASS (${results.length})` : `\n${results.filter((x) => !x).length} FAILED`)
  process.exit(ok ? 0 : 1)
})().catch((e) => { console.error(e); process.exit(1) })
