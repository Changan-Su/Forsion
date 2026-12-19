// Built Electron + an isolated server/scripts/marketplace-fixture.ts + public skills.sh/GitHub.
// Run with SKILLS_SH_FIXTURE=http://127.0.0.1:<fixture port>. Production is never used as a write target.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const electron = require('./lib/launch-electron.cjs')
const desktop = path.resolve(__dirname, '..')

async function main() {
  const fixture = new URL(process.env.SKILLS_SH_FIXTURE)
  assert.equal(fixture.origin, 'http://127.0.0.1:' + fixture.port)
  const calls = []
  const relay = http.createServer((req, res) => {
    calls.push(req.url)
    if (req.url === '/api/market/collected/skills-sh/forsion-store.json') {
      res.setHeader('Content-Type', 'application/json')
      return res.end(JSON.stringify({ schema: 1, title: 'skills.sh', items: [], truncated: true }))
    }
    if (req.url.replace(/&review=v1$/, '').replace(/&kinds=automation$/, '') === '/api/market/items?type=skill&include=storefront') {
      res.setHeader('Content-Type', 'application/json')
      return res.end(JSON.stringify({ items: [{ id: 'official-sample', type: 'skill', name: 'Forsion sample', source: 'zip',
        author: 'Forsion', publisher: 'official', installSlug: 'market-sample', summary: 'Exact fixture match', minAppVersion: '2.0.0', latestVersion: '1.0.0', downloads: 1 }] }))
    }
    const proxy = http.request(new URL(req.url, fixture), { method: req.method, headers: req.headers }, upstream => {
      res.writeHead(upstream.statusCode, upstream.headers)
      upstream.pipe(res)
    })
    proxy.on('error', () => { res.writeHead(502); res.end() })
    req.pipe(proxy)
  })
  await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + relay.address().port
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-skills-sh-'))
  const home = path.join(tmp, 'home'), data = path.join(tmp, 'user')
  fs.mkdirSync(home); fs.mkdirSync(data + '-dev')
  fs.writeFileSync(path.join(data + '-dev', 'tangu-desktop-config.json'), JSON.stringify({ mode: 'managed', cloudUrl: base, unitHostEnabled: false, mirror: 'global' }))
  const env = { ...process.env, TANGU_HOME: home, TANGU_CLOUD_URL: base }
  delete env.TANGU_BACKEND_URL
  let app, panel
  try {
    app = await electron.launch({ args: ['--user-data-dir=' + data, '--lang=en-US', desktop], cwd: desktop, env, timeout: 60000 })
    const win = await app.firstWindow()
    await win.waitForSelector('#root')
    await win.evaluate(() => window.tangu.openFloatingPanel({ id: 'market', title: 'Market', builtin: 'market' }))
    panel = await (async () => {
      for (let i = 0; i < 100; i++) {
        const found = app.windows().find(w => w.url().includes('window=floating') && w.url().includes('market'))
        if (found) return found
        await win.waitForTimeout(150)
      }
      throw new Error('Store did not open')
    })()
    panel.on('pageerror', error => console.error('Renderer:', error.message))
    panel.setDefaultTimeout(30000)
    const search = panel.locator('.mk-search input')
    await search.fill('Forsion sample')
    await panel.locator('.mk-card-title', { hasText: 'Forsion sample' }).waitFor()
    await panel.waitForTimeout(450)
    assert(!calls.some(p => p.startsWith('/api/market/skills-sh?')), 'official match must not contact skills.sh')
    await panel.getByRole('button', { name: /^(Skills|技能)$/ }).first().click()
    await panel.locator('.mk-refine').click()
    await panel.locator('[data-market-compat-filter]').click()
    const section = panel.locator('[data-market-section="25aae625"]')
    const popular = section.locator('[data-market-live-skill]').first()
    await popular.waitFor()
    const order = await panel.locator('[data-market-section]').evaluateAll(groups => groups.map(group => group.getAttribute('data-market-section')))
    assert(order.indexOf('forsion') >= 0 && order.indexOf('forsion') < order.indexOf('25aae625'))
    await popular.locator('.mk-card-summary').waitFor()
    if (process.env.SHOT_DIR) await panel.screenshot({ path: path.join(process.env.SHOT_DIR, 'skills-sh-popular.png') })
    await popular.locator('.mk-card-title').click()
    await panel.locator('[data-market-live-preview] .mk-readme').waitFor()
    assert(!calls.includes('/api/market/skills-sh/resolve'), 'viewing documentation must not resolve/install a skill')
    await panel.locator('[data-market-live-preview] .mk-detail-back').click()
    await panel.locator('[data-store-source="25aae625"]').click()
    await panel.locator('[data-market-live-skill]').first().waitFor()
    console.log('PASS official skill short-circuit, automatic popular cards with summaries, and read-only details')
    await search.fill('remotion-best-practices')
    const blocked = panel.locator('[data-market-live-skill="remotion-dev/skills/remotion-best-practices"]')
    await blocked.locator('.mk-card-title').click()
    const preview = panel.locator('[data-market-live-preview]')
    await preview.locator('.mk-readme').waitFor()
    await preview.getByRole('button', { name: /^(Install|安装)$/ }).click()
    await preview.getByRole('alert').filter({ hasText: /installation audit|安装审计/ }).waitFor()
    await preview.locator('.mk-readme').waitFor()
    assert.equal(await panel.locator('[data-store-source-install]').count(), 0)
    await preview.locator('.mk-detail-back').click()
    console.log('PASS an audit-blocked skill still opens its documentation and explains the install failure')
    await panel.getByRole('button', { name: /^(Store home|商店首页)$/ }).click()
    await search.fill('a11y-debugging')
    const hit = panel.locator('[data-market-live-skill="chromedevtools/chrome-devtools-mcp/a11y-debugging"]')
    await hit.waitFor()
    if (process.env.SHOT_DIR) await panel.screenshot({ path: path.join(process.env.SHOT_DIR, 'skills-sh-search.png') })
    await hit.locator('button.btn').click()
    const confirm = panel.locator('[data-store-source-install]')
    await confirm.click()
    const slug = 'src-25aae625-a11y-debugging'
    const skill = path.join(home, 'tangu', 'skills', slug, 'SKILL.md')
    const deadline = Date.now() + 90000
    while (!fs.existsSync(skill) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 250))
    const local = await panel.evaluate(() => window.tangu.marketInstalled())
    assert(local.skill?.some(entry => entry.slug === slug), 'Install missing from native inventory: ' + JSON.stringify(local.skill))
    const installed = await fs.promises.readdir(path.dirname(skill), { recursive: true })
    assert(installed.includes('SKILL.md'), 'Installed files: ' + installed.join(', '))
    assert(installed.includes(path.join('references', 'a11y-snippets.md')))
    assert.match(fs.readFileSync(skill, 'utf8'), /name:\s*["']?a11y-debugging/)
    assert(calls.includes('/api/market/skills-sh/resolve'))
    await panel.getByRole('button', { name: /^(Uninstall|卸载)$/ }).waitFor()
    await panel.getByRole('button', { name: /Installing|安装中/ }).waitFor({ state: 'hidden' })
    if (process.env.SHOT_DIR) await panel.screenshot({ path: path.join(process.env.SHOT_DIR, 'skills-sh-installed.png') })
    console.log('PASS native search → resolve → confirm → installed SKILL.md')
  } catch (error) {
    console.error('Installed skill files:', fs.readdirSync(home, { recursive: true }).filter(name => name.includes('a11y-debugging')).slice(0,35))
    console.error('Store requests:', calls.filter(p => p.includes('/market/')).slice(-30))
    if (panel) console.error((await panel.locator('body').innerText().catch(() => '')).split('Troubleshooting')[0].slice(0,1300))
    throw error
  } finally {
    if (app) await app.close()
    relay.closeAllConnections(); await new Promise(resolve => relay.close(resolve))
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
