/** Genuine Electron folder drag -> headed Chrome / Edge, Chrome's native folder picker, and the
 * open-extensions buttons launching the installed browsers.
 * All desktop input, clipboard and Explorer operations are CI-only. */
const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { fileURLToPath } = require('node:url')
const { chromium } = require('playwright-core')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const run = promisify(execFile), sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const ROOT = path.resolve(__dirname, '..'), ID = 'gpajikakdmhjebadgcbmhidkkajclfoi'
async function until(name, condition, timeout=15000) {
  const end=Date.now()+timeout
  while(Date.now()<end){if(await condition())return;await sleep(100)}
  throw new Error(name)
}
async function main() {
  if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true') throw new Error('Native Clip check requires a dedicated GitHub Actions Windows desktop')
  const packagedExe=process.env.FORSION_CLIP_NATIVE_EXE
  const output = path.join(ROOT, 'outputs/windows-clip-native',packagedExe?'packaged':'source'); fs.mkdirSync(output, { recursive: true })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'Forsion Clip 中文 ')), userData = path.join(home, 'userdata')
  const desktop = async (action, args = []) => (await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-File', path.join(__dirname, 'lib/windows-clip-desktop.ps1'), '-Action', action, ...args], { windowsHide: true, timeout: 30000 })).stdout.trim()
  const status = { enabled: true, port: 47655, listening: true, error: '', connected: false, clients: [], lastClient: null, extensionId: ID, extensionDir: '/unused/bundled', code: 'tangu:47655:' + 'ab'.repeat(24) }
  const stub = await startStubEngine({ handle: ({ path: p }) => p === '/agent/browser-extension' ? status : undefined })
  for (const dir of [userData, userData + '-dev']) {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'managed', backendUrl: stub.url, token: 'e2e', cloudUrl: 'http://127.0.0.1:9', browserEnabled: false, unitHostEnabled: false }))
  }
  let app, browser, settings, copyDir, deadline, phase='launch'
  const stage=name=>{phase=name;console.log('STAGE '+name);fs.writeFileSync(path.join(output,'stage.json'),JSON.stringify({phase,time:new Date().toISOString()},null,2))}
  const checks = []
  const check = (name, value, details) => { checks.push({ name, ok: !!value, details }); assert.ok(value, name + ': ' + JSON.stringify(details)); console.log('PASS ' + name) }
  try {
    await Promise.race([(async()=>{
    app = await electron.launch({ ...(packagedExe?{executablePath:packagedExe}:{}),args: [`--user-data-dir=${userData}`, '--lang=en-US',...(packagedExe?[]:[ROOT])], cwd: ROOT,
      env: { ...process.env, FORSION_TEST_DESKTOP: '', TANGU_HARNESS_QUIET: '0', TANGU_HOME: home, TANGU_BACKEND_URL: stub.url } })
    const runtime=await app.evaluate(({app})=>({packaged:app.isPackaged,appData:app.getPath('appData'),resources:process.resourcesPath,electron:process.versions.electron,version:app.getVersion(),appPath:app.getAppPath()}))
    check('runtime uses the intended genuine source or packaged application',runtime.packaged===!!packagedExe,runtime)
    fs.writeFileSync(path.join(output,'runtime.json'),JSON.stringify({runtime,commit:process.env.GITHUB_SHA,windows:os.release()},null,2))
    const win = await app.firstWindow()
    await app.context().route('**/agent/**', route => {
      const url = new URL(route.request().url())
      return route.continue({ url: stub.url + url.pathname + url.search })
    })
    check('the real main window exits onboarding', await skipOnboarding(win))
    await win.waitForFunction(async () => (await window.tangu.getConfig()).backendState?.state === 'ready', null, {timeout:60000})
    const mainWindowId = await app.evaluate(({ BrowserWindow }, url) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === url)?.id, win.url())
    assert.ok(mainWindowId, 'Find the harness main window before opening Settings')
    const opened = app.waitForEvent('window')
    await win.evaluate(() => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: 'browser', nonce: Date.now() } }))
    settings = await opened
    const chip = settings.getByTestId('browser-extension-drag')
    const showClip = async () => {
      await settings.locator('.settings-main').waitFor()
      if (!await chip.isVisible()) await settings.locator('.settings-nav-parent > button', { hasText: /^(浏览器控制|Browser control)$/ }).click()
      await chip.waitFor({ timeout: 30000 })
    }
    await showClip()
    const id = await app.evaluate(({ BrowserWindow }, url) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === url)?.id, settings.url())
    await settings.evaluate(()=>{window.__clipNativeClicks=[];document.addEventListener('click',event=>window.__clipNativeClicks.push({trusted:event.isTrusted,text:event.target.closest('button')?.textContent||event.target.textContent?.slice(0,100)}),{capture:true,passive:true})})
    const activateSettings = async () => {
      const hwnd=await app.evaluate(({BrowserWindow},id)=>BrowserWindow.fromId(id).getNativeWindowHandle().readBigUInt64LE().toString(),id)
      await desktop('activate',['-FromWindow',hwnd])
    }
    const nativeClick = async locator => {
      await activateSettings()
      await locator.evaluate(element=>{element.focus({preventScroll:true});element.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})})
      await locator.click({trial:true,timeout:10000})
      const before=await settings.evaluate(()=>window.__clipNativeClicks.length), expected=await locator.innerText()
      const box=await locator.boundingBox()
      const geo=await app.evaluate(({BrowserWindow},id)=>{const w=BrowserWindow.fromId(id);return {bounds:w.getContentBounds(),zoom:w.webContents.getZoomFactor(),hwnd:w.getNativeWindowHandle().readBigUInt64LE().toString()}},id)
      const viewport=await settings.evaluate(()=>({width:innerWidth,height:innerHeight,focused:document.hasFocus()}))
      assert.ok(box&&box.x>=0&&box.y>=0&&box.x+box.width<=viewport.width&&box.y+box.height<=viewport.height&&viewport.focused,'Native click target must be inside the focused settings viewport: '+JSON.stringify({box,viewport}))
      await desktop('click',['-FromWindow',geo.hwnd,'-FromX',String(Math.round((box.x+box.width/2)*geo.zoom)),'-FromY',String(Math.round((box.y+box.height/2)*geo.zoom))])
      await until('native button click is observed',()=>settings.evaluate(({before,expected})=>window.__clipNativeClicks.slice(before).some(click=>click.trusted&&click.text?.trim()===expected.trim()),{before,expected}),5000).catch(()=>{})
      const clicks=await settings.evaluate(()=>window.__clipNativeClicks)
      fs.writeFileSync(path.join(output,`click-${before}.json`),JSON.stringify({box,geo,clicks,expected},null,2))
      if(!clicks.slice(before).some(click=>click.trusted&&click.text?.trim()===expected.trim())) {
        await desktop('capture',['-Path',path.join(output,`click-${before}.png`)])
        throw new Error('Native click missed the intended settings button: '+JSON.stringify({expected,clicks}))
      }
    }
    const copied = await settings.evaluate(() => window.tangu.clipExtension.prepare(false)); copyDir = copied.dir
    const sameCopy = actual => {
      try { return typeof actual==='string'&&fs.realpathSync.native(actual).toLowerCase()===fs.realpathSync.native(copyDir).toLowerCase() } catch { return false }
    }
    const expectedCopy=packagedExe?path.join(runtime.appData,'Forsion','Forsion Clip'):path.join(home,'Forsion Clip')
    const sourceManifest=path.join(packagedExe?path.join(runtime.resources,'tangu-server/browser-extension'):path.join(ROOT,'node_modules/@forsion/clip/chrome-mv3'),'manifest.json')
    check('settings prepares the actual bundled extension at the correct runtime copy path',copyDir===expectedCopy&&fs.existsSync(path.join(copyDir,'manifest.json')),copied)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(copyDir,'manifest.json'),'utf8')),JSON.parse(fs.readFileSync(sourceManifest,'utf8')))
    check('the copied manifest matches the real runtime bundle',true)
    check('settings displays exactly the prepared copy path', (await settings.locator('.settings-browser-ext-panel').innerText()).includes(copyDir))
    // Windows browsers drop chrome:// / edge:// from the command line, so the
    // buttons open a new window of the installed browser and copy the address.
    // The runner image has both; prove the real process gets a visible window,
    // then close it so it cannot cover the drag target below.
    // Get-Process with no match leaves $? false, so Windows PowerShell exits 1
    // even with SilentlyContinue (CI 40008673200). These are cleanup / queries
    // whose output is checked separately; end with exit 0.
    const ps = async command => (await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `${command}; exit 0`], { windowsHide: true, timeout: 30000 })).stdout.trim()
    const userBrowsers = name => `Get-Process -Name ${name} -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -notmatch 'ms-playwright' }`
    check('settings offers both installed browsers', await settings.getByTestId('browser-extension-open-chrome').isVisible() && await settings.getByTestId('browser-extension-open-edge').isVisible())
    for (const [browserKey, processName, label] of [['chrome', 'chrome', 'Chrome'], ['edge', 'msedge', 'Edge']]) {
      await ps(`${userBrowsers(processName)} | Stop-Process -Force`)
      await nativeClick(settings.getByTestId(`browser-extension-open-${browserKey}`))
      const url = `${browserKey}://extensions`
      await until(`the ${label} extensions address reaches the clipboard`,async()=>await app.evaluate(({clipboard})=>clipboard.readText())===url)
      check(`Windows ${label} button copies the real extensions address`, await app.evaluate(({ clipboard }) => clipboard.readText()) === url)
      await until(`the ${label} paste prompt is visible`,async()=>new RegExp(`Opened a new ${label} window and copied ${url}`).test(await settings.getByTestId('browser-extension-open-note').innerText().catch(()=>'')))
      check(`the ${label} paste prompt names the browser, the address and Ctrl+L`, /Ctrl\+L, then Ctrl\+V and Enter/.test(await settings.getByTestId('browser-extension-open-note').innerText()))
      let windows=[]
      for(let i=0;i<60&&!windows.length;i++){ windows=JSON.parse(await ps(`ConvertTo-Json -Compress -InputObject @(${userBrowsers(processName)} | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object Id, Path, MainWindowTitle)`)||'[]'); if(!windows.length) await sleep(500) }
      fs.writeFileSync(path.join(output,`open-${browserKey}.json`),JSON.stringify(windows,null,2))
      await desktop('capture',['-Path',path.join(output,`open-${browserKey}.png`)])
      check(`the ${label} button launches the installed ${label} with a visible window`, windows.length>0, windows)
      await ps(`${userBrowsers(processName)} | Stop-Process -Force`)
    }
    await nativeClick(settings.getByRole('button', { name: /^(Copy path|复制路径)$/ }))
    await until('Copy path reaches the real clipboard',async()=>await app.evaluate(({clipboard})=>clipboard.readText())===copyDir)
    check('Copy path writes the exact extension directory', await app.evaluate(({ clipboard }) => clipboard.readText()) === copyDir)
    await nativeClick(settings.getByRole('button', { name: /^(Open extension folder|打开扩展文件夹)$/ }))
    let explorer
    for (let i=0;i<20;i++) { explorer = JSON.parse(await desktop('explorer', ['-Path', copyDir])); if(explorer.found) break; await sleep(300) }
    fs.writeFileSync(path.join(output,'explorer-info.json'),JSON.stringify(explorer,null,2))
    check('Open folder creates a real Explorer window at the copied directory', explorer?.found, explorer)
    await desktop('explorer', ['-Path', copyDir, '-Close'])
    const work = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
    // The runner has a 1024px desktop. Keep the real settings layout readable,
    // overlap Chrome behind it, and drop into Chrome's exposed right edge.
    const leftWidth = Math.min(820, work.width-160), chromeWidth=Math.min(600,work.width-200)
    await app.evaluate(({ BrowserWindow }, { id, mainWindowId, work, leftWidth }) => {
      // Settings is a top-level window. Leaving the maximized main window visible
      // lets it cover Chrome as soon as Settings comes to the foreground.
      BrowserWindow.fromId(mainWindowId).hide()
      const window=BrowserWindow.fromId(id)
      window.setMinimumSize(500,400); window.setBounds({x:work.x,y:work.y,width:leftWidth,height:work.height}); window.show(); window.focus()
    }, {id,mainWindowId,work,leftWidth})
    stage('launch Chrome')
    const launchChrome = profile => chromium.launchPersistentContext(path.join(home, profile), { headless: false, viewport: null, locale: 'en-US', ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--lang=en-US', '--no-first-run', '--no-default-browser-check', '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>', `--window-position=${work.x+work.width-chromeWidth},${work.y}`, `--window-size=${chromeWidth},${work.height}`] })
    browser = await launchChrome('chrome-drag')
    let page = browser.pages()[0]; await page.goto('chrome://extensions')
    fs.writeFileSync(path.join(output,'chrome.json'),JSON.stringify({version:browser.browser().version()},null,2))
    const observeDrops = () => page.evaluate(()=>{
      window.__clipNativeDrops=[]
      for(const type of ['dragenter','dragover','dragleave','drop']) document.addEventListener(type,event=>{
        const entry={type,trusted:event.isTrusted,types:Array.from(event.dataTransfer?.types||[]),names:Array.from(event.dataTransfer?.files||[],file=>file.name),target:event.target.tagName,time:performance.now()}
        window.__clipNativeDrops.push(entry)
        queueMicrotask(()=>{entry.defaultPrevented=event.defaultPrevented;entry.dragTarget=document.documentElement.classList.contains('drag-target')})
      },{capture:true,passive:true})
    })
    await observeDrops()
    const copyManifest=path.join(copyDir,'manifest.json')
    await app.evaluate(({BrowserWindow},{id,manifest})=>{
      globalThis.__clipNativeDragRequests=[]
      const contents=BrowserWindow.fromId(id).webContents, startDrag=contents.startDrag.bind(contents)
      contents.startDrag=item=>{
        // Windows returns from startDrag only after the drop. Read the copy before entering that loop.
        const version=JSON.parse(process.getBuiltinModule('fs').readFileSync(manifest,'utf8')).version
        globalThis.__clipNativeDragRequests.push({file:item.file,version})
        startDrag(item)
      }
    },{id,manifest:copyManifest})
    const seedOldCopy = async () => {
      // Only the source build uses the private temporary home. Never seed a packaged APPDATA copy.
      assert.ok(!packagedExe && copyDir===path.join(home,'Forsion Clip'))
      const stat=fs.lstatSync(copyManifest)
      assert.ok(fs.lstatSync(home).isDirectory() && fs.lstatSync(copyDir).isDirectory() && stat.isFile() && stat.nlink===1)
      assert.equal(fs.realpathSync.native(copyManifest),path.join(fs.realpathSync.native(home),'Forsion Clip','manifest.json'))
      const manifest=JSON.parse(fs.readFileSync(sourceManifest,'utf8'))
      assert.deepEqual(JSON.parse(fs.readFileSync(copyManifest,'utf8')),manifest)
      fs.writeFileSync(copyManifest,JSON.stringify({...manifest,version:'0.0.1'}))
      await settings.reload({waitUntil:'domcontentloaded'})
      await showClip()
      await settings.getByTestId('browser-extension-update-hint').waitFor()
      check('opening Settings leaves the older Clip copy in place',
        (await chip.innerText()).includes('0.0.1') && JSON.parse(fs.readFileSync(copyManifest,'utf8')).version==='0.0.1')
    }
    // Callback form works on both Chrome's and Edge's extensions pages.
    const info = () => page.evaluate(() => new Promise(resolve => chrome.developerPrivate.getExtensionsInfo({includeDisabled:true,includeTerminated:true}, resolve)))
    let browserName = 'Chrome'
    const dev = async enabled => {
      await page.bringToFront()
      const toggle=page.locator('extensions-toolbar').locator('#devMode')
      await toggle.waitFor()
      if(await toggle.evaluate(element=>element.checked)!==enabled) await toggle.click()
      await until('Chrome UI applies developer mode',()=>page.evaluate(enabled=>{const manager=document.querySelector('extensions-manager');return manager?.inDevMode===enabled&&manager?.shadowRoot?.querySelector('extensions-drop-overlay')?.dragEnabled===enabled},enabled),5000).catch(()=>{})
      const profile=await page.evaluate(()=>chrome.developerPrivate.getProfileConfiguration())
      const ui=await page.evaluate(()=>{const manager=document.querySelector('extensions-manager');return {inDevMode:manager?.inDevMode,dragEnabled:manager?.shadowRoot?.querySelector('extensions-drop-overlay')?.dragEnabled}})
      fs.writeFileSync(path.join(output,`developer-mode-${enabled}.json`),JSON.stringify({profile,ui},null,2))
      check('Chrome developer mode matches the real UI and native profile',profile.inDeveloperMode===enabled&&ui.inDevMode===enabled&&ui.dragEnabled===enabled,{profile,ui})
      await page.screenshot({path:path.join(output,`developer-mode-${enabled}.png`)})
    }
    const drag = async (accepted, releaseDuringUpdate=false) => {
      const pagesBefore=new Set(browser.pages())
      const requestsBefore=await app.evaluate(()=>globalThis.__clipNativeDragRequests.length)
      const dropsBefore=await page.evaluate(()=>window.__clipNativeDrops.length)
      await activateSettings(); await chip.evaluate(element=>element.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})); await chip.click({trial:true}); await sleep(300)
      const box=await chip.boundingBox()
      const geo=await app.evaluate(({BrowserWindow},id)=>{const w=BrowserWindow.fromId(id);return {bounds:w.getContentBounds(),outer:w.getBounds(),zoom:w.webContents.getZoomFactor(),hwnd:w.getNativeWindowHandle().readBigUInt64LE().toString()}},id)
      const from={x:Math.round((box.x+box.width/2)*geo.zoom),y:Math.round((box.y+box.height/2)*geo.zoom)}
      const to={x:Math.round((geo.outer.x+geo.outer.width+work.x+work.width)/2),y:Math.round(work.y+work.height*0.65)}
      assert.ok(from.x>=0&&from.y>=0&&from.x<geo.bounds.width&&from.y<geo.bounds.height&&to.x>geo.outer.x+geo.outer.width&&to.x<work.x+work.width,'Native drag endpoints must be visible on their real windows')
      fs.writeFileSync(path.join(output,'drag-points.json'),JSON.stringify({from,to,work,box,geo},null,2))
      const receiver = JSON.parse(await desktop('hit', ['-ToX', String(to.x), '-ToY', String(to.y)]))
      fs.writeFileSync(path.join(output, 'drag-receiver.json'), JSON.stringify(receiver, null, 2))
      check(`native drop point belongs to ${browserName}`, receiver.process === (browserName === 'Chrome' ? 'chrome' : 'msedge'), receiver)
      if(releaseDuringUpdate) {
        // Hold just this window's update until a real release. Keep the original IPC handler and disk copy.
        await app.evaluate(({BrowserWindow,ipcMain},id)=>{
          const contents=BrowserWindow.fromId(id).webContents
          const prepare=ipcMain._invokeHandlers?.get('clipExt:prepare')
          if(!prepare) throw new Error('Cannot observe the Clip update handler')
          globalThis.__clipReleasedDuringUpdate=false
          contents.ipc.handle('clipExt:prepare',async(event,update)=>{
            if(update) {
              globalThis.__clipReleasedDuringUpdate=await contents.executeJavaScript(`new Promise((resolve,reject)=>{
                const timer=setTimeout(()=>reject(new Error('No mouse release during Clip update')),8000)
                window.addEventListener('mouseup',event=>{
                  if(event.isTrusted && event.button===0) { clearTimeout(timer); resolve(true) }
                },{capture:true,once:true})
              })`)
            }
            return prepare(event,update)
          })
        },id)
      }
      try {
        await desktop('drag',['-FromWindow',geo.hwnd,'-FromX',String(from.x),'-FromY',String(from.y),'-ToX',String(to.x),'-ToY',String(to.y)])
        if(releaseDuringUpdate) await chip.filter({hasText:copied.bundled}).waitFor({timeout:10000})
      } finally {
        if(releaseDuringUpdate) await app.evaluate(({BrowserWindow},id)=>BrowserWindow.fromId(id).webContents.ipc.removeHandler('clipExt:prepare'),id)
      }
      await sleep(1800)
      const requests=await app.evaluate(()=>globalThis.__clipNativeDragRequests)
      const drops=await page.evaluate(()=>window.__clipNativeDrops)
      fs.writeFileSync(path.join(output,releaseDuringUpdate?'drop-released.json':`drop-${dropsBefore}.json`),JSON.stringify({requests,drops},null,2))
      const events=drops.slice(dropsBefore)
      if(releaseDuringUpdate) {
        check('a trusted mouse release reached Settings while the Clip update was pending',
          await app.evaluate(()=>globalThis.__clipReleasedDuringUpdate))
        check('releasing during the Clip update completes the copy without starting a drag or installing it',
          JSON.parse(fs.readFileSync(copyManifest,'utf8')).version===copied.bundled && requests.length===requestsBefore &&
          !events.some(event=>event.trusted && event.types.includes('Files')) && !(await info()).some(e=>e.id===ID),{requests,events})
        return
      }
      check('each native drag starts once with the current bundled Clip copy',
        requests.length===requestsBefore+1 && requests.at(-1).file===copyDir && requests.at(-1).version===copied.bundled,requests)
      const directoryTabs=browser.pages().filter(tab=>!pagesBefore.has(tab)&&tab.url().startsWith('file:')&&sameCopy(fileURLToPath(tab.url())))
      // Chromium refuses dragover with developer mode off, so the OS cannot
      // deliver an accepted drop. Observe trusted Files input without changing
      // that decision; filenames become readable only on an accepted drop.
      check(`each native folder drag is received by ${browserName}`,events.some(event=>['dragenter','dragover'].includes(event.type)&&event.trusted&&event.types.includes('Files'))||(!accepted&&directoryTabs.length===1),{events,directoryTabs:directoryTabs.map(tab=>tab.url())})
      if(accepted) check(`enabled ${browserName} developer mode accepts the actual folder drop`,events.some(event=>event.type==='drop'&&event.trusted&&event.types.includes('Files')&&event.names.includes(path.basename(copyDir))),events)
      if(!accepted&&directoryTabs.length) {
        fs.writeFileSync(path.join(output,'developer-off-behavior.json'),JSON.stringify({installed:(await info()).some(extension=>extension.id===ID),behavior:'Chrome opens the exact dropped directory as a file tab',urls:directoryTabs.map(tab=>tab.url())},null,2))
        await directoryTabs[0].screenshot({path:path.join(output,'developer-off-directory.png')})
        for(const tab of directoryTabs) await tab.close()
      }
    }
    stage('developer mode off native drag')
    await dev(false); await drag(false)
    check('native folder drag with developer mode off does not install Clip', !(await info()).some(e=>e.id===ID))
    await page.screenshot({path:path.join(output,'developer-off.png')})
    // The rejected OS drop opens a separate file tab. Start the positive case
    // with a fresh WebContents so its first dragenter is independently observed.
    // Keep the rejected-case event trace rather than mutating Chrome's handler.
    fs.writeFileSync(path.join(output,'developer-off-final-events.json'),JSON.stringify(await page.evaluate(()=>window.__clipNativeDrops),null,2))
    const rejectedPage=page
    stage('create independent positive Chrome page')
    page=await browser.newPage(); await page.goto('chrome://extensions'); await observeDrops(); await rejectedPage.close()
    stage('developer mode on native drag')
    await dev(true)
    if(!packagedExe) {
      stage('release while updating an older Clip copy')
      await seedOldCopy()
      await drag(false,true)
      stage('update an older Clip copy before dragging to Chrome')
      await seedOldCopy()
    }
    await drag(true)
    let installed
    for(let i=0;i<30;i++){ installed=(await info()).find(e=>e.id===ID);if(installed)break;await sleep(300) }
    await desktop('capture',['-Path',path.join(output,'native-drop.png')])
    check('real Electron native folder drag installs Clip as unpacked in Chrome', installed?.location==='UNPACKED' && installed?.state==='ENABLED' && installed.version===copied.bundled && sameCopy(installed?.path), installed)
    // A new browser profile makes the picker a genuinely independent install.
    // Chrome still prompts on management.uninstall(false), which is unrelated
    // to the installation paths under test and would leave a native modal open.
    stage('launch independent native picker profile')
    await settings.screenshot({path:path.join(output,'settings.png')})
    await app.evaluate(({BrowserWindow},id)=>BrowserWindow.fromId(id).hide(),id)
    await browser.close()
    browser = await launchChrome('chrome-picker')
    page=browser.pages()[0]; await page.goto('chrome://extensions'); await dev(true)
    check('independent picker profile starts without Clip',!(await info()).some(e=>e.id===ID))
    stage('open native folder picker')
    await page.bringToFront()
    stage('select the actual directory in native picker')
    await Promise.all([page.getByRole('button',{name:'Load unpacked',exact:true}).click(),desktop('picker',['-Path',copyDir])])
    for(let i=0;i<30;i++){ installed=(await info()).find(e=>e.id===ID);if(installed)break;await sleep(300) }
    check('native Load unpacked folder picker independently installs the copy',installed?.location==='UNPACKED' && installed?.state==='ENABLED' && sameCopy(installed?.path),installed)
    await page.screenshot({path:path.join(output,'native-picker-installed.png')})
    // Edge installs the same unpacked folder (same key-derived ID). Its own
    // extensions page attaches the drop handler only in developer mode, and
    // wraps the whole page (display: contents), so the same drop point works.
    stage('launch Edge')
    await browser.close()
    browserName = 'Edge'
    browser = await chromium.launchPersistentContext(path.join(home, 'edge-drag'), { channel: 'msedge', headless: false, viewport: null, locale: 'en-US', ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--lang=en-US', '--no-first-run', '--no-default-browser-check', '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>', `--window-position=${work.x+work.width-chromeWidth},${work.y}`, `--window-size=${chromeWidth},${work.height}`] })
    page = browser.pages()[0]; await page.goto('edge://extensions'); await observeDrops()
    fs.writeFileSync(path.join(output,'edge.json'),JSON.stringify({version:browser.browser()?.version(),url:page.url()},null,2))
    check('Edge starts without Clip',!(await info()).some(e=>e.id===ID))
    // At this width Edge folds the left sidebar (where its switch lives) into a
    // drawer; flip the real profile setting and require the page to react.
    await page.evaluate(()=>new Promise(resolve=>chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true},resolve)))
    // Edge builds this page from Fluent web components whose button role is
    // invisible to Playwright's getByRole (it finds no buttons at all); read
    // the browser's own accessibility tree instead (on/off verified locally).
    const edgeCdp=await page.context().newCDPSession(page)
    const loadUnpackedShown=async()=>(await edgeCdp.send('Accessibility.getFullAXTree')).nodes.some(n=>n.role?.value==='button'&&n.name?.value==='Load unpacked'&&!n.ignored)
    await until('Edge page shows Load unpacked',loadUnpackedShown,10000).catch(()=>{})
    const edgeProfile=await page.evaluate(()=>new Promise(resolve=>chrome.developerPrivate.getProfileConfiguration(resolve)))
    check('Edge developer mode is on in the real profile and its page shows Load unpacked',edgeProfile.inDeveloperMode===true&&await loadUnpackedShown(),edgeProfile)
    await page.screenshot({path:path.join(output,'edge-developer-mode.png')})
    stage('Edge native drag')
    await app.evaluate(({ BrowserWindow }, { id, work, leftWidth }) => {
      const window=BrowserWindow.fromId(id)
      window.setBounds({x:work.x,y:work.y,width:leftWidth,height:work.height}); window.show(); window.focus()
    }, {id,work,leftWidth})
    await drag(true)
    installed=undefined
    for(let i=0;i<30;i++){ installed=(await info()).find(e=>e.id===ID);if(installed)break;await sleep(300) }
    await desktop('capture',['-Path',path.join(output,'edge-native-drop.png')])
    check('real Electron native folder drag installs Clip as unpacked in Edge', installed?.location==='UNPACKED' && installed?.state==='ENABLED' && sameCopy(installed?.path), installed)
    await page.screenshot({path:path.join(output,'edge-installed.png')})
    stage('completed native checks')
    })(),new Promise((_,reject)=>{deadline=setTimeout(()=>reject(new Error('Native Clip deadline exceeded at '+phase)),300000)})])
  } catch(error) {
    console.error('Native Clip acceptance failed:',error)
    await desktop('capture',['-Path',path.join(output,'failure-desktop.png')]).catch(()=>{})
    throw error
  } finally {
    clearTimeout(deadline)
    fs.writeFileSync(path.join(output,'results.json'),JSON.stringify({checks,home,copyDir},null,2))
    if(settings&&!settings.isClosed()&&!fs.existsSync(path.join(output,'settings.png'))) await settings.screenshot({path:path.join(output,'settings.png')}).catch(()=>{})
    if(browser)await Promise.race([browser.close().catch(()=>{}),sleep(10000)])
    if(app) {
      const child=app.process()
      await app.context().unrouteAll({behavior:'ignoreErrors'}).catch(()=>{})
      await Promise.race([app.close().catch(()=>{}),sleep(8000)])
      if(child.exitCode===null) await run('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,timeout:10000}).catch(()=>{})
    }
    await Promise.race([stub.close(),sleep(5000)])
  }
}
main().catch(error=>{console.error(error);process.exitCode=1})
