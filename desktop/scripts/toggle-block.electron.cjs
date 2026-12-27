// 真 Electron：临时笔记库 × 生产构建 × 深浅色/英文/窄窗口截图。
// 先 npm run build，再 node scripts/toggle-block.electron.cjs。
const fs = require('fs'), os = require('os'), path = require('path')
const assert = require('node:assert/strict')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const ROOT = path.resolve(__dirname, '..')
const SHOTS = process.env.TOGGLE_SHOTS || path.join(os.tmpdir(), 'amadeus-toggle-electron')
const NOTE = 'Toggle interaction'
const seed = [
  '把细节收进折叠块，让笔记更容易阅读。', '',
  '> [!fold]+ 项目计划 · Project plan', '>',
  '> 点击标题直接编辑，左侧三角控制展开与收起。', '>',
  '> 第二段正文保持在折叠内。', '>', '> 第三段正文也一起收起。', '>',
  '> - 整理需求与参考', '> - 验证鼠标和键盘操作', '>',
  '> > [!fold]- 更多细节 · Details', '> >', '> > 嵌套折叠保持独立状态。', '',
  '> [!fold]- 很长的标题会自然换行，左侧的展开按钮始终与第一行对齐', '>', '> 隐藏的正文。', '',
  '> [!fold]+', '', '折叠块之后继续写正文。', '',
].join('\n')
let checks = 0
function check(name, condition) { assert.ok(condition, name); checks++; console.log('PASS', name) }
async function main() {
  check('生产构建存在', fs.existsSync(path.join(ROOT, 'out/main/main.js')))
  fs.mkdirSync(SHOTS, { recursive: true })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-toggle-'))
  const vault = path.join(home, 'vault')
  const userdata = path.join(home, 'userdata')
  const file = path.join(vault, `${NOTE}.md`)
  fs.mkdirSync(vault, { recursive: true })
  fs.writeFileSync(file, seed)
  const stub = await startStubEngine({ sessions: [], messages: [], agents: [], engines: [] })
  for (const dir of [userdata, `${userdata}-dev`]) {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }))
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'e2e' }))
  }
  let app
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${userdata}`, '--lang=zh-CN', ROOT], cwd: ROOT,
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url },
    })
    const win = await app.firstWindow()
    await win.waitForSelector('#root', { timeout: 40000 })
    await skipOnboarding(win)
    const open = async (mode, locale, width) => {
      await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 900), width)
      await win.evaluate(({ mode, locale }) => {
        localStorage.setItem('forsion_default_space', 'amadeus')
        localStorage.setItem('forsion_theme_lang', 'genesis-2')
        localStorage.setItem('forsion_theme_pref', mode)
        localStorage.setItem('tangu_locale', locale)
        localStorage.removeItem('forsion_theme_forced_scheme')
      }, { mode, locale })
      await win.reload({ waitUntil: 'domcontentloaded' })
      await skipOnboarding(win)
      await win.waitForSelector('.am-app', { timeout: 40000 })
      const row = win.locator('.t2s-srow', { hasText: NOTE }).first()
      if (!await row.isVisible()) await win.locator('.dv-edge-left').click().catch(() => {})
      await row.click({ timeout: 20000 })
      await win.waitForSelector('.unified-body .callout-fold', { timeout: 20000 })
      await win.evaluate(() => document.fonts.ready)
      await win.mouse.move(12, 12)
      await win.waitForTimeout(350)
      check(`${mode}/${locale} 使用真实主题`, await win.evaluate((mode) => document.documentElement.dataset.mode === mode, mode))
    }
    await open('light', 'zh', 1280)
    if (process.argv.includes('--double-enter')) {
      const errors = []
      win.on('pageerror', (e) => errors.push(e.message))
      const pm = '.unified-body .ProseMirror'
      const first = win.locator(`${pm} > .callout-fold`).first()
      const title = first.locator(':scope > p').first()
      const arrow = title.locator('.callout-chevron')
      const bodyTexts = ['点击标题直接编辑', '第二段正文', '第三段正文', '嵌套折叠保持独立状态']
      const snapshots = []
      const snapshot = async (key) => {
        snapshots.push({ key, html: await win.locator(pm).innerHTML(), text: await win.locator(pm).innerText() })
        fs.writeFileSync(path.join(SHOTS, 'double-enter-timeline.json'), JSON.stringify(snapshots, null, 2))
        await win.screenshot({ path: path.join(SHOTS, `double-enter-${key}.png`) })
      }
      await title.click({ position: { x: 180, y: 12 } })
      await win.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End')
      await snapshot('before')
      await win.keyboard.press('Enter')
      await snapshot('first')
      await win.keyboard.press('Enter')
      await snapshot('second')
      const ownedText = await first.textContent()
      check('两次回车没有拆出普通引用或空折叠块', await win.locator(`${pm} > blockquote:not(.callout-fold)`).count() === 0
        && bodyTexts.every(text => ownedText.includes(text)) && await first.locator('.callout-empty').count() === 0)
      await win.keyboard.type('New body text')
      check('两次回车后输入仍属于原折叠块', (await first.innerText()).includes('New body text'))
      await win.waitForTimeout(1400)
      const edited = fs.readFileSync(file, 'utf8')
      check('真实磁盘保存保留新增正文和后续内容', /^> New body text$/m.test(edited)
        && /^> 第二段正文/m.test(edited) && /^> 第三段正文/m.test(edited))
      await arrow.click()
      await win.waitForTimeout(1400)
      check('真实客户端编辑后仍整体收起', !/第二段正文|第三段正文|New body text/.test(await win.locator(pm).innerText()))
      await snapshot('collapsed')
      await app.close()
      app = await electron.launch({
        args: [`--user-data-dir=${userdata}`, '--lang=zh-CN', ROOT], cwd: ROOT,
        env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url },
      })
      const reopened = await app.firstWindow()
      reopened.on('pageerror', (e) => errors.push(e.message))
      await reopened.waitForSelector('#root', { timeout: 40000 })
      await skipOnboarding(reopened)
      await reopened.locator('.t2s-srow', { hasText: NOTE }).first().click({ timeout: 30000 })
      await reopened.waitForSelector(`${pm} > .callout-fold`, { timeout: 20000 })
      const fold = reopened.locator(`${pm} > .callout-fold`).first()
      check('关闭并重启客户端保留完整折叠及收起状态', await fold.locator('.callout-chevron').first().getAttribute('aria-expanded') === 'false'
        && !(await reopened.locator(pm).innerText()).includes('New body text')
        && bodyTexts.every(text => fs.readFileSync(file, 'utf8').includes(text)))
      await fold.locator('.callout-chevron').first().click()
      await reopened.waitForFunction(() => !document.querySelector('.callout-fold[data-fold-animating]'))
      check('重启后展开找回全部正文', (await fold.innerText()).includes('New body text')
        && (await fold.innerText()).includes('第三段正文'))
      await reopened.screenshot({ path: path.join(SHOTS, 'double-enter-restarted.png') })
      check('真实客户端无渲染异常', errors.length === 0)
      console.log(`${checks} checks passed; screenshots: ${SHOTS}`)
      return
    }
    const arrow = win.locator('.unified-body .ProseMirror > .callout-fold > p > .callout-chevron').first()
    check('生产笔记显示四枚 SVG 折叠按钮', await win.locator('.unified-body .callout-chevron svg').count() === 4)
    check('只读打开不改文件', fs.readFileSync(file, 'utf8') === seed)
    await win.screenshot({ path: path.join(SHOTS, 'light-zh.png') })
    const fold = win.locator('.unified-body .ProseMirror > .callout-fold').first()
    const paragraphs = fold.locator(':scope > p')
    const count = await paragraphs.count()
    await paragraphs.nth(2).click({ position: { x: 80, y: 10 } })
    await win.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home')
    await win.waitForFunction(() => {
      const s = getSelection()
      return s?.isCollapsed && s.anchorOffset === 0 && s.anchorNode?.textContent === '第二段正文保持在折叠内。'
    })
    await win.keyboard.press('Backspace')
    check('正文行首退格只合并相邻段落，后续内容留在折叠内', await paragraphs.count() === count - 1
      && (await paragraphs.nth(1).innerText()).includes('第二段正文保持在折叠内。')
      && (await fold.innerText()).includes('第三段正文也一起收起。')
      && await win.locator('.unified-body .ProseMirror > blockquote:not(.callout-fold)').count() === 0)
    await win.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
    check('一次撤销恢复原段落及完整折叠结构', await paragraphs.count() === count && await paragraphs.nth(2).innerText() === '第二段正文保持在折叠内。')
    await win.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+Shift+z')
    check('重做仍把正文留在同一折叠块', await paragraphs.count() === count - 1 && (await fold.innerText()).includes('第三段正文也一起收起。'))
    await arrow.click()
    await win.waitForTimeout(1400)
    check('编辑后收起隐藏后续全部正文', !/第二段正文|第三段正文/.test(await win.locator('.unified-body .ProseMirror').innerText()))
    check('点击后真实落盘折叠状态与完整子内容', fs.readFileSync(file, 'utf8').includes('[!fold]- 项目计划') && fs.readFileSync(file, 'utf8').includes('嵌套折叠保持独立状态'))
    check('落盘的后续正文仍有引用前缀', /^> .*第二段正文/m.test(fs.readFileSync(file, 'utf8')) && /^> 第三段正文/m.test(fs.readFileSync(file, 'utf8')))
    await win.screenshot({ path: path.join(SHOTS, 'edited-collapsed.png') })
    await open('dark', 'zh', 1280)
    check('重开保留折叠状态', await arrow.getAttribute('aria-expanded') === 'false')
    check('重开仍隐藏全部后续正文', !/第二段正文|第三段正文/.test(await win.locator('.unified-body .ProseMirror').innerText()))
    await arrow.click()
    await win.waitForTimeout(1400)
    await win.mouse.move(12, 12)
    await win.screenshot({ path: path.join(SHOTS, 'dark-zh.png') })
    await open('light', 'en', 1280)
    check('英文空块提示', await win.getByRole('button', { name: 'Empty toggle. Click to add content.' }).isVisible())
    await win.screenshot({ path: path.join(SHOTS, 'light-en.png') })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(620, 900))
    await win.waitForTimeout(350)
    await win.screenshot({ path: path.join(SHOTS, 'narrow-en.png') })
    check('窄窗口文档无横向溢出', await win.locator('.unified-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    console.log(`${checks} checks passed; screenshots: ${SHOTS}`)
  } finally {
    await app?.close().catch(() => {})
    await stub.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
