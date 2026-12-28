// 「从其他 AI 导入」里 MCP 那一格的真机走查:真 standalone 引擎 × 真 Electron 设置页,隔离的家目录里摆着别家的配置。
// config.json 没有 mcp 段、mcp.json 还是真源时:
//   ① mcp.json 坏了 → 完成页说明是哪个文件、原有设置没动;两份文件一个字节不变
//   ② mcp.json 修好了 → 新的导进来(停用),原有的一个不少;mcp.json 照样不变
// 先 `cd ../tangu-agent && npm run build` 与 `npx electron-vite build`。用法:node scripts/ai-import-mcp.electron.cjs(MCP_IMPORT_SHOTS=<目录> 指定截图位置)
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const { spawn } = require('node:child_process')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const ROOT = path.resolve(__dirname, '..')
const ENGINE = path.join(ROOT, '..', 'tangu-agent')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-ai-import-mcp-'))
const userHome = path.join(root, 'user') // 别家的配置摆在这里
const home = path.join(root, 'forsion'), engineHome = path.join(home, 'tangu') // 与安装版同形:共享域 = home,引擎 home = home/tangu
const shots = process.env.MCP_IMPORT_SHOTS || path.join(root, 'shots')
const TOKEN = 'mcp-import-e2e'
const configFile = path.join(home, 'config.json'), legacyFile = path.join(engineHome, 'mcp.json')
const put = (file, body) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body)) }
let passed = 0
const check = (name, ok) => { if (!ok) throw new Error(`FAIL ${name}`); passed++; console.log(`PASS ${name}`) }
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })
async function until(fn, ms, what) {
  const end = Date.now() + ms
  for (;;) { const v = await fn().catch(() => undefined); if (v) return v; if (Date.now() > end) throw new Error(`timeout: ${what}`); await new Promise(r => setTimeout(r, 150)) }
}

async function main() {
  const entry = path.join(ENGINE, 'dist', 'standalone', 'main.js')
  if (!fs.existsSync(entry) || !fs.existsSync(path.join(ROOT, 'out', 'main', 'main.js'))) throw new Error('build first: tangu-agent `npm run build` and desktop `npx electron-vite build`')
  fs.mkdirSync(shots, { recursive: true })
  put(path.join(userHome, '.claude.json'), { mcpServers: { github: { command: 'gh-mcp', args: ['serve'] } } })
  put(path.join(userHome, '.kimi-code', 'mcp.json'), { mcpServers: { files: { command: 'files-mcp', cwd: '/work' } } })
  // config.json 已经在、但没有 mcp 段:引擎首启迁移不跑,mcp.json 一直是真源
  put(configFile, { updater: { beta: false } })
  const broken = '{"mcpServers":{"mine":{"command":"my-'
  put(legacyFile, broken)

  // 各家的自定义目录变量会把扫描带到这台电脑真实的配置上
  const { CLAUDE_CONFIG_DIR, CODEX_HOME, KIMI_CODE_HOME, ...clean } = process.env
  const env = { ...clean, HOME: userHome, USERPROFILE: userHome, TANGU_HOME: engineHome, TANGU_IMPORT_HOME: userHome }
  const port = await freePort()
  const engineLog = fs.openSync(path.join(root, 'engine.log'), 'a')
  const engine = spawn(process.execPath, [entry, '--port', String(port), '--host', '127.0.0.1', '--data-dir', path.join(root, 'state.db'), '--cloud-url', 'http://127.0.0.1:9', '--token', TOKEN], {
    env: { ...env, TANGU_BROWSER_CDP: 'off', TANGU_BROWSER_EXTENSION: '0' }, stdio: ['ignore', engineLog, engineLog],
  })
  let app
  try {
    const engineUrl = `http://127.0.0.1:${port}`
    await until(async () => (await fetch(`${engineUrl}/health`)).ok, 60000, 'engine /health')
    const userdata = path.join(root, 'userdata')
    for (const dir of [userdata, `${userdata}-dev`]) put(path.join(dir, 'tangu-desktop-config.json'), { mode: 'external', backendUrl: engineUrl, token: TOKEN, cloudUrl: 'http://127.0.0.1:9' })
    app = await electron.launch({ args: [`--user-data-dir=${userdata}`, '--lang=zh-CN', ROOT], cwd: ROOT, env: { ...env, FORSION_WORKSPACE_DIR: path.join(root, 'workspace'), TANGU_BACKEND_URL: engineUrl, TANGU_HARNESS_QUIET: '1' } })
    const main = await app.firstWindow()
    await main.waitForSelector('#root', { timeout: 40000 })
    check('leave onboarding', await skipOnboarding(main))
    check('the app knows the engine address', (await main.evaluate(() => window.tangu.getConfig())).backendUrl === engineUrl)
    check('config.json has no mcp section to begin with', !('mcp' in JSON.parse(fs.readFileSync(configFile, 'utf8'))))

    await main.evaluate(() => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: 'skills/k-discovery', n: Date.now() } }))
    const win = await until(async () => { for (const w of app.windows()) if (!w.isClosed() && w.url().includes('window=floating') && await w.locator('.settings-nav').count()) return w }, 20000, 'settings window')
    await app.evaluate(({ BrowserWindow }) => { for (const b of BrowserWindow.getAllWindows()) if (b.webContents.getURL().includes('window=floating')) b.setContentSize(1180, 820) })
    const shot = async (name) => { await win.waitForTimeout(300); await win.screenshot({ path: path.join(shots, `${name}.png`) }) }
    /** 打开导入单、两个 MCP 都勾上、导入。 */
    const importBoth = async (name) => {
      await win.locator('button.btn.primary', { hasText: '开始导入' }).click()
      await win.locator('.imp-sheet[data-ai-import-step="sources"]').waitFor({ timeout: 15000 })
      await win.locator('.imp-foot .btn.primary').click()
      await win.locator('.imp-sheet[data-ai-import-step="review"]').waitFor({ timeout: 15000 })
      for (const key of ['mcp:claude-code:github', 'mcp:kimi-code:files']) await win.locator(`[data-ai-import-row="${key}"] input`).check()
      check('the Kimi Code server is listed under its product name', (await win.locator('[data-ai-import-row="mcp:kimi-code:files"]').textContent()).includes('Kimi Code'))
      if (name) await shot(name)
      await win.locator('.imp-foot .btn.primary').click()
      await win.locator('.imp-sheet[data-ai-import-step="done"]').waitFor({ timeout: 15000 })
    }

    // ── ① 坏的 mcp.json ──
    const configBefore = fs.readFileSync(configFile, 'utf8')
    await importBoth('A-review')
    const alert = await win.locator('[data-ai-import-mcp-error]').textContent()
    check(`the done page names the damaged file and says nothing changed: ${alert}`, alert.includes('MCP 服务器没有导入，原有的 MCP 设置没有改动。') && alert.includes(legacyFile))
    check('no "imported" row when nothing was written', await win.locator('[data-ai-import-result]').count() === 0)
    check('the damaged mcp.json is byte-identical', fs.readFileSync(legacyFile, 'utf8') === broken)
    check('config.json got no mcp section', !('mcp' in JSON.parse(fs.readFileSync(configFile, 'utf8'))) && fs.readFileSync(configFile, 'utf8') === configBefore)
    await shot('B-damaged')
    await win.locator('.imp-foot .btn.primary').click()

    // ── ② 修好之后 ──
    const healthy = JSON.stringify({ note: 'kept', mcpServers: { mine: { command: 'my-mcp', enabled: false }, other: { url: 'https://mcp.example.com', enabled: false } } })
    put(legacyFile, healthy)
    await importBoth()
    check('the done page reports two imported servers', (await win.locator('[data-ai-import-result]').textContent()).includes('导入了 2 个 MCP 服务器'))
    const { mcpServers } = JSON.parse(fs.readFileSync(configFile, 'utf8')).mcp
    check('the existing servers are all still there', mcpServers.mine?.command === 'my-mcp' && mcpServers.other?.url === 'https://mcp.example.com')
    check('imported servers are turned off', mcpServers.github?.enabled === false && mcpServers.files?.enabled === false && mcpServers.files.cwd === '/work')
    check('mcp.json is byte-identical', fs.readFileSync(legacyFile, 'utf8') === healthy)
    await shot('C-imported')
    console.log(`ALL PASS (${passed}) shots: ${shots}`)
  } catch (e) {
    for (const [i, w] of (app?.windows() ?? []).entries()) await w.screenshot({ path: path.join(shots, `failed-${i}.png`) }).catch(() => {})
    throw e
  } finally {
    await app?.close().catch(() => {})
    engine.kill('SIGTERM')
  }
}
main().catch(e => { console.error(e); console.error(`engine log: ${path.join(root, 'engine.log')}`); process.exitCode = 1 })
