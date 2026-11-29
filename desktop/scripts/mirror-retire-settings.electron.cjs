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
        sealed: { agents: true, plugins: true }, takeover: [], recoveryCount: 0, mirrorRetire,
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
