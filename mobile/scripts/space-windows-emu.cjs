/** Run on an English Pixel launcher, portrait, with a signed-in disposable native preview.
 * Leaves two pinned shortcuts on the test launcher. SPACE_B may name an installed plugin Space.
 * SHOT_DIR optionally records Recents. Use ANDROID_SERIAL to select the emulator.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const h = require('./lib/emu-cdp.cjs')
const pkg = 'com.forsion.tangu.nativepreview'
const second = process.env.SPACE_B || 'home'
const mainComponent = pkg + '/com.forsion.tangu.MainActivity'
const shellSpace = "document.querySelector('.mb-shell')?.dataset.space"
const nav = "document.querySelector('.mb-shell')?.dataset.nav"
const shots = process.env.SHOT_DIR
const restoreEvidence = `({
  restored: window.__forsionRestored === true,
  space: ${shellSpace},
  nav: ${nav},
  snapshots: Object.keys(localStorage)
    .filter(key => key.startsWith('forsion_restore_v1_space_tangu'))
    .map(key => JSON.parse(localStorage.getItem(key))?.onMain === true),
})`
const cloudAccount = "localStorage.getItem('forsion.cloudCacheAccount')"

function mainIcon() {
  h.adb('shell', 'am', 'start', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', '-n', mainComponent)
}

function attach(space) {
  return h.connect(pkg, 9345, 30000, (page) => new URL(page.url).searchParams.get('space') === space)
}

function shortcut(id) {
  const dump = h.adb('shell', 'dumpsys', 'shortcut', '-p', pkg)
  const block = dump.split('ShortcutInfo {').find((s) => s.startsWith('id=space:' + id + ','))
  return block && { pinned: /flags=.*\[[^\]]*Pin/.test(block), label: /^\s*shortLabel=(.*?), resId=/m.exec(block)?.[1] }
}

async function pin(cdp, id) {
  if (!shortcut(id)?.pinned) {
    const result = await cdp.eval(`Capacitor.Plugins.SpaceShortcuts.pin(${JSON.stringify({ id, label: id })})`)
    const { hit, nodes } = await h.waitNodes((l) => l.find((n) => /^(add|add automatically|add to home screen|添加|自动添加|添加到主屏幕)$/i.test(n.text)))
    assert.ok(hit, 'launcher confirmation for ' + id + ': ' + JSON.stringify({ result, nodes: nodes?.filter(n => n.text).map(n => [n.text, n['resource-id']]) }))
    h.tapNode(hit)
    await h.pause(500)
  }
  const info = shortcut(id)
  assert.ok(info?.pinned && info.label, 'pinned ' + id)
  return info.label
}

function tasks() {
  const result = new Map()
  const dump = h.adb('shell', 'dumpsys', 'activity', 'recents')
  for (const block of dump.split(/\* Recent #\d+: /).slice(1)) {
    if (!block.split('\n')[0].includes(pkg)) continue
    const id = /Task\{\S+ #(\d+)/.exec(block)?.[1]
    const space = /dat=tangu:\/\/space\?id=([^\s}]+)/.exec(block)?.[1]
    if (space && block.includes('mActivityComponent=' + pkg + '/com.forsion.tangu.SpaceActivity')) {
      assert.ok(!result.has(space), 'duplicate task for ' + space)
      result.set(space, id)
    } else if (block.includes('mActivityComponent=' + pkg + '/com.forsion.tangu.AppActivity')) result.set('main', id)
  }
  return result
}

async function waitForDocumentFocus(id) {
  const focus = new RegExp('topResumedActivity=.*SpaceActivity t' + tasks().get(id) + '\\b')
  const limit = Date.now() + 8000
  while (!focus.test(h.adb('shell', 'dumpsys', 'activity', 'activities'))) {
    assert.ok(Date.now() < limit, 'shortcut focused ' + id)
    await h.pause(200)
  }
}

async function open(label, id) {
  await h.tapLauncherShortcut(label)
  const c = await attach(id)
  assert.equal(await h.waitPage(c, shellSpace, 30000), id)
  await waitForDocumentFocus(id)
  return c
}

async function run() {
  mainIcon()
  const main = await attach(null)
  const original = await h.waitPage(main, shellSpace, 30000)
  assert.ok(original, 'signed-in main window')
  const account = await main.eval(cloudAccount)
  assert.ok(account, 'test account must have a stable account identity across cold launches')
  const a = await pin(main, 'tangu')
  const b = await pin(main, second)
  let first = await open(a, 'tangu')
  await first.eval("window.__spaceReuseProbe = 1")
  if (await first.eval(nav) === 'list') {
    await first.eval("document.querySelector('.mb-drawer--left [data-act=list-fab], .mb-drawer--left [data-act=new-chat]')?.click()")
  }
  assert.ok(await h.waitPage(first, nav + " === 'detail'"), 'entered Tangu detail')
  const other = await open(b, second)
  const before = tasks()
  assert.ok(before.has('tangu') && before.has(second) && before.get('tangu') !== before.get(second))
  first.close()
  first = await open(a, 'tangu')
  assert.equal(await first.eval('window.__spaceReuseProbe'), 1, 'same live WebView')
  assert.equal(await first.eval(nav), 'detail')
  const beforeKill = await first.eval(restoreEvidence)
  assert.equal(await main.eval(shellSpace), original)
  h.key(187)
  await h.pause(700)
  if (shots) { fs.mkdirSync(shots, { recursive: true }); h.screenshot(shots, 'recents') }
  mainIcon()
  assert.equal(await main.eval(shellSpace), original)
  assert.deepEqual(tasks(), before)
  console.log('PASS launcher A/B/A, preserved Tangu detail, independent main; tasks', Object.fromEntries(before))
  for (const c of [first, other, main]) c.close()

  h.key(3)
  await h.pause(2500)
  // am kill can leave a recently active debug process alive. Kill only the preview's own UID
  // after its activities have stopped, leaving Android's tasks and saved instance state intact.
  const pid = h.adb('shell', 'pidof', pkg).trim()
  assert.match(pid, /^\d+$/)
  h.adb('shell', 'run-as', pkg, 'kill', '-9', pid)
  const deadline = Date.now() + 5000
  while (h.adb('shell', `pidof ${pkg} || true`).trim() === pid) {
    assert.ok(Date.now() < deadline, 'process actually killed')
    await h.pause(100)
  }
  const restored = await open(a, 'tangu')
  assert.equal(await restored.eval(cloudAccount), account, 'the same account owns the restored window')
  const onDetail = await h.waitPage(restored, nav + " === 'detail'")
  if (!onDetail) assert.fail('restored navigation after process death: ' + JSON.stringify({ beforeKill, after: await restored.eval(restoreEvidence) }))
  assert.equal(tasks().get('tangu'), before.get('tangu'))
  restored.close()
  const recovered = await open(b, second)
  assert.equal(tasks().get(second), before.get(second))
  recovered.close()
  console.log('PASS process death and independent task restoration')
  // Simulate an old pin which still explicitly addresses the main Activity.
  h.adb('shell', 'am', 'start', '-f', '0x14000000', '-n', pkg + '/com.forsion.tangu.AppActivity',
    '-a', 'android.intent.action.VIEW', '-d', 'tangu://space?id=tangu')
  await waitForDocumentFocus('tangu')
  const legacy = await attach('tangu')
  assert.equal(await legacy.eval(nav), 'detail')
  assert.equal(tasks().get('tangu'), before.get('tangu'))
  legacy.close()
  // Swipe just the Space card away after the overview transition has settled.
  h.key(187)
  await h.pause(800)
  const card = await h.waitNodes((l) => l.find((n) => n['resource-id'].endsWith(':id/task') &&
    n['content-desc'].endsWith(a) && n.rect.cx > 150))
  assert.ok(card.hit, 'Tangu card in Recents')
  const { cx, cy } = card.hit.rect
  h.adb('shell', 'input', 'swipe', String(cx), String(cy), String(cx), '100', '180')
  const closedBy = Date.now() + 5000
  while (tasks().has('tangu')) {
    assert.ok(Date.now() < closedBy, 'the selected card was dismissed')
    await h.pause(200)
  }
  assert.equal(tasks().get(second), before.get(second))
  assert.equal(tasks().get('main'), before.get('main'))
  console.log('PASS legacy shortcut and closing only one Space')
}
run().then(() => { h.tree.stop(); process.exit(0) }).catch((e) => { console.error(e); h.tree.stop(); process.exit(1) })
