/**
 * npm run emu:dbversion，连接装有可调试包的安卓设备。只用本机库，不登录、不切库。
 * 欢迎页没有 window.amadeus，在 WebView 内加载本检出的本机库桥，文件仍由安卓 Filesystem 读写。
 * 已打开本机库时直接用安装包中的桥。输出标明验证的是哪份代码。
 */
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const path = require('node:path')
const h = require('./lib/emu-cdp.cjs')
const PKG = process.env.PKG || 'com.forsion.tangu'

function localBridge() {
  const { buildSync } = require('esbuild')
  const source = buildSync({
    absWorkingDir: path.resolve(__dirname, '..'),
    entryPoints: ['src/amadeus/mobileAmadeusBridge.ts'],
    bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'localBridge',
    external: ['@capacitor/core', '@capacitor/filesystem'],
    define: { 'process.env.NODE_ENV': '"production"' },
  }).outputFiles[0].text
  // 复用已注册的原生插件。欢迎页的临时桥不写应用偏好，也不在开库时清理回收站。
  return `(() => {
    const localStorage = { getItem: key => key === 'amadeus.trashDays' ? '0' : null }
    const require = id => {
      if (id === '@capacitor/core') return { Capacitor: window.Capacitor }
      if (id === '@capacitor/filesystem') return {
        Filesystem: window.Capacitor.Plugins.Filesystem, Directory: { Data: 'DATA' }, Encoding: { UTF8: 'utf8' }
      }
      throw new Error('Unknown module ' + id)
    }
    ${source}
    return localBridge.createMobileAmadeusBridge()
  })()`
}

async function probe(bridge, file) {
  const { readDatabase, writeDatabaseCas } = bridge
  const read = () => readDatabase(file, file)
  const table = name => ({ version: 2, name, columns: [{ id: 'n', name: 'N', type: 'text' }], rows: [] })
  const missing = await read()
  if (missing.status !== 'missing' || 'reason' in missing) throw new Error('无法确认临时文件不存在')
  const fs = window.Capacitor.Plugins.Filesystem
  const options = { directory: 'DATA', path: 'vault/' + file }
  const exists = async () => (await fs.readdir({ directory: 'DATA', path: 'vault' })).files.some(f => f.name === file)
  if (await exists()) throw new Error('临时文件已存在')
  try {
    const created = await writeDatabaseCas(file, table('Created'), '')
    const before = await read()
    if (!created.ok || !before.version || before.data.name !== 'Created') throw new Error('新建或回读失败')
    const saved = await writeDatabaseCas(file, table('Saved'), before.version)
    const after = await read()
    const raw = async () => (await fs.readFile({ ...options, encoding: 'utf8' })).data
    const text = await raw()
    const conflict = await writeDatabaseCas(file, table('Stale'), before.version)
    return { missing, created, first: before.version, saved, current: after.version, conflict,
      unchanged: text === await raw(), name: JSON.parse(text).name }
  } finally {
    if (await exists()) await fs.deleteFile(options)
    if (await exists()) throw new Error('临时文件清理失败：' + file)
  }
}

async function main() {
  h.adb('shell', 'am', 'start', '-n', `${PKG}/com.forsion.tangu.MainActivity`)
  const cdp = await h.connect(PKG, Number(process.env.CDP_PORT || 9367))
  try {
    assert.ok(await h.waitPage(cdp, "window.Capacitor?.getPlatform() === 'android' && !!window.Capacitor.Plugins.Filesystem", 20000),
      '未连接到安卓 Filesystem')
    const side = await cdp.eval('window.amadeusVaultMode?.side || null')
    if (side && side !== 'local') throw new Error('当前应用打开了云端库，探针不会切换智库')
    const bridge = side === 'local' ? 'window.amadeus' : localBridge()
    console.log(side ? '使用安装包的本机库桥' : '使用本检出的本机库桥和安卓原生文件系统')
    const file = `db-version-${randomUUID()}.db`
    const r = await cdp.eval(`(${probe})(${bridge}, ${JSON.stringify(file)})`)
    assert.deepEqual(r.missing, { status: 'missing' })
    assert.deepEqual(r.created, { ok: true, version: r.first })
    assert.ok(r.current && r.current !== r.first)
    assert.deepEqual(r.saved, { ok: true, version: r.current })
    assert.deepEqual(r.conflict, { ok: false, version: r.current })
    assert.equal(r.name, 'Saved')
    assert.ok(r.unchanged)
    console.log('PASS 安卓本机库：确认缺失、新建、正常写、拒绝过期版本、清理临时文件')
  } finally { cdp.close() }
}

main().catch(e => { console.error(e); process.exitCode = 1 })
