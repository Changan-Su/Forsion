const assert = require('node:assert/strict')
const { resolve } = require('node:path')

const { setTimeout: delay } = require('node:timers/promises')

// Playwright's waitForFunction checks predicate truthiness before awaiting it.
// Poll the resolved IPC reply from Node, then ask the application to refresh.
async function waitForRetirementAndRefresh(settings, interval = 100) {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const phase = await settings.evaluate(async () => {
      const reply = await window.tangu.cloudInvoke('vaultsync:get', 'zh')
      return reply?.ok ? reply.value?.mirrorRetire?.phase : undefined
    })
    if (phase === 'done') {
      await settings.evaluate(() => window.dispatchEvent(new Event('focus')))
      return
    }
    await delay(interval)
  }
  throw new Error('The screenshot fixture did not return mirrorRetire.phase=done')
}

async function captureOnlineSurfaces(rig, settings) {
  const syncAnchor = '[data-setting-anchor="ssync-cloud"]'
  const group = settings.locator(syncAnchor)
  await group.getByText('这台可以在线打开，也可以落盘到这台。', { exact: true }).waitFor({ state: 'visible' })
  const open = { name: '在线打开', exact: true }
  const download = { name: '落盘到这台…', exact: true }
  for (const [id, disabled] of [['cloud-notes', true], ['work', false]]) {
    const row = group.locator(`[data-ssync-library="${id}"]`)
    await row.getByRole('button', open).waitFor({ state: 'visible' })
    assert.equal(await row.getByRole('button', open).isEnabled(), true)
    assert.equal(await row.getByRole('button', download).isDisabled(), disabled)
  }
  await rig.grab('5A-cloud-only-done', await rig.rectOf(syncAnchor, 6, settings), settings)

  settings = await rig.openSettings('units')
  const unitAnchor = '[data-setting-anchor="units-switch"]'
  const devices = settings.locator(unitAnchor)
  await devices.getByText('这台电脑', { exact: true }).waitFor({ state: 'visible' })
  assert.equal(await devices.getByText('云端', { exact: true }).count(), 0)
  assert.equal(await devices.getByText('Test device · 本机引擎', { exact: true }).count(), 1)
  await rig.grab('6A-devices-done', await rig.rectOf(unitAnchor, 6, settings), settings)

  const closed = settings.waitForEvent('close')
  await settings.evaluate(() => window.tangu.closeSelf())
  await closed
  await rig.win.evaluate(() => window.dispatchEvent(new Event('focus')))
  const toggle = rig.win.locator('.rb-toggle')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  const capsule = '.unitsw-pill'
  if (!await rig.win.locator(capsule).isVisible()) await rig.win.locator('[data-rb-more="bottom"]').click()
  await rig.win.locator(capsule).getByText('这台电脑', { exact: true }).waitFor({ state: 'visible' })
  await rig.grab('6A-ribbon-done', await rig.rectOf(capsule, 6))
}

async function capture(mode, { G6A_RIG, GENESIS_DESKTOP, EXTEND_PKG, OUT }) {
  const { launchRig } = require(resolve(G6A_RIG))
  const rig = await launchRig({
    mode,
    desktop: GENESIS_DESKTOP,
    extendPkg: EXTEND_PKG,
    outDir: resolve(OUT, mode),
  })
  try {
    // These handlers belong only to the Electron process the rig just launched.
    await rig.app.evaluate(({ ipcMain }) => {
      let mirrorRetire = { phase: 'blocked', reason: 'unpushed', pending: 3 }
      const cloudVaults = [
        { id: 'cloud-notes', libraryId: 'cloud-notes', name: 'Notes', kind: 'default', files: 41, devices: 0 },
        { id: 'work', libraryId: 'work', name: 'Work', kind: 'own', files: 8, devices: 1, deviceNames: ['Test device'] },
      ]
      const libraries = cloudVaults.map((vault) => ({
        ...vault, vaultId: vault.id, prefix: 'Amadeus/', nameKey: null, updatedAt: null, bytes: 0,
        devices: [],
      }))
      const replace = (channel, handle) => {
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, handle)
      }

      replace('vaultsync:get', () => ({ ok: true, value: {
        version: 2, mode: 'full', cadence: { kind: 'manual' },
        device: { id: 'test-device', name: 'Test device' }, bindings: [], localVaults: [],
        cloudVaults, serverCaps: { vaults: true, realMove: false },
        sealed: { agents: true, plugins: true }, takeover: [], recoveryCount: 0, onlineCapable: true, mirrorRetire,
      } }))
      replace('vaultsync:status', () => ({ ok: true, value: { mode: 'full', bindings: [], mirrorRetire } }))
      replace('vaultsync:libraries', () => ({ ok: true, value: {
        list: { generatedAt: new Date().toISOString(), libraries }, fetchedAt: Date.now(), stale: false,
      } }))
      replace('vaultsync:run', (_event, args) => {
        if (args?.reason === 'focus') return { ok: true }
        if (!args || Object.keys(args).length) throw new Error('Expected an unscoped manual sync')
        setTimeout(() => { mirrorRetire = { phase: 'done', unconfirmedBytes: 2048 } }, 700)
        return { ok: true }
      })
    })

    let settings = await rig.openSettings('forsion', 'f-sync')
    const legacyCard = () => settings.locator('section.settings-panel').filter({
      has: settings.getByText('在线同步（云端智库）', { exact: true }),
    })
    await legacyCard().getByRole('switch', { name: '与云端智库同步' }).waitFor({ state: 'visible' })
    await rig.grab('D4-legacy', null, settings)

    settings = await rig.openSettings('sync', 's-remote')
    const group = settings.locator('[data-setting-anchor="ssync-cloud"]')
    const pending = group.locator('[data-ssync-mirror-retire="pending"]')
    await pending.scrollIntoViewIfNeeded()
    const anchorLabel = await pending.evaluate((element) => element.previousElementSibling?.querySelector('b')?.textContent)
    assert.equal(anchorLabel, '云端笔记')
    await rig.grab('D5-blocked', await rig.rectOf('[data-setting-anchor="ssync-cloud"]', 6, settings), settings)

    await pending.getByRole('button', { name: '再同步一次' }).click()
    await waitForRetirementAndRefresh(settings)
    const archive = group.locator('[data-ssync-mirror-retire="archived"]')
    await archive.scrollIntoViewIfNeeded()
    assert.match(await archive.innerText(), /2 KB/)
    await rig.grab('D5-archived', await rig.rectOf('[data-setting-anchor="ssync-cloud"]', 6, settings), settings)
    await captureOnlineSurfaces(rig, settings)

    settings = await rig.openSettings('forsion', 'f-sync')
    await settings.locator('[data-setting-anchor="memory-sync"]').waitFor({ state: 'visible' })
    await legacyCard().waitFor({ state: 'detached' })
    await rig.grab('D4-done', null, settings)
  } finally {
    await rig.close()
  }
}

async function selftest() {
  let reads = 0
  let refreshed = false
  globalThis.window = {
    tangu: {
      async cloudInvoke() {
        const phase = ++reads === 1 ? 'blocked' : 'done'
        return { ok: true, value: { mirrorRetire: { phase } } }
      },
    },
    dispatchEvent(event) {
      assert.equal(event.type, 'focus')
      assert.equal(reads, 2, 'focus must follow a resolved done response')
      refreshed = true
    },
  }
  const settings = {
    evaluate: async (callback) => callback(),
    // The old Playwright wait saw the first Promise as truthy and returned its value once.
    waitForFunction: async (predicate) => predicate(),
  }
  try {
    await waitForRetirementAndRefresh(settings, 0)
    assert.ok(refreshed)
    console.log('mirror-retire screenshots: refresh waits for a resolved done reply')
    const shots = []
    const fakePage = {
      evaluate: async () => {},
      waitForEvent: async (event) => { assert.equal(event, 'close') },
      locator: (path) => ({
        locator: (row) => ({ getByRole: (_role, options) => ({
          waitFor: async () => {},
          isEnabled: async () => options.name === '在线打开',
          isDisabled: async () => row.includes('cloud-notes'),
        }) }),
        getByText: (text) => ({ waitFor: async () => {}, count: async () => Number(text !== '云端') }),
        getAttribute: async () => 'false',
        isVisible: async () => true,
        click: async () => assert.equal(path, '.rb-toggle'),
      }),
    }
    await captureOnlineSurfaces({
      win: fakePage,
      openSettings: async (tab) => { assert.equal(tab, 'units'); return fakePage },
      rectOf: async (selector) => ({ selector }),
      grab: async (id, rect) => shots.push([id, rect.selector]),
    }, fakePage)
    assert.deepEqual(shots, [
      ['5A-cloud-only-done', '[data-setting-anchor="ssync-cloud"]'],
      ['6A-devices-done', '[data-setting-anchor="units-switch"]'],
      ['6A-ribbon-done', '.unitsw-pill'],
    ])
    console.log('mirror-retire screenshots: 5A sync, 6A devices and 6A ribbon crops scheduled')
  } finally {
    delete globalThis.window
  }
}

async function main() {
  if (process.argv.includes('--selftest')) return selftest()
  const { G6A_RIG, GENESIS_DESKTOP, EXTEND_PKG, OUT } = process.env
  if (!G6A_RIG || !GENESIS_DESKTOP || !EXTEND_PKG || !OUT) {
    throw new Error('Set G6A_RIG, GENESIS_DESKTOP, EXTEND_PKG and OUT')
  }
  for (const mode of ['light', 'dark']) {
    await capture(mode, { G6A_RIG, GENESIS_DESKTOP, EXTEND_PKG, OUT })
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
