/**
 * Android 插件宿主 + 应用市场数据层单测 —— `npm run test:plugins`(mobile 目录,不用先 build)。
 * 对象:src/plugins/pluginHost.ts(listPlugins / uninstallPlugin / 插件私有数据双槽写)与 src/plugins/mobileMarket.ts
 * (解析 → 下载 → 校验 → 解包 → 落盘)。文件系统用内存替身(PluginFs 接缝),下载 / 云端接口用假函数 —— 不碰 Capacitor。
 * 真浏览器里的整条链(市场 → 安装 → 插件跑起来 → 数据跨重载)在 scripts/plugin-install.e2e.cjs。
 */
const assert = require('node:assert/strict')
const path = require('node:path')
const { build } = require('esbuild')
const JSZip = require('jszip')

/** 被测模块打成**一个**包(同一份模块图,与 App 里一样):pluginHost 与 mobileMarket 共用 pluginFs 里的目录锁、
 *  同一个 UnpackLimitError 类 —— 各打各的包就成了两份互不相识的副本。 */
const loadAll = async (entries, stubs = {}) => {
  const out = (await build({
    stdin: { contents: entries.map((e) => `export * from ${JSON.stringify(e)}`).join('\n'), resolveDir: __dirname, loader: 'ts' },
    external: Object.keys(stubs), bundle: true, write: false, logLevel: 'silent', platform: 'node', format: 'cjs',
  })).outputFiles[0].text
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', out)(mod, mod.exports, id => stubs[id] ?? require(id))
  return mod.exports
}

/** 内存 PluginFs:路径 → 字节;目录由文件路径隐含(与 Capacitor 一样,列不存在的目录抛错)。
 *  failWriteAt:第 n 次写只写进一半就「被杀」(抛错),模拟写到一半进程没了。
 *  failRenameAt:第 n 次改名什么都没动就抛错。rename 的语义同 Android:目标已存在 → 抛错,绝不覆盖。
 *  failReadOf:这个路径的文件在、却读不出来(EIO)。 */
function memFs() {
  const files = new Map()
  let writes = 0
  let renames = 0
  const api = {
    files,
    failWriteAt: -1,
    failRenameAt: -1,
    failReadOf: null,
    renamed: [],
    async rename(from, to) {
      renames += 1
      if (renames === api.failRenameAt) throw new Error('rename killed')
      const keys = [...files.keys()]
      if (keys.some((k) => k.startsWith(`${to}/`))) throw new Error(`Destination directory exists: ${to}`)
      const moving = keys.filter((k) => k.startsWith(`${from}/`))
      if (!moving.length) throw new Error(`Folder does not exist: ${from}`)
      for (const k of moving) { files.set(`${to}/${k.slice(from.length + 1)}`, files.get(k)); files.delete(k) }
      api.renamed.push([from, to])
    },
    async readBytes(p) {
      if (!files.has(p)) throw new Error(`File does not exist: ${p}`)
      if (p === api.failReadOf) throw new Error('EIO')
      return files.get(p)
    },
    async writeBytes(p, bytes) {
      writes += 1
      if (writes === api.failWriteAt) { files.set(p, bytes.subarray(0, Math.floor(bytes.length / 2))); throw new Error('killed') }
      files.set(p, new Uint8Array(bytes))
    },
    async list(dir) {
      const pre = `${dir}/`
      const out = new Map()
      for (const k of files.keys()) {
        if (!k.startsWith(pre)) continue
        const rest = k.slice(pre.length)
        const [head, ...tail] = rest.split('/')
        out.set(head, tail.length ? 'directory' : 'file')
      }
      if (!out.size) throw new Error('Folder does not exist.')
      return [...out].map(([name, type]) => ({ name, type }))
    },
    async stat(p) {
      if (files.has(p)) return { type: 'file', size: files.get(p).length }
      for (const k of files.keys()) if (k.startsWith(`${p}/`)) return { type: 'directory', size: 0 }
      return null
    },
    async removeDir(p) { for (const k of [...files.keys()]) if (k.startsWith(`${p}/`)) files.delete(k) },
  }
  return api
}
const enc = (s) => new TextEncoder().encode(s)
const dec = (b) => new TextDecoder().decode(b)
const put = (fs, p, text) => fs.files.set(p, enc(text))
const manifest = (o) => JSON.stringify({ apiVersion: 1, version: '1.0.0', name: 'Demo', ...o })
/** 合规 icon.png 的最小头:签名 + IHDR 宽高。 */
function png(w, h) {
  const b = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b)
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20)
  return new Uint8Array(b)
}
async function zipOf(entries) {
  const z = new JSZip()
  for (const [n, c] of Object.entries(entries)) z.file(n, c)
  return new Uint8Array(await z.generateAsync({ type: 'uint8array' }))
}
/** 把中央目录里某个条目「声明的解压大小」改成谎报值(jszip 读包只认中央目录这一份)。 */
function lieAboutSize(bytes, entryName, declared) {
  const b = Buffer.from(bytes)
  let at = b.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])), n = 0
  while (at >= 0) {
    const nameLen = b.readUInt16LE(at + 28)
    if (b.subarray(at + 46, at + 46 + nameLen).toString() === entryName) { b.writeUInt32LE(declared, at + 24); n++ }
    at = b.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), at + 46)
  }
  assert.equal(n, 1, `central directory entry for ${entryName}`)
  return new Uint8Array(b)
}
/** 同长度换名:把字节里的占位名改成别的名字(CRC 只算内容,不算名)—— 造「原名」带穿越 / 绝对路径的条目。 */
function renameInZip(bytes, from, to) {
  assert.equal(from.length, to.length)
  const b = Buffer.from(bytes)
  const f = Buffer.from(from), t = Buffer.from(to)
  let i = b.indexOf(f), n = 0
  while (i >= 0) { t.copy(b, i); n++; i = b.indexOf(f, i + 1) }
  assert.ok(n >= 2, 'local header + central directory')
  return new Uint8Array(b)
}

const results = []
const test = async (name, fn) => {
  try { await fn(); results.push([name, true]); console.log(`PASS  ${name}`) }
  catch (e) { results.push([name, false]); console.log(`FAIL  ${name}\n      ${e && e.stack ? e.stack.split("\n").slice(0, 14).join('\n      ') : e}`) }
}

;(async () => {
  const {
    createPluginHost,
    createMobileMarket, createFetchDownload, createNativeDownload, isAllowedDownloadUrl, matchesIntegrity, MOBILE_MARKET_TYPES,
    countCentralHeaders, checkDeclaredSizes, declaredUnpackedSize, inflateCapped, unpackCapped, UnpackLimitError,
  } = await loadAll(['../src/plugins/pluginHost.ts', '../src/plugins/mobileMarket.ts', '../src/plugins/zipUnpack.ts'])
  const T = (k, v) => (v ? `${k}:${JSON.stringify(v)}` : k) // 文案替身:断言看键
  const host = (fs, appVersion = '2.11.4') => createPluginHost(fs, { appVersion: () => appVersion })

  // ── listPlugins ───────────────────────────────────────────────────────────
  await test('空目录 → [](插件根还不存在 = 一个都没装)', async () => {
    assert.deepEqual(await host(memFs()).listPlugins(), [])
  })

  await test('只读核对能区分未安装与清点失败，读取同版本的新代码且不恢复目录', async () => {
    const fs = memFs()
    const h = host(fs)
    assert.deepEqual(await h.inspectLocalPlugins(), [])
    put(fs, 'plugins/reader/manifest.json', manifest({ id: 'reader', version: '1' }))
    put(fs, 'plugins/reader/main.js', 'old')
    assert.equal((await h.inspectLocalPlugins())[0].code, 'old')
    put(fs, 'plugins/reader/main.js', 'new')
    assert.equal((await h.inspectLocalPlugins())[0].code, 'new')
    fs.list = async () => { throw new Error('EIO') }
    await assert.rejects(h.inspectLocalPlugins(), /EIO/)
    assert.deepEqual(fs.renamed, [])
  })

  await test('Android inspection rejects simultaneous list and stat failures instead of reporting an empty inventory', async () => {
    const Filesystem = {
      readdir: async () => { throw new Error('EIO listing') },
      stat: async () => { throw new Error('EIO stat') },
    }
    const { capacitorPluginFs } = await loadAll(['../src/plugins/capacitorPluginFs.ts'], {
      '@capacitor/core': {}, '@capacitor/filesystem': { Filesystem, Directory: { Data: 'synthetic' } },
    })
    const h = host(capacitorPluginFs())
    await assert.rejects(h.inspectLocalPlugins(), /EIO/)
    Filesystem.stat = async () => { throw Object.assign(new Error('missing'), { code: 'OS-PLUG-FILE-0008' }) }
    assert.deepEqual(await h.inspectLocalPlugins(), [])
  })

  await test('合法插件:manifest 映射与桌面同一份(名称 / 英文镜像 / 能力白名单)、读 main / README / CHANGELOG / 图标', async () => {
    const fs = memFs()
    put(fs, 'plugins/hello/manifest.json', manifest({ id: 'hello', nameEn: 'Hello', capabilities: ['activeWindow', 'bogus'], fileExtensions: ['.x.md', 3] }))
    put(fs, 'plugins/hello/main.js', 'ctx.x=1')
    put(fs, 'plugins/hello/README.md', '# hi')
    put(fs, 'plugins/hello/CHANGELOG.md', '## 1.0.0')
    fs.files.set('plugins/hello/icon.png', png(64, 64))
    const [inspected] = await host(fs).inspectLocalPlugins()
    assert.equal(inspected.dir, 'hello')
    assert.equal(inspected.code, 'ctx.x=1')
    assert.deepEqual(fs.renamed, [])
    const [p] = await host(fs).listPlugins()
    assert.equal(p.id, 'hello'); assert.equal(p.code, 'ctx.x=1'); assert.equal(p.nameEn, 'Hello')
    assert.deepEqual(p.capabilities, ['activeWindow']); assert.deepEqual(p.fileExtensions, ['.x.md'])
    assert.equal(p.readme, '# hi'); assert.equal(p.changelog, '## 1.0.0')
    assert.match(p.iconUrl, /^data:image\/png;base64,/)
    assert.equal(p.blocked, undefined); assert.equal(p.bundle, undefined); assert.equal(p.isDesktopOnly, undefined)
  })

  await test('图标不合规(非正方形 / 太大)→ 没有 iconUrl,插件照常列出', async () => {
    const fs = memFs()
    put(fs, 'plugins/a/manifest.json', manifest({ id: 'a' })); put(fs, 'plugins/a/main.js', '')
    fs.files.set('plugins/a/icon.png', png(128, 64))
    put(fs, 'plugins/b/manifest.json', manifest({ id: 'b' })); put(fs, 'plugins/b/main.js', '')
    fs.files.set('plugins/b/icon.png', new Uint8Array(300 * 1024))
    const list = await host(fs).listPlugins()
    assert.deepEqual(list.map((p) => [p.id, p.iconUrl]), [['a', undefined], ['b', undefined]])
  })

  await test('id 规则 = effectivePluginId:manifest id 非法回落目录名;两者皆非法拒载;同 id 先到先得(按目录名排序)', async () => {
    const fs = memFs()
    put(fs, 'plugins/dir-ok/manifest.json', manifest({ id: 'Bad.Id' })); put(fs, 'plugins/dir-ok/main.js', '1')
    put(fs, 'plugins/Bad_Dir/manifest.json', manifest({ id: 'NOPE' })); put(fs, 'plugins/Bad_Dir/main.js', '2')
    put(fs, 'plugins/a-first/manifest.json', manifest({ id: 'dup' })); put(fs, 'plugins/a-first/main.js', 'first')
    put(fs, 'plugins/b-second/manifest.json', manifest({ id: 'dup' })); put(fs, 'plugins/b-second/main.js', 'second')
    put(fs, 'plugins/.hidden/manifest.json', manifest({ id: 'hidden' })); put(fs, 'plugins/.hidden/main.js', '')
    const list = await host(fs).listPlugins()
    assert.deepEqual(list.map((p) => [p.id, p.code]), [['dup', 'first'], ['dir-ok', '1']])
  })

  await test('门禁:apiVersion 不符 → api;应用太旧 → minApp;宿主版本未知(Unreleased)不误杀;被闸的代码不读不发', async () => {
    const fs = memFs()
    put(fs, 'plugins/api2/manifest.json', manifest({ id: 'api2', apiVersion: 2 })); put(fs, 'plugins/api2/main.js', 'x')
    put(fs, 'plugins/newer/manifest.json', manifest({ id: 'newer', minAppVersion: '99.0.0' })); put(fs, 'plugins/newer/main.js', 'y')
    const list = await host(fs).listPlugins()
    assert.deepEqual(list.map((p) => [p.id, p.blocked, p.code]), [['api2', 'api', ''], ['newer', 'minApp', '']])
    const unknownVer = await host(fs, null).listPlugins()
    assert.deepEqual(unknownVer.map((p) => [p.id, p.blocked ?? null]), [['api2', 'api'], ['newer', null]])
  })

  await test('插件拓展(manifest extends,2026-12-05+):手机一律拒收 —— apiVersion 2 / 1 都列成 blocked:api、代码不读;Space 也不列', async () => {
    const fs = memFs()
    put(fs, 'plugins/base/manifest.json', manifest({ id: 'base' })); put(fs, 'plugins/base/main.js', 'base')
    put(fs, 'plugins/addon/manifest.json', manifest({ id: 'addon', apiVersion: 2, extends: { id: 'base' } })); put(fs, 'plugins/addon/main.js', 'addon-code')
    put(fs, 'plugins/addon/spaces/s/space.json', JSON.stringify({ id: 's', title: 'S' }))
    put(fs, 'plugins/old-style/manifest.json', manifest({ id: 'old-style', extends: { id: 'base' } })); put(fs, 'plugins/old-style/main.js', 'old-code')
    const list = await host(fs).listPlugins()
    assert.deepEqual(list.map((p) => [p.id, p.blocked ?? null, p.code]), [['addon', 'api', ''], ['base', null, 'base'], ['old-style', 'api', '']])
    assert.deepEqual(list.find((p) => p.id === 'addon').extends, [{ id: 'base' }]) // 认得出叠在谁上面(设置页归组用),但不装
    assert.deepEqual((await host(fs).listSpaces()).map((r) => r.plugin), [])
  })

  await test('isDesktopOnly:true → 列出为 blocked:desktopOnly、代码不读(没有 main.js 也照样列出);"true" 字符串不算声明', async () => {
    const fs = memFs()
    put(fs, 'plugins/desk/manifest.json', manifest({ id: 'desk', isDesktopOnly: true }))
    put(fs, 'plugins/loose/manifest.json', manifest({ id: 'loose', isDesktopOnly: 'true' })); put(fs, 'plugins/loose/main.js', 'z')
    const list = await host(fs).listPlugins()
    assert.deepEqual(list.map((p) => [p.id, p.blocked ?? null, p.code, p.isDesktopOnly ?? null]), [['desk', 'desktopOnly', '', true], ['loose', null, 'z', null]])
  })

  await test('main 读不到 / main 越界(../)/ manifest 坏 → 整个跳过(不伪装成已启用的空壳)', async () => {
    const fs = memFs()
    put(fs, 'plugins/nomain/manifest.json', manifest({ id: 'nomain' }))
    put(fs, 'plugins/escape/manifest.json', manifest({ id: 'escape', main: '../nomain/x.js' })); put(fs, 'plugins/nomain/x.js', 'evil')
    put(fs, 'plugins/broken/manifest.json', '{oops'); put(fs, 'plugins/broken/main.js', '')
    put(fs, 'plugins/arr/manifest.json', '[1]'); put(fs, 'plugins/arr/main.js', '')
    put(fs, 'plugins/sub/manifest.json', manifest({ id: 'sub', main: 'dist/index.js' })); put(fs, 'plugins/sub/dist/index.js', 'ok')
    const list = await host(fs).listPlugins()
    assert.deepEqual(list.map((p) => [p.id, p.code]), [['sub', 'ok']])
  })

  // ── listSpaces(插件包里带的 Space 配方)─────────────────────────────────────
  await test('listSpaces:各插件 spaces/<slug>/space.json 原样给出,归属 = 插件的生效 id(目录名 ≠ id 也认);没带 Space 的插件不出条目', async () => {
    const fs = memFs()
    assert.deepEqual(await host(fs).listSpaces(), []) // 插件根还不存在
    put(fs, 'plugins/market-slug/manifest.json', manifest({ id: 'real-id' })); put(fs, 'plugins/market-slug/main.js', '')
    put(fs, 'plugins/market-slug/spaces/desk/space.json', '{"id":"desk"}')
    put(fs, 'plugins/market-slug/spaces/b-second/space.json', '{"id":"second"}')
    put(fs, 'plugins/market-slug/spaces/empty/readme.txt', 'no space.json here')
    put(fs, 'plugins/market-slug/spaces/.hidden/space.json', '{"id":"hidden"}')
    put(fs, 'plugins/market-slug/spaces/loose.json', '{"id":"not-in-a-folder"}')
    put(fs, 'plugins/plain/manifest.json', manifest({ id: 'plain' })); put(fs, 'plugins/plain/main.js', '')
    assert.deepEqual(await host(fs).listSpaces(), [
      { slug: 'b-second', json: '{"id":"second"}', plugin: 'real-id' },
      { slug: 'desk', json: '{"id":"desk"}', plugin: 'real-id' },
    ])
  })

  await test('商店装的插件(market-<UUID>):配方里的视图改到运行身份,否则这个 Space 在手机上永远不出现', async () => {
    const fs = memFs()
    const store = 'market-00000000-0000-4000-8000-00000000000a'
    put(fs, `plugins/${store}/manifest.json`, manifest({ id: 'demo-suite' })); put(fs, `plugins/${store}/main.js`, '')
    put(fs, `plugins/${store}/spaces/demo/space.json`, JSON.stringify({ id: 'demo', layout: { main: [{ type: 'plugin:demo-suite:chat' }], left: [], right: [] }, requires: { views: ['plugin:demo-suite:chat', 'chat'] } }))
    const [space] = await host(fs).listSpaces()
    assert.equal(space.plugin, store)
    assert.deepEqual(JSON.parse(space.json).requires.views, [`plugin:${store}:chat`, 'chat'])
    assert.equal(JSON.parse(space.json).layout.main[0].type, `plugin:${store}:chat`)
  })

  await test('同一个包的普通目录 + 商店安装:只列商店那份的插件与 Space(桌面 / 引擎同一条规则)', async () => {
    const fs = memFs()
    const store = 'market-00000000-0000-4000-8000-00000000000a'
    for (const [dir, version] of [['demo-suite', '0.1.0'], [store, '0.5.0']]) {
      put(fs, `plugins/${dir}/manifest.json`, manifest({ id: 'demo-suite', version })); put(fs, `plugins/${dir}/main.js`, '')
      put(fs, `plugins/${dir}/spaces/demo/space.json`, '{"id":"demo"}')
    }
    assert.deepEqual((await host(fs).listPlugins()).map((p) => [p.id, p.version]), [[store, '0.5.0']])
    assert.deepEqual((await host(fs).listSpaces()).map((s) => s.plugin), [store])
    // 设置页的注记 / 「旧的安装」一节:商店那份带上它取代的旧副本(桌面 readExternalPlugins 同口径)
    assert.deepEqual((await host(fs).listPlugins())[0].supersedes, { id: 'demo-suite', dir: 'demo-suite', version: '0.1.0', name: 'Demo' })
  })

  await test('⚠️卸载商店版 + withSuperseded:旧普通目录一起删(否则卸完它立刻重新运行);不带就只删商店那份', async () => {
    const store = 'market-00000000-0000-4000-8000-00000000000a'
    const two = () => {
      const fs = memFs()
      for (const [dir, version] of [['demo-suite', '0.1.0'], [store, '0.5.0']]) { put(fs, `plugins/${dir}/manifest.json`, manifest({ id: 'demo-suite', version })); put(fs, `plugins/${dir}/main.js`, '') }
      put(fs, 'plugins/other/manifest.json', manifest({ id: 'other' })); put(fs, 'plugins/other/main.js', '')
      return fs
    }
    const dirs = (fs) => [...new Set([...fs.files.keys()].filter((k) => k.startsWith('plugins/')).map((k) => k.split('/')[1]))].sort()
    const a = two()
    await host(a).uninstallPlugin(store, { withSuperseded: true })
    assert.deepEqual(dirs(a), ['other'])
    const b = two()
    await host(b).uninstallPlugin(store)
    assert.deepEqual(dirs(b), ['demo-suite', 'other'])
    assert.deepEqual((await host(b).listPlugins()).map((p) => p.id).sort(), ['demo-suite', 'other']) // 旧副本回来运行 = 用户勾了「保留旧副本」
    // 清理旧副本 = 按它的 id 卸载:只删普通目录,商店那份不动、不再带注记
    const c = two()
    await host(c).uninstallPlugin('demo-suite')
    assert.deepEqual(dirs(c), [store, 'other'].sort())
    assert.equal((await host(c).listPlugins()).find((p) => p.id === store).supersedes, undefined)
  })

  await test('listSpaces 图标:iconFile 先找 Space 自己的目录、再找插件包根;不合规 / 越界的名字 / 没写 → 没有 iconUrl,配方照给', async () => {
    const fs = memFs()
    const spec = (iconFile) => JSON.stringify({ id: 'x', icon: 'video', iconFile })
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M4 4h16v16H4z"/></svg>'
    put(fs, 'plugins/p/manifest.json', manifest({ id: 'p' })); put(fs, 'plugins/p/main.js', '')
    fs.files.set('plugins/p/icon.png', png(128, 128)) // 插件图标
    put(fs, 'plugins/p/spaces/root/space.json', spec('icon.png')) // 自己目录里没放图 → 用插件图标
    put(fs, 'plugins/p/spaces/own/space.json', spec('icon.png'))
    fs.files.set('plugins/p/spaces/own/icon.png', png(64, 64)) // 自己放了一枚 → 用自己的
    put(fs, 'plugins/p/spaces/vector/space.json', spec('mark.svg')); put(fs, 'plugins/p/spaces/vector/mark.svg', svg)
    put(fs, 'plugins/p/spaces/badown/space.json', spec('icon.png'))
    fs.files.set('plugins/p/spaces/badown/icon.png', png(128, 64)) // 自己那枚不合规 → 退到包根的
    put(fs, 'plugins/p/spaces/escape/space.json', spec('../../icon.png'))
    put(fs, 'plugins/p/spaces/notsvg/space.json', spec('fake.svg')); put(fs, 'plugins/p/spaces/notsvg/fake.svg', 'plain text')
    put(fs, 'plugins/p/spaces/none/space.json', '{"id":"none","icon":"video"}')
    const by = Object.fromEntries((await host(fs).listSpaces()).map((s) => [s.slug, s.iconUrl]))
    const url = (bytes) => `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`
    assert.equal(by.root, url(png(128, 128)))
    assert.equal(by.own, url(png(64, 64)))
    assert.equal(by.badown, url(png(128, 128)))
    assert.equal(by.vector, `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`)
    assert.deepEqual([by.escape, by.notsvg, by.none], [undefined, undefined, undefined])
    assert.equal(Object.keys(by).length, 7)
  })

  await test('listSpaces:装不起来的插件(仅桌面 / apiVersion 不符 / 应用太旧)与坏 manifest 的目录不贡献 Space', async () => {
    const fs = memFs()
    const space = (dir) => put(fs, `plugins/${dir}/spaces/s/space.json`, `{"id":"${dir}-space"}`)
    put(fs, 'plugins/ok/manifest.json', manifest({ id: 'ok' })); space('ok')
    put(fs, 'plugins/desk/manifest.json', manifest({ id: 'desk', isDesktopOnly: true })); space('desk')
    put(fs, 'plugins/api2/manifest.json', manifest({ id: 'api2', apiVersion: 2 })); space('api2')
    put(fs, 'plugins/newer/manifest.json', manifest({ id: 'newer', minAppVersion: '99.0.0' })); space('newer')
    put(fs, 'plugins/broken/manifest.json', '{oops'); space('broken')
    put(fs, 'plugins/Bad_Dir/manifest.json', manifest({ id: 'NOPE' })); space('Bad_Dir')
    assert.deepEqual((await host(fs).listSpaces()).map((s) => s.plugin), ['ok'])
    // 宿主版本未知(Unreleased)时不按 0.0.0 误杀声明了 minAppVersion 的插件 —— 与 listPlugins 同口径
    assert.deepEqual((await host(fs, null).listSpaces()).map((s) => s.plugin), ['newer', 'ok'])
  })

  await test('listSpaces 坏包:超重的 space.json 不读、一个插件最多 16 个;同 id 两份只认前一份(它被拦下,后一份也不顶上来)', async () => {
    const fs = memFs()
    put(fs, 'plugins/big/manifest.json', manifest({ id: 'big' }))
    put(fs, 'plugins/big/spaces/fat/space.json', `{"id":"fat","pad":"${'x'.repeat(64 * 1024)}"}`) // > 64KB
    put(fs, 'plugins/big/spaces/slim/space.json', '{"id":"slim"}')
    put(fs, 'plugins/many/manifest.json', manifest({ id: 'many' }))
    for (let i = 0; i < 20; i++) put(fs, `plugins/many/spaces/s${String(i).padStart(2, '0')}/space.json`, `{"id":"s${i}"}`)
    // 目录按名排序:a-desk 在前。它声明仅桌面 → 整个 id 不贡献 Space,哪怕 b-phone 那份装得起来。
    put(fs, 'plugins/a-desk/manifest.json', manifest({ id: 'twin', isDesktopOnly: true })); put(fs, 'plugins/a-desk/spaces/s/space.json', '{"id":"from-a"}')
    put(fs, 'plugins/b-phone/manifest.json', manifest({ id: 'twin' })); put(fs, 'plugins/b-phone/spaces/s/space.json', '{"id":"from-b"}')
    // 两份都装得起来:只出前一份的
    put(fs, 'plugins/c-one/manifest.json', manifest({ id: 'pair' })); put(fs, 'plugins/c-one/spaces/s/space.json', '{"id":"from-c"}')
    put(fs, 'plugins/d-two/manifest.json', manifest({ id: 'pair' })); put(fs, 'plugins/d-two/spaces/s/space.json', '{"id":"from-d"}')
    const list = await host(fs).listSpaces()
    assert.deepEqual(list.filter((s) => s.plugin === 'big').map((s) => s.slug), ['slim'])
    assert.equal(list.filter((s) => s.plugin === 'many').length, 16)
    assert.deepEqual(list.filter((s) => s.plugin === 'twin'), [])
    assert.deepEqual(list.filter((s) => s.plugin === 'pair').map((s) => s.json), ['{"id":"from-c"}'])
  })

  // ── uninstallPlugin ───────────────────────────────────────────────────────
  await test('uninstallPlugin 按生效 id 定位目录(slug ≠ id)、整目录删;插件私有数据保留(同桌面)', async () => {
    const fs = memFs()
    put(fs, 'plugins/market-slug/manifest.json', manifest({ id: 'real-id' })); put(fs, 'plugins/market-slug/main.js', '')
    put(fs, 'plugins/other/manifest.json', manifest({ id: 'other' })); put(fs, 'plugins/other/main.js', '')
    const h = host(fs)
    await h.writePluginData('real-id', '{"k":1}')
    assert.deepEqual(await h.uninstallPlugin('real-id'), { dirName: 'market-slug' })
    assert.ok(![...fs.files.keys()].some((k) => k.startsWith('plugins/market-slug/')))
    assert.ok(fs.files.has('plugins/other/manifest.json'))
    assert.equal(await h.readPluginData('real-id'), '{"k":1}')
  })

  await test('uninstallPlugin:非法 id → invalid-plugin-id;没装 → plugin-not-found(原因码给 ipcErrorText 译)', async () => {
    const h = host(memFs())
    await assert.rejects(h.uninstallPlugin('../x'), /^Error: invalid-plugin-id$/)
    await assert.rejects(h.uninstallPlugin('ghost'), /^Error: plugin-not-found$/)
  })

  // ── fileExtensions(库这一层据此把插件文件排出笔记列表;真浏览器里的整条链在 scripts/plugin-filetypes.e2e.cjs) ──
  await test('fileExtensions:只读 manifest、不过任何闸 —— 被门禁拦下的 / 仅桌面的 / main.js 读不出来的插件照样算', async () => {
    const fs = memFs()
    put(fs, 'plugins/ok/manifest.json', manifest({ id: 'ok', fileExtensions: ['.Deck.MD'] })); put(fs, 'plugins/ok/main.js', '')
    put(fs, 'plugins/gated/manifest.json', manifest({ id: 'gated', apiVersion: 99, fileExtensions: ['.gated.md'] })); put(fs, 'plugins/gated/main.js', '')
    put(fs, 'plugins/old/manifest.json', manifest({ id: 'old', minAppVersion: '99.0.0', fileExtensions: ['.old.md'] })); put(fs, 'plugins/old/main.js', '')
    put(fs, 'plugins/desk/manifest.json', manifest({ id: 'desk', isDesktopOnly: true, fileExtensions: ['.desk.md'] }))
    put(fs, 'plugins/nomain/manifest.json', manifest({ id: 'nomain', fileExtensions: ['.nomain.md', '.bin'] }))
    const h = host(fs)
    assert.deepEqual(await h.fileExtensions(), ['.bin', '.deck.md', '.desk.md', '.gated.md', '.nomain.md', '.old.md'])
    // 防空过:这几个确实没在跑(listPlugins 把它们列成 blocked,或干脆不列)
    const listed = Object.fromEntries((await h.listPlugins()).map((p) => [p.id, p.blocked ?? 'ok']))
    assert.deepEqual(listed, { ok: 'ok', gated: 'api', old: 'minApp', desk: 'desktopOnly' })
  })

  await test('fileExtensions:只认专属后缀 —— 裸 .md / .txt、漏点的、非字符串一律不认(否则所有笔记都被排出列表)', async () => {
    const fs = memFs()
    put(fs, 'plugins/greedy/manifest.json', manifest({ id: 'greedy', fileExtensions: ['.md', '.markdown', '.txt', 'md', 'deck.md', '', 7, null, '.a b.md', '.fine.md'] }))
    put(fs, 'plugins/broken/manifest.json', '{not json')
    put(fs, 'plugins/none/manifest.json', manifest({ id: 'none', fileExtensions: 'x.md' }))
    assert.deepEqual(await host(fs).fileExtensions(), ['.fine.md'])
    assert.deepEqual(await host(memFs()).fileExtensions(), [])
  })

  await test('卸载之后后缀留下来(墓碑):两条卸载路径都记,重装再卸不丢别人的,墓碑不撞插件私有数据', async () => {
    const fs = memFs()
    const mk = createMobileMarket({ fs, cloudApiBase: () => 'https://c/api', fetch: async () => new Response('{}'), download: async () => enc(''), t: T })
    put(fs, 'plugins/a/manifest.json', manifest({ id: 'a', fileExtensions: ['.a.md'] })); put(fs, 'plugins/a/main.js', '')
    put(fs, 'plugins/b/manifest.json', manifest({ id: 'b', fileExtensions: ['.b.md'] })); put(fs, 'plugins/b/main.js', '')
    put(fs, 'plugins/c/manifest.json', manifest({ id: 'c' })); put(fs, 'plugins/c/main.js', '')
    const h = host(fs)
    await h.writePluginData('a', '{"keep":1}')
    await h.uninstallPlugin('a')                       // 设置页的卸载
    await mk.marketUninstall('amadeus-plugin', 'b')    // 商店的卸载
    await h.uninstallPlugin('c')                       // 没声明后缀的:不写墓碑
    assert.deepEqual(await h.listPlugins(), [])
    assert.deepEqual(await h.fileExtensions(), ['.a.md', '.b.md'])
    assert.equal(await h.readPluginData('a'), '{"keep":1}')
    // 进程重启(新建宿主)后还在;墓碑槽名不是合法插件 id,公开的读写接口够不着它
    assert.deepEqual(await host(fs).fileExtensions(), ['.a.md', '.b.md'])
    await assert.rejects(h.writePluginData('.ext-tombstones', '[]'), /invalid-plugin-id/)
  })

  await test('墓碑记不下来 → 不删插件(抛出去):宁可卸载失败,也不让它的文件掉回笔记列表', async () => {
    const fs = memFs()
    put(fs, 'plugins/a/manifest.json', manifest({ id: 'a', fileExtensions: ['.a.md'] })); put(fs, 'plugins/a/main.js', '')
    const h = host(fs)
    fs.failWriteAt = 1
    await assert.rejects(h.uninstallPlugin('a'), /killed/)
    assert.ok(fs.files.has('plugins/a/manifest.json'))
    assert.deepEqual(await h.fileExtensions(), ['.a.md'])
    // 写到一半的那一槽是坏的:下一次卸载照样记得下来(双槽,读取方跳过坏槽)
    await h.uninstallPlugin('a')
    assert.deepEqual(await h.fileExtensions(), ['.a.md'])
  })

  await test('墓碑文件在却读不出来 → 名单不缩水:卸载被拒、fileExtensions 抛(调用方留着手上的),读得出来以后旧后缀还在', async () => {
    const fs = memFs()
    put(fs, 'plugins/a/manifest.json', manifest({ id: 'a', fileExtensions: ['.a.md'] })); put(fs, 'plugins/a/main.js', '')
    put(fs, 'plugins/b/manifest.json', manifest({ id: 'b', fileExtensions: ['.b.md'] })); put(fs, 'plugins/b/main.js', '')
    const h = host(fs)
    await h.uninstallPlugin('a')
    fs.failReadOf = 'plugins-data/.ext-tombstones.json'
    await assert.rejects(h.uninstallPlugin('b'), /EIO/)
    assert.ok(fs.files.has('plugins/b/manifest.json'))
    await assert.rejects(h.fileExtensions(), /EIO/)
    fs.failReadOf = null
    assert.deepEqual(await h.fileExtensions(), ['.a.md', '.b.md'])
    await h.uninstallPlugin('b')
    assert.deepEqual(await host(fs).fileExtensions(), ['.a.md', '.b.md'])
  })

  // ── 插件私有数据 ─────────────────────────────────────────────────────────
  await test('readPluginData / writePluginData 往返;没写过 = null;非法 id 读 null、写拒', async () => {
    const h = host(memFs())
    assert.equal(await h.readPluginData('p'), null)
    await h.writePluginData('p', '{"a":1}')
    assert.equal(await h.readPluginData('p'), '{"a":1}')
    await h.writePluginData('p', '"second"')
    assert.equal(await h.readPluginData('p'), '"second"')
    assert.equal(await h.readPluginData('../etc'), null)
    await assert.rejects(h.writePluginData('../etc', 'x'), /invalid-plugin-id/)
  })

  await test('双槽交替写:每次写较旧的那一槽,最新有效槽永远不碰', async () => {
    const fs = memFs()
    const h = host(fs)
    await h.writePluginData('p', 'v1')
    await h.writePluginData('p', 'v2')
    await h.writePluginData('p', 'v3')
    const a = JSON.parse(dec(fs.files.get('plugins-data/p.json')))
    const b = JSON.parse(dec(fs.files.get('plugins-data/p.json.alt')))
    assert.deepEqual([a.seq, a.text, b.seq, b.text], [3, 'v3', 2, 'v2'])
  })

  await test('写到一半被杀:半截槽不被当成数据,读回上一次成功写入的版本;之后的写照常落在坏槽上', async () => {
    const fs = memFs()
    const h = host(fs)
    await h.writePluginData('p', '{"n":1}') // 写 #1 → 槽 0
    await h.writePluginData('p', '{"n":2}') // 写 #2 → 槽 1
    fs.failWriteAt = 3 // 写 #3(→ 槽 0)只写进一半就「被杀」
    await assert.rejects(h.writePluginData('p', '{"n":3}'), /killed/)
    assert.equal(await h.readPluginData('p'), '{"n":2}')
    await h.writePluginData('p', '{"n":4}')
    assert.equal(await host(fs).readPluginData('p'), '{"n":4}') // 新宿主实例(= 重启)读盘
  })

  await test('信封的任何真前缀都不是合法数据(JSON 对象截断必不合法 —— 数字 / 字符串载荷也被信封兜住)', async () => {
    const fs = memFs()
    const h = host(fs)
    await h.writePluginData('p', '12345')
    const full = dec(fs.files.get('plugins-data/p.json'))
    for (let n = 0; n < full.length; n++) {
      fs.files.set('plugins-data/p.json', enc(full.slice(0, n)))
      assert.equal(await host(fs).readPluginData('p'), null, `prefix ${n}`)
    }
  })

  await test('并发写串行化:十次并发写,最后一次胜出', async () => {
    const h = host(memFs())
    await Promise.all(Array.from({ length: 10 }, (_, i) => h.writePluginData('p', String(i))))
    assert.equal(await h.readPluginData('p'), '9')
  })

  // 读失败 ≠ 没写过(2026-11-17):以前两槽都坏也回 null,插件按默认值起来,下一次写把原件盖掉。
  await test('两槽都坏 = 读失败(reason invalid-json);写前两个坏槽都原样另存,下一次普通写盖坏槽时原件仍在;新写的序号盖得过残留槽', async () => {
    const fs = memFs()
    const h = host(fs)
    await h.writePluginData('p', '{"n":1}') // 槽 0,seq 1
    await h.writePluginData('p', '{"n":2}') // 槽 1,seq 2
    const keepAlt = fs.files.get('plugins-data/p.json.alt')
    const bad0 = enc('{"forsionPluginData":1,"se')
    const bad1 = enc('not json')
    fs.files.set('plugins-data/p.json', bad0)
    fs.files.set('plugins-data/p.json.alt', bad1)
    await assert.rejects(host(fs).readPluginData('p'), (e) => e.code === 'plugin-data-unreadable' && e.reason === 'invalid-json')
    await h.writePluginData('p', '{"n":9}')
    const originals = () => [...fs.files.entries()].filter(([k]) => k.includes('.unreadable-')).map(([k, v]) => [k.replace(/\.unreadable-.*/, ''), dec(v)]).sort()
    assert.deepEqual(originals(), [['plugins-data/p.json', dec(bad0)], ['plugins-data/p.json.alt', dec(bad1)]], '两个坏槽都原样另存')
    assert.equal(await host(fs).readPluginData('p'), '{"n":9}')
    await h.writePluginData('p', '{"n":10}') // 下一次普通写落到另一个坏槽:原件早已另存
    assert.deepEqual(originals(), [['plugins-data/p.json', dec(bad0)], ['plugins-data/p.json.alt', dec(bad1)]])
    assert.equal(await host(fs).readPluginData('p'), '{"n":10}')
    fs.files.set('plugins-data/p.json.alt', keepAlt) // 旧的 seq 2 信封又出现在槽 1:盖不住槽 0 的恢复写(seq = 毫秒数)
    assert.equal(await host(fs).readPluginData('p'), '{"n":9}')
  })

  await test('只有槽 0、读不出字节(暂时的 I/O 错误)→ reason read-failed;插件硬要写 → 拒写,好了以后原件还在', async () => {
    const fs = memFs()
    await host(fs).writePluginData('p', '{"user":"data"}') // 只写过一次:只有槽 0
    fs.failReadOf = 'plugins-data/p.json'
    await assert.rejects(host(fs).readPluginData('p'), (e) => e.code === 'plugin-data-unreadable' && e.reason === 'read-failed')
    await assert.rejects(host(fs).writePluginData('p', '{"defaults":true}'), /EIO/)
    assert.equal(fs.files.has('plugins-data/p.json.alt'), false, '没有绕开原件写进另一槽')
    fs.failReadOf = null
    assert.equal(await host(fs).readPluginData('p'), '{"user":"data"}')
  })

  await test('槽 0 不在、槽 1 是半截 → 读失败;写先另存槽 1,之后的普通写盖它时原件已在', async () => {
    const fs = memFs()
    const h = host(fs)
    await h.writePluginData('p', '{"n":1}')
    await h.writePluginData('p', '{"n":2}')
    fs.files.delete('plugins-data/p.json')
    const bad1 = enc('{"forsionPluginData":1,"seq":2,"te')
    fs.files.set('plugins-data/p.json.alt', bad1)
    await assert.rejects(host(fs).readPluginData('p'), (e) => e.reason === 'invalid-json')
    await h.writePluginData('p', '{"n":3}') // → 槽 0(不存在的那槽)
    await h.writePluginData('p', '{"n":4}') // → 槽 1(坏槽)
    const kept = [...fs.files.entries()].filter(([k]) => k.startsWith('plugins-data/p.json.alt.unreadable-')).map(([, v]) => dec(v))
    assert.deepEqual(kept, [dec(bad1)])
    assert.equal(await h.readPluginData('p'), '{"n":4}')
  })

  await test('一槽在却读不出字节 = 读失败(哪怕另一槽有效);写时拷不出原件就不写,原件不动', async () => {
    const fs = memFs()
    const h = host(fs)
    await h.writePluginData('p', '{"n":1}') // 槽 0
    await h.writePluginData('p', '{"n":2}') // 槽 1(最新)
    const before = fs.files.get('plugins-data/p.json.alt')
    fs.failReadOf = 'plugins-data/p.json.alt'
    await assert.rejects(h.readPluginData('p'), /plugin-data-unreadable/)
    await assert.rejects(h.writePluginData('p', '{"n":3}'), /EIO/)
    assert.equal(fs.files.get('plugins-data/p.json.alt'), before)
    fs.failReadOf = null
    assert.equal(await h.readPluginData('p'), '{"n":2}')
  })

  await test('只有槽 0、读不出字节 = 读失败;只有槽 0、是半截 = 第一次写被杀,仍当没写过', async () => {
    const fs = memFs()
    await host(fs).writePluginData('p', '{"n":1}')
    fs.failReadOf = 'plugins-data/p.json'
    await assert.rejects(host(fs).readPluginData('p'), /plugin-data-unreadable/)
    fs.failReadOf = null
    fs.files.set('plugins-data/p.json', enc(''))
    assert.equal(await host(fs).readPluginData('p'), null)
  })

  await test('要求先另存(同步拉云端盖读失败后按默认值存下的那份):当前那槽另存成 .replaced-<时间> 再写;没写过直接写;另存失败不写', async () => {
    const fs = memFs()
    const h = host(fs)
    await h.writePluginData('p', '{"n":1}') // 槽 0
    await h.writePluginData('p', '{"defaults":1}') // 槽 1(最新)
    await h.writePluginData('p', '{"from":"cloud"}', { backup: true })
    const kept = [...fs.files.entries()].filter(([k]) => k.includes('.replaced-')).map(([k, v]) => [k.replace(/\.replaced-.*/, ''), JSON.parse(dec(v)).text])
    assert.deepEqual(kept, [['plugins-data/p.json.alt', '{"defaults":1}']])
    assert.equal(await h.readPluginData('p'), '{"from":"cloud"}')
    await h.writePluginData('q', '{"a":1}', { backup: true })
    assert.equal([...fs.files.keys()].some((k) => k.startsWith('plugins-data/q.json') && k.includes('.replaced-')), false)
    const orig = fs.writeBytes
    fs.writeBytes = async (p, b) => { if (p.includes('.replaced-')) throw new Error('ENOSPC'); return orig(p, b) }
    try {
      await assert.rejects(h.writePluginData('p', '{"from":"cloud2"}', { backup: true }), /ENOSPC/)
    } finally { fs.writeBytes = orig }
    assert.equal(await h.readPluginData('p'), '{"from":"cloud"}')
  })

  // 11-18 Codex 评审补的四条(每条对合并时的 main 都红过)
  await test('只有槽 0、是半截(当没写过)→ 第一次写盖它之前先原样另存', async () => {
    const fs = memFs()
    const bad0 = enc('{"forsionPluginData":1,"seq":1,"text":"{\\"user\\":')
    fs.files.set('plugins-data/p.json', bad0)
    assert.equal(await host(fs).readPluginData('p'), null)
    await host(fs).writePluginData('p', '{"defaults":1}')
    const kept = [...fs.files.entries()].filter(([k]) => k.startsWith('plugins-data/p.json.unreadable-')).map(([, v]) => dec(v))
    assert.deepEqual(kept, [dec(bad0)])
    assert.equal(await host(fs).readPluginData('p'), '{"defaults":1}')
  })

  await test('信封完好、里面不是合法 JSON 的那槽:轮到它被盖之前先另存', async () => {
    const fs = memFs()
    const h = host(fs)
    await h.writePluginData('p', '{"n":1}') // 槽 0
    const badEnv = JSON.stringify({ forsionPluginData: 1, seq: 2, text: '{"user":"data", broken' })
    fs.files.set('plugins-data/p.json.alt', enc(badEnv)) // 槽 1 最新,但内容坏了(手改 / 旧版写进空内容)
    assert.equal(await h.readPluginData('p'), '{"user":"data", broken') // 原样交给渲染层,由它判读失败
    await h.writePluginData('p', '{"defaults":1}') // → 槽 0
    await h.writePluginData('p', '{"defaults":2}') // → 槽 1:盖之前另存
    const kept = [...fs.files.entries()].filter(([k]) => k.startsWith('plugins-data/p.json.alt.unreadable-')).map(([, v]) => dec(v))
    assert.deepEqual(kept, [badEnv])
    assert.equal(await h.readPluginData('p'), '{"defaults":2}')
  })

  await test('要求先另存时,另一槽恰好读出错:照样另存当前那槽(不因为走了坏槽那条路就跳过)', async () => {
    const fs = memFs()
    const h = host(fs)
    await h.writePluginData('p', '{"n":1}') // 槽 0(旧)
    await h.writePluginData('p', '{"defaults":1}') // 槽 1(最新,要被云端那份换掉的本机数据)
    const orig = fs.readBytes
    let failOnce = true
    fs.readBytes = async (p) => { if (failOnce && p === 'plugins-data/p.json') { failOnce = false; throw new Error('EIO') } return orig(p) }
    try {
      await h.writePluginData('p', '{"from":"cloud"}', { backup: true })
    } finally { fs.readBytes = orig }
    const kept = [...fs.files.entries()].filter(([k]) => k.includes('.replaced-')).map(([k, v]) => [k.replace(/\.replaced-.*/, ''), JSON.parse(dec(v)).text])
    assert.deepEqual(kept, [['plugins-data/p.json.alt', '{"defaults":1}']])
    assert.equal(await h.readPluginData('p'), '{"from":"cloud"}')
  })

  await test('同一毫秒里同一槽另存两次(连着三次要求另存,槽轮回来):备份名不撞,三份都在', async () => {
    const fs = memFs()
    const h = host(fs)
    await h.writePluginData('p', '{"a":1}')
    const iso = Date.prototype.toISOString
    Date.prototype.toISOString = function () { return '2026-11-18T00:00:00.000Z' }
    try {
      await h.writePluginData('p', '{"b":1}', { backup: true }) // 另存槽 0
      await h.writePluginData('p', '{"c":1}', { backup: true }) // 另存槽 1
      await h.writePluginData('p', '{"d":1}', { backup: true }) // 又另存槽 0
    } finally { Date.prototype.toISOString = iso }
    const kept = [...fs.files.entries()].filter(([k]) => k.includes('.replaced-')).map(([, v]) => JSON.parse(dec(v)).text).sort()
    assert.deepEqual(kept, ['{"a":1}', '{"b":1}', '{"c":1}'])
  })

  await test('要另存的原件有一份读不出字节:一份备份都不先写,整次不写(重试不攒一堆一样的备份)', async () => {
    const fs = memFs()
    const h = host(fs)
    await h.writePluginData('p', '{"n":1}') // 槽 0
    await h.writePluginData('p', '{"defaults":1}') // 槽 1(最新)
    fs.failReadOf = 'plugins-data/p.json'
    for (let i = 0; i < 3; i++) await assert.rejects(h.writePluginData('p', '{"from":"cloud"}', { backup: true }), /EIO/)
    fs.failReadOf = null
    assert.deepEqual([...fs.files.keys()].filter((k) => k.includes('.replaced-') || k.includes('.unreadable-')), [])
  })

  // ── 市场 ────────────────────────────────────────────────────────────────
  const API = 'https://cloud.test/api'
  /** 假云端 + 假下载。install = 每个市场 id 的解析结果;blobs = 下载地址 → 字节 / Error。 */
  function market({ install = {}, blobs = {}, items = [], reserved = [], fs = memFs(), mirror = 'default', ...limits } = {}) {
    const fetched = []
    const downloaded = []
    const progress = []
    const fetch = async (url) => {
      fetched.push(url)
      const u = new URL(url)
      const json = (status, body) => ({ ok: status < 300, status, json: async () => body })
      let m
      if (u.pathname === '/api/market/items') return json(200, { items: items.filter((it) => !u.searchParams.get('type') || it.type === u.searchParams.get('type')).map((x) => ({ ...x })) })
      if ((m = /^\/api\/market\/items\/([^/]+)\/install$/.exec(u.pathname))) return install[m[1]] ? json(200, typeof install[m[1]] === 'function' ? install[m[1]](u.searchParams) : install[m[1]]) : json(404, {})
      if (/^\/api\/market\/items\/[^/]+\/(comments|versions)$/.test(u.pathname)) return json(200, { comments: [], versions: [] })
      if ((m = /^\/api\/market\/items\/([^/]+)$/.exec(u.pathname))) return json(200, { ...items.find((x) => x.id === m[1]) })
      return json(404, {})
    }
    const download = async (url, { maxBytes, onProgress }) => {
      downloaded.push(url)
      const v = blobs[url]
      if (!v) throw new Error('HTTP 404')
      if (v instanceof Error) throw v
      if (v.length > maxBytes) throw new Error('too large')
      onProgress(v.length, v.length)
      return v
    }
    const mk = createMobileMarket({ fs, cloudApiBase: () => API, fetch, download, mirror: () => mirror, reservedIds: () => reserved, t: T, ...limits })
    mk.onMarketInstallProgress((p) => progress.push(p))
    return { mk, fs, fetched, downloaded, progress }
  }
  const PKG = { 'pkg-abc/manifest.json': manifest({ id: 'hello-mobile', version: '1.2.0' }), 'pkg-abc/main.js': 'ctx', 'pkg-abc/README.md': '# r', '__MACOSX/pkg-abc/._main.js': 'junk' }

  await test('历史版本与匿名资源读取:透传版本/宿主要求/身份协议,不误装当前不兼容的新版', async () => {
    const bytes = await zipOf({ 'manifest.json': manifest({ id: 'hello-mobile', version: '1.2.0', minAppVersion: '2.13.0' }), 'main.js': 'ctx' });
    const { mk, fetched, fs } = market({ appVersion: () => '2.13.4', install: { a: params => ({ type: 'amadeus-plugin', installSlug: 'hello-mobile', downloadUrl: params.get('version') === '1.2.0' ? 'https://old/pkg.zip' : 'https://new/pkg.zip', minAppVersion: params.get('version') === '1.2.0' ? '2.13.0' : '99.0.0' }) }, blobs: { 'https://old/pkg.zip': bytes } });
    await mk.marketRead('a', 'comments'); await mk.marketRead('a', 'versions');
    await mk.marketInstall('a', '1.2.0');
    const request = new URL(fetched.find(url => url.includes('/install?')));
    assert.equal(request.searchParams.get('version'), '1.2.0'); assert.equal(request.searchParams.get('appVersion'), '2.13.4'); assert.equal(request.searchParams.get('identity'), 'uuid-v1');
    await assert.rejects(() => mk.marketInstall('a'), /^Error: mobilemarket\.incompatibleVersion:\{"req":"≥ 99\.0\.0","current":"2\.13\.4"\}$/);
  });

  await test('marketTypes = 只有 Forsion 插件', async () => {
    assert.deepEqual([...MOBILE_MARKET_TYPES], ['amadeus-plugin'])
    assert.deepEqual([...market().mk.marketTypes], ['amadeus-plugin'])
  })

  await test('marketList / marketDetail:路径对齐桌面(含 /api 的基址 + /market/...),相对 iconUrl 拼成云端源的绝对地址', async () => {
    const { mk, fetched } = market({ items: [{ id: 'a', type: 'amadeus-plugin', iconUrl: '/api/market/items/a/icon?v=1' }, { id: 'b', type: 'skill', iconUrl: 'https://cdn/x.png' }] })
    const r = await mk.marketList('amadeus-plugin')
    assert.deepEqual(r.items.map((x) => x.iconUrl), ['https://cloud.test/api/market/items/a/icon?v=1'])
    // 带 kinds=automation:手机认识自动化条目(能看不能加),服务端才把它列出来、详情不标 unsupported
    assert.equal(fetched[0], 'https://cloud.test/api/market/items?type=amadeus-plugin&include=storefront&kinds=automation&review=v1')
    const d = await mk.marketDetail('b')
    assert.equal(d.iconUrl, 'https://cdn/x.png')
    assert.equal(fetched[1], 'https://cloud.test/api/market/items/b?kinds=automation&review=v1')
  })

  await test('安装正常包:重定根 + 丢垃圾 + manifest 最后落盘;返回形状同桌面(含插件 id);进度三阶段', async () => {
    const zip = await zipOf(PKG)
    const { mk, fs, progress } = market({ install: { m1: { type: 'amadeus-plugin', installSlug: 'hello-slug', downloadUrl: 'https://oss.test/p.zip', source: 'zip' } }, blobs: { 'https://oss.test/p.zip': zip } })
    const order = []
    const w = fs.writeBytes
    fs.writeBytes = async (p, b) => { order.push(p); return w(p, b) }
    const r = await mk.marketInstall('m1')
    assert.deepEqual(r, { ok: true, path: 'plugins/hello-slug', files: 3, type: 'amadeus-plugin', slug: 'hello-slug', id: 'hello-mobile' })
    assert.deepEqual([...fs.files.keys()].sort(), ['plugins/hello-slug/README.md', 'plugins/hello-slug/main.js', 'plugins/hello-slug/manifest.json'])
    // 新版先完整写进暂存目录(manifest 最后),再一次改名就位;正式目录里从不出现半截。
    assert.ok(order.every((p) => p.startsWith('plugins/.staging-hello-slug/')), `writes go to staging: ${order}`)
    assert.equal(order.at(-1), 'plugins/.staging-hello-slug/manifest.json')
    assert.deepEqual(fs.renamed, [['plugins/.staging-hello-slug', 'plugins/hello-slug']])
    assert.deepEqual([...new Set(progress.map((p) => p.phase))], ['resolve', 'download', 'install'])
    const [p] = await host(fs).listPlugins()
    assert.deepEqual([p.id, p.version, p.code], ['hello-mobile', '1.2.0', 'ctx'])
    assert.deepEqual((await mk.marketInstalled())['amadeus-plugin'], [{ slug: 'hello-slug', version: '1.2.0', id: 'hello-mobile' }]) // id = 装载 id(目录名可 ≠ id):商店「打开设置」按它直达
  })

  await test('覆盖安装 / 更新:旧 → 备份、暂存 → 正式、删备份;旧版多出来的文件不残留,暂存 / 备份目录不留', async () => {
    const { mk, fs } = market({ install: { m1: { type: 'amadeus-plugin', installSlug: 's', downloadUrl: 'https://oss.test/p.zip' } }, blobs: { 'https://oss.test/p.zip': await zipOf(PKG) } })
    put(fs, 'plugins/s/manifest.json', manifest({ id: 's', version: '0.9.0' })); put(fs, 'plugins/s/main.js', 'old'); put(fs, 'plugins/s/old-only.js', 'stale')
    await mk.marketInstall('m1')
    assert.deepEqual(fs.renamed, [['plugins/s', 'plugins/.backup-s'], ['plugins/.staging-s', 'plugins/s']])
    assert.deepEqual([...fs.files.keys()].sort(), ['plugins/s/README.md', 'plugins/s/main.js', 'plugins/s/manifest.json'])
    assert.equal(dec(fs.files.get('plugins/s/main.js')), 'ctx')
  })

  // ── 更新不毁旧版(评审 2026-10-02:此前是「先删旧目录再逐个写」,写到一半失败 = 能用的插件没了)────────────
  const V1 = { 'manifest.json': manifest({ id: 'keep', version: '1.0.0' }), 'main.js': 'v1', 'lib/a.js': 'a1' }
  const V2 = { 'manifest.json': manifest({ id: 'keep', version: '2.0.0' }), 'main.js': 'v2', 'lib/a.js': 'a2', 'lib/b.js': 'b2' }
  const keepMarket = async (extra = {}) => market({ install: {
    v1: { type: 'amadeus-plugin', installSlug: 'keep', downloadUrl: 'https://oss.test/v1' },
    v2: { type: 'amadeus-plugin', installSlug: 'keep', downloadUrl: 'https://oss.test/v2' },
  }, blobs: { 'https://oss.test/v1': await zipOf(V1), 'https://oss.test/v2': await zipOf(V2), ...extra } })
  const loaded = async (fs) => (await host(fs).listPlugins()).map((p) => [p.id, p.version, p.code])
  const strays = (fs) => [...fs.files.keys()].filter((k) => /^plugins\/\.(staging|backup)-/.test(k))

  await test('更新写到一半失败(磁盘满 / 被杀):旧版一个字节没动、照常加载;暂存目录被清掉;之后重装成功', async () => {
    const { mk, fs } = await keepMarket()
    await mk.marketInstall('v1')
    const before = new Map(fs.files)
    fs.failWriteAt = 3 + 2 // v1 写了 3 次;v2 的第 2 次写只写进一半就抛
    await assert.rejects(mk.marketInstall('v2'), /killed/)
    assert.deepEqual([...fs.files], [...before], 'old version untouched, nothing left behind')
    assert.deepEqual(await loaded(fs), [['keep', '1.0.0', 'v1']])
    await mk.marketInstall('v2')
    assert.deepEqual(await loaded(fs), [['keep', '2.0.0', 'v2']])
    assert.deepEqual(strays(fs), [])
  })

  await test('更新写到一半进程被杀(连清理都没跑):残留的暂存目录不被当成插件,下次清点时删掉,旧版照常加载', async () => {
    const { mk, fs } = await keepMarket()
    await mk.marketInstall('v1')
    put(fs, 'plugins/.staging-keep/main.js', 'v2-half') // 被杀时暂存目录里只有半截(manifest 还没写)
    put(fs, 'plugins/.staging-keep/lib/a.js', 'a2')
    assert.deepEqual((await mk.marketInstalled())['amadeus-plugin'], [{ slug: 'keep', version: '1.0.0', id: 'keep' }])
    assert.deepEqual(await loaded(fs), [['keep', '1.0.0', 'v1']])
    assert.deepEqual(strays(fs), [])
  })

  await test('切换时改名失败:当场把旧版挪回去,旧版照常加载(两处改名各试一次)', async () => {
    for (const failAt of [1, 2]) { // 1 = 旧 → 备份 失败;2 = 暂存 → 正式 失败(此刻旧版已在备份里)
      const { mk, fs } = await keepMarket()
      await mk.marketInstall('v1') // 全新安装只改名一次(暂存 → 正式)
      fs.failRenameAt = 1 + failAt
      await assert.rejects(mk.marketInstall('v2'), /rename killed/)
      assert.deepEqual(await loaded(fs), [['keep', '1.0.0', 'v1']], `failAt=${failAt}`)
      assert.equal(dec(fs.files.get('plugins/keep/lib/a.js')), 'a1')
      assert.deepEqual(strays(fs), [], `failAt=${failAt}`)
    }
  })

  await test('切换中途进程被杀 → 下次清点 / 安装时恢复:备份在而正式目录不在 = 旧版挪回;暂存 / 备份目录从不被列成插件', async () => {
    // 现场 A:旧版刚挪进备份就被杀(新版还在暂存里,正式目录不存在)。
    const a = memFs()
    for (const [rel, text] of Object.entries(V1)) put(a, `plugins/.backup-keep/${rel}`, text)
    for (const [rel, text] of Object.entries(V2)) put(a, `plugins/.staging-keep/${rel}`, text)
    const beforeInspection = [...a.files.keys()]
    assert.deepEqual(await host(a).inspectLocalPlugins(), [])
    assert.deepEqual([...a.files.keys()], beforeInspection)
    assert.deepEqual(a.renamed, [])
    assert.deepEqual(await loaded(a), [['keep', '1.0.0', 'v1']])
    assert.deepEqual([...a.files.keys()].sort(), ['plugins/keep/lib/a.js', 'plugins/keep/main.js', 'plugins/keep/manifest.json'])
    // 现场 B:「暂存 → 正式」走的是复制 + 删源的非原子分支且没走完(正式目录半截、暂存还在)→ 丢掉半截,旧版挪回。
    const b = memFs()
    for (const [rel, text] of Object.entries(V1)) put(b, `plugins/.backup-keep/${rel}`, text)
    put(b, 'plugins/keep/manifest.json', V2['manifest.json']) // 半截新版:有 manifest、没有 main
    put(b, 'plugins/.staging-keep/main.js', 'v2'); put(b, 'plugins/.staging-keep/lib/a.js', 'a2')
    assert.deepEqual(await loaded(b), [['keep', '1.0.0', 'v1']])
    assert.deepEqual(strays(b), [])
    // 现场 C:切换已完成,只差删备份(暂存已不在)→ 保留新版,删掉备份。
    const c = memFs()
    for (const [rel, text] of Object.entries(V1)) put(c, `plugins/.backup-keep/${rel}`, text)
    for (const [rel, text] of Object.entries(V2)) put(c, `plugins/keep/${rel}`, text)
    assert.deepEqual(await loaded(c), [['keep', '2.0.0', 'v2']])
    assert.deepEqual(strays(c), [])
    // 恢复也发生在「安装」入口(不只清点):现场 A 上直接装别的插件,旧版同样被挪回。
    const d = memFs()
    for (const [rel, text] of Object.entries(V1)) put(d, `plugins/.backup-keep/${rel}`, text)
    const other = market({ fs: d, install: { o: { type: 'amadeus-plugin', installSlug: 'other', downloadUrl: 'https://oss.test/o' } }, blobs: { 'https://oss.test/o': await zipOf({ 'manifest.json': manifest({ id: 'other' }), 'main.js': 'o' }) } })
    await other.mk.marketInstall('o')
    assert.deepEqual((await loaded(d)).map((p) => p[0]), ['keep', 'other'])
    // 名字不是「前缀 + 合法 slug」的点目录不是我们的,不动。
    const e = memFs()
    put(e, 'plugins/.backup-Not A Slug/x', '1'); put(e, 'plugins/.keepme/x', '1')
    assert.deepEqual(await loaded(e), [])
    assert.equal(e.files.size, 2)
  })

  await test('入口文件不在包里(缺 main.js / manifest.main 指向不存在的文件 / main 越界)→ 拒装,一个字节不写,旧版原样', async () => {
    const { mk, fs } = await keepMarket()
    const target = (name) => ({ type: 'amadeus-plugin', installSlug: 'keep', downloadUrl: `https://oss.test/${name}` })
    const bad = market({ fs, install: { nomain: target('nomain'), wrongmain: target('wrongmain'), escape: target('escape') }, blobs: {
      'https://oss.test/nomain': await zipOf({ 'manifest.json': manifest({ id: 'keep', version: '3.0.0' }), 'README.md': '# no code' }),
      'https://oss.test/wrongmain': await zipOf({ 'manifest.json': manifest({ id: 'keep', version: '3.0.0', main: 'dist/index.js' }), 'main.js': 'x' }),
      'https://oss.test/escape': await zipOf({ 'manifest.json': manifest({ id: 'keep', version: '3.0.0', main: '../keep/main.js' }), 'main.js': 'x' }),
    } })
    // 全新安装:什么都不写。
    await assert.rejects(bad.mk.marketInstall('nomain'), (e) => e.message === 'mobilemarket.noMain:{"path":"main.js"}')
    assert.equal(fs.files.size, 0)
    // 已装旧版:旧版原样。
    await mk.marketInstall('v1')
    const before = new Map(fs.files)
    await assert.rejects(bad.mk.marketInstall('nomain'), /mobilemarket\.noMain/)
    await assert.rejects(bad.mk.marketInstall('wrongmain'), (e) => e.message === 'mobilemarket.noMain:{"path":"dist/index.js"}')
    await assert.rejects(bad.mk.marketInstall('escape'), /mobilemarket\.noMain/)
    assert.deepEqual([...fs.files], [...before])
    assert.deepEqual(await loaded(fs), [['keep', '1.0.0', 'v1']])
  })

  await test('清点 / 卸载与进行中的安装不交错:安装落盘期间发起的 listPlugins 等它切换完,看到的是完整的新版', async () => {
    const { mk, fs } = await keepMarket()
    await mk.marketInstall('v1')
    const w = fs.writeBytes
    let listing
    fs.writeBytes = async (p, b) => {
      if (!listing && p.startsWith('plugins/.staging-keep/')) listing = host(fs).listPlugins() // 落盘刚开始就来清点
      await new Promise((r) => setTimeout(r, 1))
      return w(p, b)
    }
    await mk.marketInstall('v2')
    assert.deepEqual((await listing).map((p) => [p.id, p.version, p.code]), [['keep', '2.0.0', 'v2']])
    assert.deepEqual(strays(fs), [])
  })

  await test('穿越条目 → 整包拒、一个字节都不落盘', async () => {
    const zip = renameInZip(await zipOf({ 'manifest.json': manifest({ id: 'evil' }), 'zz/evil.js': 'x' }), 'zz/evil.js', '../evil.js')
    const { mk, fs } = market({ install: { m1: { type: 'amadeus-plugin', installSlug: 'evil', downloadUrl: 'https://oss.test/e.zip' } }, blobs: { 'https://oss.test/e.zip': zip } })
    await assert.rejects(mk.marketInstall('m1'), (e) => e.message.startsWith('mobilemarket.unsafePath') && e.message.includes('../evil.js'))
    assert.equal(fs.files.size, 0)
  })

  await test('绝对路径条目(/main.js、\\\\host\\share、盘符)→ 整包拒,不剥成相对路径照装(否则能顶替包里真正的入口文件)', async () => {
    const base = { 'manifest.json': manifest({ id: 'abs' }), 'main.js': 'real' }
    const cases = [
      ['qmain.js', '/main.js'],
      ['qq/zz/aa/main.js', '\\\\h\\s\\main.js'.padEnd(16, '!').slice(0, 16)],
      ['q/x/main.js', 'C:\\x\\main.j'],
    ]
    for (const [placeholder, evil] of cases) {
      const zip = renameInZip(await zipOf({ ...base, [placeholder]: 'evil' }), placeholder, evil)
      const { mk, fs } = market({ install: { m1: { type: 'amadeus-plugin', installSlug: 'abs', downloadUrl: 'https://oss.test/a.zip' } }, blobs: { 'https://oss.test/a.zip': zip } })
      await assert.rejects(mk.marketInstall('m1'), (e) => e.message.startsWith('mobilemarket.unsafePath') && e.message.includes(JSON.stringify(evil).slice(1, -1)), evil)
      assert.equal(fs.files.size, 0, evil)
    }
  })

  await test('不是 zip(代理站回的 HTML)/ 超过下载上限 → 拒,原因按「主机: 原因」列出', async () => {
    const { mk } = market({ install: { h: { type: 'amadeus-plugin', installSlug: 'h', downloadUrl: 'https://oss.test/h' }, big: { type: 'amadeus-plugin', installSlug: 'big', downloadUrl: 'https://oss.test/big' } }, blobs: { 'https://oss.test/h': enc('<html>rate limited</html>'), 'https://oss.test/big': new Uint8Array(2048) }, maxZipBytes: 1024 })
    await assert.rejects(mk.marketInstall('h'), /^Error: oss\.test: not a zip$/)
    await assert.rejects(mk.marketInstall('big'), /^Error: oss\.test: too large$/)
  })

  await test('解压总量 / 条目数超上限(zip 炸弹)→ 拒,不落盘', async () => {
    const zip = await zipOf({ 'manifest.json': manifest({ id: 'bomb' }), 'big.txt': 'a'.repeat(50_000) })
    const a = market({ install: { b: { type: 'amadeus-plugin', installSlug: 'bomb', downloadUrl: 'https://oss.test/b' } }, blobs: { 'https://oss.test/b': zip }, maxUnpackedBytes: 10_000 })
    await assert.rejects(a.mk.marketInstall('b'), /mobilemarket\.tooLarge/)
    assert.equal(a.fs.files.size, 0)
    const b = market({ install: { b: { type: 'amadeus-plugin', installSlug: 'bomb', downloadUrl: 'https://oss.test/b' } }, blobs: { 'https://oss.test/b': zip }, maxEntries: 1 })
    await assert.rejects(b.mk.marketInstall('b'), /mobilemarket\.tooManyFiles/)
  })

  // ── 解压容量闸(zipUnpack.ts;评审 2026-10-02:此前 async('uint8array') 把整条解进内存之后才量)──────────────
  const deflated = async (entries) => { const z = new JSZip(); for (const [n, c] of Object.entries(entries)) z.file(n, c); return new Uint8Array(await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 9 } })) }
  /** 流式解压实际吐了多少字节(包住条目的 internalStream 计数)。 */
  const meter = (file) => {
    const real = file.internalStream.bind(file)
    const m = { bytes: 0 }
    file.internalStream = (type) => { const st = real(type); const on = st.on.bind(st); st.on = (ev, cb) => on(ev, ev === 'data' ? (chunk, meta) => { m.bytes += chunk.length; cb(chunk, meta) } : cb); return st }
    return m
  }

  await test('声明大小闸:单条 / 累计超限在**解压之前**就拒(一个字节都没解)', async () => {
    const zip = await JSZip.loadAsync(await deflated({ 'a.bin': new Uint8Array(40_000), 'b.bin': new Uint8Array(40_000), 'c.txt': 'tiny' }))
    assert.equal(declaredUnpackedSize(zip.files['a.bin']), 40_000)
    const files = ['a.bin', 'b.bin', 'c.txt'].map((n) => zip.files[n])
    const meters = files.map(meter)
    assert.throws(() => checkDeclaredSizes([zip.files['a.bin']], 39_999), UnpackLimitError) // 单条
    assert.throws(() => checkDeclaredSizes(files, 79_999), UnpackLimitError) // 累计
    checkDeclaredSizes(files, 80_004) // 恰好够
    await assert.rejects(unpackCapped(zip, files.map((f) => ({ name: f.name })), 79_999), UnpackLimitError)
    assert.deepEqual(meters.map((m) => m.bytes), [0, 0, 0], 'rejected on declared sizes: nothing was inflated')
  })

  // 64 MB 的零压成 ~64 KB。jszip 每拍喂 16 KB 压缩数据(≈ 16 MB 解压量,分 16 KB 小块同步吐出):超限后那一拍剩下的
  // 小块被丢弃、下一拍不再排 —— 所以「停得早」= 实际流过的字节远小于整条,且任何时刻持有的都不超过上限。
  const BOMB = 64 * 1024 * 1024
  const bombZip = await deflated({ 'manifest.json': manifest({ id: 'liar' }), 'main.js': 'ctx', 'bomb.bin': new Uint8Array(BOMB) })

  await test('流式封顶:高压缩比的大条目读到上限就停(不是整条解完再量);上限内的照常解出完整字节', async () => {
    assert.ok(bombZip.length < 200_000, `64 MB of zeros compresses to ${bombZip.length} bytes`)
    const zip = await JSZip.loadAsync(bombZip)
    const m = meter(zip.files['bomb.bin'])
    await assert.rejects(inflateCapped(zip.files['bomb.bin'], 100_000), UnpackLimitError)
    await new Promise((r) => setTimeout(r, 50)) // 给「下一拍」留出时间:暂停后它不该再来
    assert.ok(m.bytes > 100_000 && m.bytes < BOMB / 2, `stopped early: ${m.bytes} of ${BOMB} bytes went through the inflater`)
    const small = await JSZip.loadAsync(await deflated({ 'ok.bin': new Uint8Array(300_000).fill(7) }))
    const whole = await inflateCapped(small.files['ok.bin'], 300_000) // 恰好等于上限 = 不超
    assert.equal(whole.length, 300_000)
    assert.ok(whole.every((x) => x === 7))
    await assert.rejects(inflateCapped(small.files['ok.bin'], 299_999), UnpackLimitError)
  })

  await test('声明大小撒谎(中央目录写 12 字节、实际解出 64 MB)→ 过得了声明闸,被流式封顶拦下;安装拒收、不落盘', async () => {
    const lying = lieAboutSize(bombZip, 'bomb.bin', 12)
    const zip = await JSZip.loadAsync(lying)
    assert.equal(declaredUnpackedSize(zip.files['bomb.bin']), 12)
    const plan = Object.keys(zip.files).map((name) => ({ name }))
    checkDeclaredSizes(plan.map((p) => zip.files[p.name]), 1_000_000) // 声明值骗过了前置闸
    const m = meter(zip.files['bomb.bin'])
    await assert.rejects(unpackCapped(zip, plan, 1_000_000), UnpackLimitError)
    await new Promise((r) => setTimeout(r, 50))
    assert.ok(m.bytes < BOMB / 2, `stopped early: ${m.bytes} of ${BOMB} bytes went through the inflater`)
    const install = { b: { type: 'amadeus-plugin', installSlug: 'liar', downloadUrl: 'https://oss.test/b' } }
    const a = market({ install, blobs: { 'https://oss.test/b': lying }, maxUnpackedBytes: 1_000_000 })
    await assert.rejects(a.mk.marketInstall('b'), /mobilemarket\.tooLarge/)
    assert.equal(a.fs.files.size, 0)
    // 没撒谎的同一个包:声明闸直接拒(缺省上限 64 MB,包里一共 64 MB + 两个小文件)。
    const honest = market({ install, blobs: { 'https://oss.test/b': bombZip } })
    await assert.rejects(honest.mk.marketInstall('b'), /mobilemarket\.tooLarge/)
    // 谎报但没超限(写 12、实际 5000):大小对不上 = 包坏了,同样不装。
    const small = lieAboutSize(await deflated({ 'manifest.json': manifest({ id: 'liar' }), 'main.js': 'ctx', 'x.bin': new Uint8Array(5000) }), 'x.bin', 12)
    const c = market({ install, blobs: { 'https://oss.test/b': small } })
    await assert.rejects(c.mk.marketInstall('b'), /mobilemarket\.badArchive/)
    assert.equal(c.fs.files.size, 0)
  })

  await test('条目数在解析之前就数(中央目录文件头签名):超限的包不交给 jszip 解析', async () => {
    const entries = { 'manifest.json': manifest({ id: 'many' }), 'main.js': '' }
    for (let i = 0; i < 40; i++) entries[`f/${i}.txt`] = String(i)
    const zip = await zipOf(entries)
    assert.equal(countCentralHeaders(zip, 1000), 43) // 42 个文件 + jszip 生成的目录条目 f/
    assert.equal(countCentralHeaders(zip, 10), 11, 'stops counting at limit + 1')
    assert.equal(countCentralHeaders(enc('not a zip'), 10), 0)
    const loads = []
    const realLoad = JSZip.loadAsync
    JSZip.loadAsync = function (...a) { loads.push(1); return realLoad.apply(this, a) }
    try {
      const { mk } = market({ install: { m: { type: 'amadeus-plugin', installSlug: 'many', downloadUrl: 'https://oss.test/m' } }, blobs: { 'https://oss.test/m': zip }, maxEntries: 20 })
      await assert.rejects(mk.marketInstall('m'), /mobilemarket\.tooManyFiles/)
    } finally { JSZip.loadAsync = realLoad }
  })

  await test('非法 slug / 未知 type / 非 https 下载地址(file: / http: / content: …)→ resolve: invalid target(不下载)', async () => {
    const urls = { u1: 'file:///etc/passwd', u2: 'http://oss.test/a.zip', u3: 'content://media/external/file/1', u4: 'http://localhost:5317/a.zip', u5: 'https://user:pw@oss.test/a.zip', u6: 'ftp://oss.test/a.zip', u7: '//oss.test/a.zip', u8: 'javascript:alert(1)' }
    const { mk, downloaded } = market({ install: {
      s: { type: 'amadeus-plugin', installSlug: '../x', downloadUrl: 'https://oss.test/a' },
      t: { type: 'webapp', installSlug: 'ok', downloadUrl: 'https://oss.test/a' },
      ...Object.fromEntries(Object.entries(urls).map(([id, downloadUrl]) => [id, { type: 'amadeus-plugin', installSlug: 'ok', downloadUrl }])),
    }, blobs: Object.fromEntries(Object.values(urls).map((u) => [u, new Uint8Array(8)])) })
    for (const id of ['s', 't', ...Object.keys(urls)]) await assert.rejects(mk.marketInstall(id), /^Error: resolve: invalid target$/, id)
    await assert.rejects(mk.marketInstall('missing'), /^Error: resolve: HTTP 404$/)
    assert.equal(downloaded.length, 0)
    for (const u of Object.values(urls)) assert.equal(isAllowedDownloadUrl(u), false, u)
    assert.equal(isAllowedDownloadUrl('https://oss.test/a.zip'), true)
    assert.equal(isAllowedDownloadUrl('HTTPS://OSS.test/a.zip'), true)
  })

  await test('debug 包的回环明文放行:只有 localhost / 127.0.0.1 / 10.0.2.2 的 http,其余照拒;缺省不放行', async () => {
    for (const ok of ['http://localhost:5317/p.zip', 'http://127.0.0.1:5317/p.zip', 'http://10.0.2.2/p.zip', 'https://oss.test/p.zip']) assert.equal(isAllowedDownloadUrl(ok, true), true, ok)
    for (const bad of ['http://oss.test/p.zip', 'http://192.168.1.2/p.zip', 'http://localhost.evil.test/p.zip', 'file:///x', 'content://x/y']) assert.equal(isAllowedDownloadUrl(bad, true), false, bad)
    const zip = await zipOf({ 'manifest.json': manifest({ id: 'dbg' }), 'main.js': '' })
    const install = { d: { type: 'amadeus-plugin', installSlug: 'dbg', downloadUrl: 'http://localhost:5317/p.zip' } }
    const blobs = { 'http://localhost:5317/p.zip': zip }
    await assert.rejects(market({ install, blobs }).mk.marketInstall('d'), /^Error: resolve: invalid target$/)
    assert.equal((await market({ install, blobs, allowLoopbackHttp: true }).mk.marketInstall('d')).ok, true)
  })

  await test('原生封顶下载的 JS 半身:进度只认自己的 id;成功 / 读失败都删临时文件;原生拒了就原样报原因码', async () => {
    const calls = []
    let listener
    const io = (over = {}) => ({
      download: async (o) => { calls.push(['download', o.url, o.maxBytes]); listener({ id: 'someone-else', received: 1, total: 9 }); listener({ id: o.id, received: 4, total: -1 }); listener({ id: o.id, received: 6, total: 6 }); return { name: 'forsion-market-x.zip', size: 6 } },
      onProgress: async (cb) => { listener = cb; return () => calls.push(['unsubscribe']) },
      read: async (name) => { calls.push(['read', name]); return enc('PK\x03\x04ab') },
      discard: async (name) => { calls.push(['discard', name]) },
      ...over,
    })
    const seen = []
    const opts = { maxBytes: 100, onProgress: (r, t) => seen.push([r, t]) }
    assert.equal(dec(await createNativeDownload(io())('https://h/p.zip', opts)), 'PK\x03\x04ab')
    assert.deepEqual(seen, [[4, null], [6, 6]])
    assert.deepEqual(calls, [['download', 'https://h/p.zip', 100], ['read', 'forsion-market-x.zip'], ['unsubscribe'], ['discard', 'forsion-market-x.zip']])
    calls.length = 0
    await assert.rejects(createNativeDownload(io({ read: async () => { throw new Error('read failed') } }))('https://h/p.zip', opts), /^Error: read failed$/)
    assert.deepEqual(calls, [['download', 'https://h/p.zip', 100], ['unsubscribe'], ['discard', 'forsion-market-x.zip']])
    calls.length = 0
    for (const [native, shown] of [['too large', 'too large'], ['HTTP 404', 'HTTP 404'], ['stalled', 'stalled'], ['insecure redirect', 'insecure redirect'], ['Read timed out', 'timeout']]) {
      await assert.rejects(createNativeDownload(io({ download: async () => { throw new Error(native) } }))('https://h/p.zip', opts), new RegExp(`^Error: ${shown}$`))
    }
    assert.ok(!calls.some((c) => c[0] === 'discard' || c[0] === 'read'), 'native side already deleted the partial file')
    // 原生层报的大小超限(不该发生)也不读进内存。
    calls.length = 0
    await assert.rejects(createNativeDownload(io({ download: async () => ({ name: 'forsion-market-y.zip', size: 101 }) }))('https://h/p.zip', opts), /^Error: too large$/)
    assert.deepEqual(calls, [['unsubscribe'], ['discard', 'forsion-market-y.zip']])
  })


  await test('技能 / Agent / 主题 / Space:不下载就拒(手机装不了);引擎插件包(tangu-plugin.json)下载后纠偏出来也拒', async () => {
    const eng = await zipOf({ 'tangu-plugin.json': '{"id":"eng"}', 'dist/index.js': '' })
    const { mk, downloaded, fs } = market({ install: {
      sk: { type: 'skill', installSlug: 'sk', downloadUrl: 'https://oss.test/sk' },
      en: { type: 'amadeus-plugin', installSlug: 'en', downloadUrl: 'https://oss.test/en' },
    }, blobs: { 'https://oss.test/en': eng } })
    await assert.rejects(mk.marketInstall('sk'), /^Error: mobilemarket\.desktopOnlyType$/)
    assert.equal(downloaded.length, 0)
    await assert.rejects(mk.marketInstall('en'), /^Error: mobilemarket\.desktopOnlyType$/)
    assert.equal(fs.files.size, 0)
  })

  await test('插件拓展(extends)→ 拒装,且在动磁盘之前:已装的旧版逐字保留', async () => {
    const { mk, fs } = market({ appVersion: () => '2.13.4', install: {
      v1: { type: 'amadeus-plugin', installSlug: 'same', downloadUrl: 'https://oss.test/v1' },
      v2: { type: 'amadeus-plugin', installSlug: 'same', downloadUrl: 'https://oss.test/v2' },
    }, blobs: {
      'https://oss.test/v1': await zipOf({ 'manifest.json': manifest({ id: 'same', version: '1.0.0' }), 'main.js': 'v1', 'data.txt': 'keep' }),
      'https://oss.test/v2': await zipOf({ 'manifest.json': manifest({ id: 'same', version: '2.0.0', apiVersion: 2, extends: { id: 'flashcards' } }), 'main.js': 'v2' }),
    } })
    await mk.marketInstall('v1')
    const before = new Map([...fs.files].map(([k, v]) => [k, dec(v)]))
    await assert.rejects(mk.marketInstall('v2'), /^Error: mobilemarket\.addonUnsupported$/)
    assert.deepEqual(new Map([...fs.files].map(([k, v]) => [k, dec(v)])), before)
  })

  await test('isDesktopOnly:true → 拒装,且在动磁盘之前:已装的旧版原样保留', async () => {
    // 带 appVersion:平台检查也会把它算作不符,这里钉住 isDesktopOnly 先判、报更具体的那句
    const { mk, fs } = market({ appVersion: () => '2.13.4', install: {
      v1: { type: 'amadeus-plugin', installSlug: 'same', downloadUrl: 'https://oss.test/v1' },
      v2: { type: 'amadeus-plugin', installSlug: 'same', downloadUrl: 'https://oss.test/v2' },
    }, blobs: {
      'https://oss.test/v1': await zipOf({ 'manifest.json': manifest({ id: 'same', version: '1.0.0' }), 'main.js': 'v1' }),
      'https://oss.test/v2': await zipOf({ 'manifest.json': manifest({ id: 'same', version: '2.0.0', isDesktopOnly: true }), 'main.js': 'v2' }),
    } })
    await mk.marketInstall('v1')
    await assert.rejects(mk.marketInstall('v2'), /^Error: mobilemarket\.desktopOnlyPlugin$/)
    assert.equal(dec(fs.files.get('plugins/same/main.js')), 'v1')
    assert.match(dec(fs.files.get('plugins/same/manifest.json')), /"1\.0\.0"/)
  })

  await test('平台 / 版本不符(只写 platforms、没写 isDesktopOnly;或 minAppVersion 太高)→ 拒装报本地化原因,不报英文机器码,什么都不落盘', async () => {
    const { mk, fs, downloaded } = market({ appVersion: () => '2.13.4', install: {
      pkg: { type: 'amadeus-plugin', installSlug: 'pkg', downloadUrl: 'https://oss.test/pkg' },
      ios: { type: 'amadeus-plugin', installSlug: 'ios', downloadUrl: 'https://oss.test/ios' },
      old: { type: 'amadeus-plugin', installSlug: 'old', downloadUrl: 'https://oss.test/old' },
      srv: { type: 'amadeus-plugin', installSlug: 'srv', downloadUrl: 'https://oss.test/ok', platforms: ['desktop'] },
    }, blobs: {
      'https://oss.test/pkg': await zipOf({ 'manifest.json': manifest({ id: 'pkg', platforms: ['desktop'] }), 'main.js': 'x' }),
      'https://oss.test/ios': await zipOf({ 'manifest.json': manifest({ id: 'ios', platforms: ['ios', 'web'] }), 'main.js': 'x' }),
      'https://oss.test/old': await zipOf({ 'manifest.json': manifest({ id: 'old', minAppVersion: '2.14.0', maxAppVersion: '3.0.0' }), 'main.js': 'x' }),
      'https://oss.test/ok': await zipOf({ 'manifest.json': manifest({ id: 'srv' }), 'main.js': 'x' }),
    } })
    await assert.rejects(mk.marketInstall('pkg'), /^Error: mobilemarket\.unsupportedPlatform$/)
    await assert.rejects(mk.marketInstall('ios'), /^Error: mobilemarket\.unsupportedPlatform$/)
    await assert.rejects(mk.marketInstall('old'), /^Error: mobilemarket\.incompatibleVersion:\{"req":"≥ 2\.14\.0, < 3\.0\.0","current":"2\.13\.4"\}$/)
    await assert.rejects(mk.marketInstall('srv'), /^Error: mobilemarket\.unsupportedPlatform$/) // 服务器返回的条目信息就写了平台:下载前就拒(包本身是兼容的)
    assert.ok(!downloaded.includes('https://oss.test/ok'))
    assert.equal(fs.files.size, 0)
  })

  await test('iOS:只写 android 的装得上,只写 desktop 的拒装;请求不带 platform(服务端按字面比,会拒掉前者);安卓照旧带', async () => {
    const setup = { appVersion: () => '2.13.4', install: {
      droid: { type: 'amadeus-plugin', installSlug: 'droid', downloadUrl: 'https://oss.test/droid', platforms: ['android'] },
      pc: { type: 'amadeus-plugin', installSlug: 'pc', downloadUrl: 'https://oss.test/pc' },
    }, blobs: {
      'https://oss.test/droid': await zipOf({ 'manifest.json': manifest({ id: 'droid', platforms: ['android'] }), 'main.js': 'x' }),
      'https://oss.test/pc': await zipOf({ 'manifest.json': manifest({ id: 'pc', platforms: ['desktop'] }), 'main.js': 'x' }),
    } }
    for (const [platform, asked, refusal] of [['ios', null, 'unsupportedIos'], ['android', 'android', 'unsupportedPlatform'], [undefined, 'android', 'unsupportedPlatform']]) {
      const { mk, fs, fetched } = market({ ...setup, platform })
      await mk.marketInstall('droid')
      assert.ok(fs.files.has('plugins/droid/manifest.json'))
      assert.equal(new URL(fetched.find((url) => url.includes('/install?'))).searchParams.get('platform'), asked)
      await assert.rejects(mk.marketInstall('pc'), new RegExp(`^Error: mobilemarket\\.${refusal}$`))
    }
  })

  await test('requiresApp(依赖装在电脑上的应用)→ 拒装并点出是哪个应用,什么都不落盘;已在盘上的列成 blocked、代码不读;空串 / 非字符串不算声明', async () => {
    const { mk, fs } = market({ install: {
      aw: { type: 'amadeus-plugin', installSlug: 'aw', downloadUrl: 'https://oss.test/aw' },
      other: { type: 'amadeus-plugin', installSlug: 'other', downloadUrl: 'https://oss.test/other' },
      loose: { type: 'amadeus-plugin', installSlug: 'loose', downloadUrl: 'https://oss.test/loose' },
    }, blobs: {
      'https://oss.test/aw': await zipOf({ 'manifest.json': manifest({ id: 'aw', requiresApp: 'activitywatch' }), 'main.js': 'x' }),
      'https://oss.test/other': await zipOf({ 'manifest.json': manifest({ id: 'other', requiresApp: 'some-app' }), 'main.js': 'x' }),
      'https://oss.test/loose': await zipOf({ 'manifest.json': manifest({ id: 'loose', requiresApp: '  ' }), 'main.js': 'x' }),
    } })
    await assert.rejects(mk.marketInstall('aw'), /^Error: mobilemarket\.requiresDesktopApp:\{"app":"ActivityWatch"\}$/) // 认识的应用报它的名字
    await assert.rejects(mk.marketInstall('other'), /^Error: mobilemarket\.requiresDesktopApp:\{"app":"some-app"\}$/)   // 不认识的原样报 id
    assert.equal(fs.files.size, 0)
    await mk.marketInstall('loose')
    put(fs, 'plugins/aw/manifest.json', manifest({ id: 'aw', requiresApp: 'activitywatch' })); put(fs, 'plugins/aw/main.js', 'x')
    put(fs, 'plugins/aw/spaces/s/space.json', '{"id":"s"}')
    const h = host(fs)
    assert.deepEqual((await h.listPlugins()).map((p) => [p.id, p.blocked ?? null, p.code]), [['aw', 'desktopOnly', ''], ['loose', null, 'x']])
    assert.deepEqual(await h.listSpaces(), [])
  })

  await test('manifest 缺 / 坏 / id 与 slug 皆非法 → badManifest;与内置插件同 id → builtin', async () => {
    const { mk } = market({ reserved: ['word-count'], install: {
      none: { type: 'amadeus-plugin', installSlug: 'none', downloadUrl: 'https://oss.test/none' },
      bad: { type: 'amadeus-plugin', installSlug: 'bad', downloadUrl: 'https://oss.test/bad' },
      wc: { type: 'amadeus-plugin', installSlug: 'my-wc', downloadUrl: 'https://oss.test/wc' },
    }, blobs: {
      'https://oss.test/none': await zipOf({ 'main.js': '' }),
      'https://oss.test/bad': await zipOf({ 'manifest.json': '[]', 'main.js': '' }),
      'https://oss.test/wc': await zipOf({ 'manifest.json': manifest({ id: 'word-count' }), 'main.js': '' }),
    } })
    await assert.rejects(mk.marketInstall('none'), /mobilemarket\.badManifest/)
    await assert.rejects(mk.marketInstall('bad'), /mobilemarket\.badManifest/)
    await assert.rejects(mk.marketInstall('wc'), /mobilemarket\.builtin/)
  })

  await test('integrity(SRI):对上 → 装;对不上 → 换下一个候选,全不对 = 拒;不认识的算法不当作通过', async () => {
    const zip = await zipOf({ 'manifest.json': manifest({ id: 'npm-ok' }), 'main.js': '' })
    const good = `sha512-${require('node:crypto').createHash('sha512').update(zip).digest('base64')}`
    assert.equal(await matchesIntegrity(zip, good), true)
    assert.equal(await matchesIntegrity(zip, 'sha1-AAAA'), false)
    const { mk } = market({ install: {
      ok: { type: 'amadeus-plugin', installSlug: 'npm-ok', downloadUrl: 'https://oss.test/z', integrity: good },
      bad: { type: 'amadeus-plugin', installSlug: 'npm-bad', downloadUrl: 'https://oss.test/z', integrity: `sha512-${Buffer.alloc(64).toString('base64')}` },
    }, blobs: { 'https://oss.test/z': zip } })
    assert.equal((await mk.marketInstall('ok')).ok, true)
    await assert.rejects(mk.marketInstall('bad'), /^Error: oss\.test: integrity mismatch$/)
  })

  await test('github 源 + 中国大陆镜像:按候选序逐个试(代理站在前、直连兜底),进度报出第几个', async () => {
    const zip = await zipOf({ 'manifest.json': manifest({ id: 'gh' }), 'main.js': '' })
    const direct = 'https://github.com/o/r/archive/HEAD.zip'
    const { mk, downloaded, progress } = market({ mirror: 'china', install: { g: { type: 'amadeus-plugin', installSlug: 'gh', downloadUrl: 'https://api.github.com/repos/o/r/zipball', source: 'github' } }, blobs: { [`https://ghproxy.net/${direct}`]: zip } })
    await mk.marketInstall('g')
    assert.deepEqual(downloaded, [`https://ghfast.top/${direct}`, `https://ghproxy.net/${direct}`])
    assert.deepEqual(progress.filter((p) => p.phase === 'download' && p.received === 0).map((p) => [p.attempt, p.attempts, p.host]), [[1, 4, 'ghfast.top'], [2, 4, 'ghproxy.net']])
  })

  await test('marketInstalled 形状同桌面(六类都有键)、marketUninstall:非法 type/slug 拒、没装报错、装了整目录删', async () => {
    const { mk, fs } = market()
    put(fs, 'plugins/x/manifest.json', manifest({ id: 'x', version: 'v3.1.0' })); put(fs, 'plugins/x/main.js', '')
    const inst = await mk.marketInstalled()
    assert.deepEqual(Object.keys(inst).sort(), ['agent', 'amadeus-plugin', 'plugin', 'skill', 'space', 'theme'])
    assert.deepEqual(inst['amadeus-plugin'], [{ slug: 'x', version: '3.1.0', id: 'x' }])
    await assert.rejects(mk.marketUninstall('skill', 'x'), /mobilemarket\.invalidTarget/)
    await assert.rejects(mk.marketUninstall('amadeus-plugin', '../x'), /mobilemarket\.invalidTarget/)
    await assert.rejects(mk.marketUninstall('amadeus-plugin', 'y'), /mobilemarket\.notInstalled/)
    assert.deepEqual(await mk.marketUninstall('amadeus-plugin', 'x'), { ok: true, path: 'plugins/x', type: 'amadeus-plugin' })
    assert.equal(fs.files.size, 0)
  })

  await test('浏览器 fetch 下载:HTTP 错误 / content-length 超限 / 流式超限 → 原因码;正常 → 完整字节', async () => {
    const body = (chunks) => new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(x); c.close() } })
    const dl = createFetchDownload(async (u) => {
      if (u.endsWith('/404')) return new Response('no', { status: 404 })
      if (u.endsWith('/cl')) return new Response(body([new Uint8Array(10)]), { headers: { 'content-length': '5000' } })
      if (u.endsWith('/stream')) return new Response(body([new Uint8Array(600), new Uint8Array(600)]))
      return new Response(body([enc('PK'), enc('\x03\x04rest')]))
    }, { connectMs: 200, stallMs: 200 })
    const opts = { maxBytes: 1000, onProgress: () => {} }
    await assert.rejects(dl('https://h/404', opts), /^Error: HTTP 404$/)
    await assert.rejects(dl('https://h/cl', opts), /^Error: too large$/)
    await assert.rejects(dl('https://h/stream', opts), /^Error: too large$/)
    assert.equal(dec(await dl('https://h/ok', opts)), 'PK\x03\x04rest')
  })

  // ── 核心插件 npm 更新(coreUpdates.ts)──────────────────────────────────────────
  const core = await loadAll(['../src/plugins/coreUpdates.ts'])
  const zlib = require('node:zlib')
  const { createHash } = require('node:crypto')
  /** npm pack 形状的 tgz:条目都在 package/ 下。files: 相对路径 → 文本。 */
  const tgzOf = (files) => {
    const blocks = []
    for (const [name, text] of Object.entries(files)) {
      const data = Buffer.from(text)
      const h = Buffer.alloc(512)
      h.write(`package/${name}`, 0, 100, 'utf8')
      h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116)
      h.write(data.length.toString(8).padStart(11, '0') + '\0', 124); h.write('00000000000\0', 136)
      h.write('        ', 148); h.write('0', 156); h.write('ustar\0', 257); h.write('00', 263)
      let sum = 0; for (const b of h) sum += b
      h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
      blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512))
    }
    blocks.push(Buffer.alloc(1024))
    return new Uint8Array(zlib.gzipSync(Buffer.concat(blocks)))
  }
  const sri = (b) => `sha512-${createHash('sha512').update(b).digest('base64')}`
  const calFiles = (version, extra = {}) => ({ 'manifest.json': JSON.stringify({ id: 'forsion-calendar', version, apiVersion: 1, main: 'main.js' }), 'main.js': `/* ${version} */`, 'spaces/todo/space.json': '{}', ...extra })
  const CAL = { pkg: '@forsion/calendar', manifest: { id: 'forsion-calendar', version: '0.1.3' } }
  const REG = 'https://registry.npmjs.org'
  /** 假 registry:latest = version,tarball = tgz;integrity 缺省就是 tgz 的真摘要。 */
  const npm = (version, tgz, integrity = sri(tgz)) => {
    const calls = { packument: 0, download: 0 }
    return {
      calls,
      fetch: async (url) => { calls.packument++; assert.equal(url, `${REG}/@forsion%2fcalendar`); return new Response(JSON.stringify({ 'dist-tags': { latest: version }, versions: { [version]: { dist: { integrity } } } })) },
      download: async (url) => { calls.download++; assert.equal(url, `${REG}/@forsion/calendar/-/calendar-${version}.tgz`); return tgz },
    }
  }
  const checkWith = (fs, reg, o = {}) => {
    const states = []
    return core.checkCoreUpdates({ fs, bundles: [o.bundle || CAL], appVersion: () => o.app || '2.13.9', registries: async () => [REG], fetch: reg.fetch, download: reg.download, log: () => {}, onStatus: (st) => states.push(st) })
      .then((staged) => ({ staged, last: states.at(-1), states }))
  }
  const names = (fs) => [...fs.files.keys()].sort()
  /** prepareCoreUpdates 的结果 → [[id, 版本]]。 */
  const ver = (m) => [...m].map(([id, c]) => [id, c.version])

  await test('adopting Xuan preserves a pre-existing unmanaged directory', async () => {
    const fs = memFs()
    const dir = 'plugins/forsion-xuan'
    await fs.writeBytes(dir + '/manifest.json', new TextEncoder().encode(JSON.stringify({ id: 'my-other-plugin', version: '3.0.0' })))
    await fs.writeBytes(dir + '/drawing.json', new TextEncoder().encode('original'))
    const before = names(fs)
    const bundle = { pkg: '@forsion/xuan', manifest: { id: 'forsion-xuan', version: '0.1.0' }, preserveUnmanaged: true }
    assert.equal((await core.prepareCoreUpdates(fs, [bundle], '2.14.4')).size, 0)
    assert.deepEqual(names(fs), before)
    assert.equal(new TextDecoder().decode(await fs.readBytes(dir + '/drawing.json')), 'original')
  })

  await test('核心插件更新:npm 有新版 → 核 integrity、解包、写进 .pending-<id>(最后写 .complete);正在用的那份不动', async () => {
    const fs = memFs()
    const r = await checkWith(fs, npm('0.1.5', tgzOf(calFiles('0.1.5'))))
    assert.deepEqual(r.staged, ['forsion-calendar@0.1.5'])
    assert.deepEqual(r.last, { id: 'forsion-calendar', packageName: '@forsion/calendar', phase: 'staged', installedVersion: '0.1.3', latestVersion: '0.1.5', pendingVersion: '0.1.5' })
    assert.ok(r.states.some((st) => st.phase === 'downloading'))
    assert.deepEqual(names(fs), ['plugins/.pending-forsion-calendar/.complete', 'plugins/.pending-forsion-calendar/main.js', 'plugins/.pending-forsion-calendar/manifest.json', 'plugins/.pending-forsion-calendar/spaces/todo/space.json'])
    assert.equal(dec(fs.files.get('plugins/.pending-forsion-calendar/.complete')), '0.1.5')
    // 再查一遍:已暂存 → 不重下
    const reg = npm('0.1.5', tgzOf(calFiles('0.1.5')))
    assert.equal((await checkWith(fs, reg)).last.phase, 'staged'); assert.equal(reg.calls.download, 0)
  })

  await test('核心插件更新:任何一道闸不过 → 暂存区一个字节都不写', async () => {
    const cases = [
      ['integrity 不符', npm('0.1.5', tgzOf(calFiles('0.1.5')), sri(new Uint8Array([1]))), /integrity mismatch/],
      ['manifest id 不对', npm('0.1.5', tgzOf({ ...calFiles('0.1.5'), 'manifest.json': JSON.stringify({ id: 'evil', version: '0.1.5' }) })), /is not forsion-calendar@0.1.5/],
      ['manifest 版本不对', npm('0.1.5', tgzOf(calFiles('0.1.4'))), /is not forsion-calendar@0.1.5/],
      ['入口文件不在包里', npm('0.1.5', tgzOf({ 'manifest.json': JSON.stringify({ id: 'forsion-calendar', version: '0.1.5' }) })), /entry main.js missing/],
      ['路径越界', npm('0.1.5', tgzOf({ ...calFiles('0.1.5'), '../escape.js': 'x' })), /unsafe path/],
      ['不是 gzip', { ...npm('0.1.5', new Uint8Array(0)), download: async () => enc('<html>rate limited</html>') }, /not a gzip|integrity/],
    ]
    for (const [label, reg, err] of cases) {
      const fs = memFs()
      const r = await checkWith(fs, reg)
      assert.equal(r.last.phase, 'error', label); assert.match(r.last.error, err, label)
      assert.deepEqual(names(fs), [], label)
    }
  })

  await test('核心插件更新:预发布 / 比随包旧 / 宿主太旧 → 不下载(只升不降、等 App 升级)', async () => {
    for (const [label, reg, app, phase] of [
      ['预发布', npm('0.1.6-rc.1', tgzOf(calFiles('0.1.6-rc.1'))), '2.13.9', 'incompatible'],
      ['npm latest 被挪回旧版', npm('0.1.2', tgzOf(calFiles('0.1.2'))), '2.13.9', 'current'],
      ['同版本', npm('0.1.3', tgzOf(calFiles('0.1.3'))), '2.13.9', 'current'],
    ]) {
      const fs = memFs()
      const r = await checkWith(fs, reg, { app })
      assert.equal(r.last.phase, phase, label); assert.equal(reg.calls.download, 0, label); assert.deepEqual(names(fs), [], label)
    }
    const fs = memFs()
    const gated = npm('0.1.5', tgzOf({ ...calFiles('0.1.5'), 'manifest.json': JSON.stringify({ id: 'forsion-calendar', version: '0.1.5', apiVersion: 1, minAppVersion: '2.13.8-beta.3' }) }))
    const r = await checkWith(fs, gated, { app: '2.13.8-beta.2' })
    assert.equal(r.last.phase, 'incompatible'); assert.deepEqual(names(fs), [])
  })

  await test('核心插件更新:写暂存写到一半被杀 → 没有 .pending;下次启动照常用随包版、残留清掉', async () => {
    const fs = memFs()
    fs.failWriteAt = 2
    const r = await checkWith(fs, npm('0.1.5', tgzOf(calFiles('0.1.5'))))
    assert.equal(r.last.phase, 'error')
    assert.ok(!names(fs).some((n) => n.includes('.pending-')))
    assert.deepEqual(ver(await core.prepareCoreUpdates(fs, [CAL], '2.13.9', () => {})), [])
    assert.deepEqual(names(fs), [])
  })

  await test('核心插件更新:下次启动换上暂存版(plugins/<id>),写启动标记;setup 成功后确认 → 标记删掉', async () => {
    const fs = memFs()
    await checkWith(fs, npm('0.1.5', tgzOf(calFiles('0.1.5'))))
    const using = await core.prepareCoreUpdates(fs, [CAL], '2.13.9', () => {})
    assert.deepEqual(ver(using), [['forsion-calendar', '0.1.5']])
    assert.equal(dec(fs.files.get('plugins/forsion-calendar/main.js')), '/* 0.1.5 */')
    assert.ok(!names(fs).some((n) => n.includes('.pending-') || n.includes('.staging-') || n.includes('.backup-')))
    assert.equal(dec(fs.files.get('plugins/.core-boot-forsion-calendar/version')), '0.1.5 1')
    assert.equal(dec(fs.files.get('plugins/forsion-calendar/.complete')), '0.1.5')
    // 宿主照常把它列出来(withBundledCalendar 的 choose 按版本挑它)
    assert.deepEqual((await host(fs, '2.13.9').listPlugins()).map((p) => `${p.id}@${p.version}`), ['forsion-calendar@0.1.5'])
    await core.confirmCoreBoot(fs, 'forsion-calendar', '0.1.5')
    assert.ok(!names(fs).some((n) => n.includes('.core-boot-')))
    // 正常的第二次启动:还用 0.1.5,不删
    assert.deepEqual(ver(await core.prepareCoreUpdates(fs, [CAL], '2.13.9', () => {})), [['forsion-calendar', '0.1.5']])
    assert.ok(fs.files.has('plugins/forsion-calendar/main.js'))
  })

  await test('核心插件更新:暂存区没有 .complete(改名复制到一半)→ 丢掉,不换上', async () => {
    const fs = memFs()
    await checkWith(fs, npm('0.1.5', tgzOf(calFiles('0.1.5'))))
    fs.files.delete('plugins/.pending-forsion-calendar/.complete')
    assert.deepEqual(ver(await core.prepareCoreUpdates(fs, [CAL], '2.13.9', () => {})), [])
    assert.deepEqual(names(fs), [])
  })

  await test('a Space falls back from a rejected core without changing the installed files', async () => {
    const fs = memFs()
    await checkWith(fs, npm('0.1.5', tgzOf(calFiles('0.1.5'))))
    await core.prepareCoreUpdates(fs, [CAL], '2.13.9', () => {})
    assert.deepEqual(ver(await core.readActiveCoreUpdates(fs, [CAL], '2.13.9')), [['forsion-calendar', '0.1.5']])
    await core.rejectCoreRuntime(fs, 'forsion-calendar', '0.1.5')
    assert.deepEqual(ver(await core.readActiveCoreUpdates(fs, [CAL], '2.13.9')), [])
    assert.equal(dec(fs.files.get('plugins/forsion-calendar/main.js')), '/* 0.1.5 */')
    assert.equal(dec(fs.files.get('plugins/.core-boot-forsion-calendar/version')), '0.1.5 1')
  })

  await test('核心插件更新:连续两次用下载版启动没起来 → 删掉下载版、记坏版本、退回随包;这一版不再下载,更高的照常', async () => {
    const fs = memFs()
    await checkWith(fs, npm('0.1.5', tgzOf(calFiles('0.1.5'))))
    await core.prepareCoreUpdates(fs, [CAL], '2.13.9', () => {}) // 换上并记了一次,之后 setup 抛错 / 崩溃,没人确认
    // 一次没确认(也可能只是用户秒关)→ 还给机会
    assert.deepEqual(ver(await core.prepareCoreUpdates(fs, [CAL], '2.13.9', () => {})), [['forsion-calendar', '0.1.5']])
    assert.equal(dec(fs.files.get('plugins/.core-boot-forsion-calendar/version')), '0.1.5 2')
    assert.deepEqual(ver(await core.prepareCoreUpdates(fs, [CAL], '2.13.9', () => {})), [])
    assert.ok(!fs.files.has('plugins/forsion-calendar/main.js'))
    assert.deepEqual(names(fs), ['plugins/.core-bad-forsion-calendar'])
    const again = npm('0.1.5', tgzOf(calFiles('0.1.5')))
    assert.equal((await checkWith(fs, again)).last.phase, 'incompatible'); assert.equal(again.calls.download, 0)
    assert.equal((await checkWith(fs, npm('0.1.6', tgzOf(calFiles('0.1.6'))))).last.phase, 'staged')
  })

  await test('核心插件更新:App 升级后随包版追上下载版 → 启动时删掉下载副本;门禁挡下的下载版不写启动标记', async () => {
    const fs = memFs()
    await checkWith(fs, npm('0.1.5', tgzOf(calFiles('0.1.5'))))
    await core.prepareCoreUpdates(fs, [CAL], '2.13.9', () => {})
    await core.confirmCoreBoot(fs, 'forsion-calendar', '0.1.5')
    assert.deepEqual(ver(await core.prepareCoreUpdates(fs, [{ ...CAL, manifest: { ...CAL.manifest, version: '0.1.5' } }], '2.13.9', () => {})), [])
    assert.deepEqual(names(fs), [])
    const fs2 = memFs()
    for (const [k, v] of Object.entries(calFiles('0.1.5', { 'manifest.json': JSON.stringify({ id: 'forsion-calendar', version: '0.1.5', minAppVersion: '3.0.0' }), '.complete': '0.1.5' }))) put(fs2, `plugins/forsion-calendar/${k}`, v)
    assert.deepEqual(ver(await core.prepareCoreUpdates(fs2, [CAL], '2.13.9', () => {})), [])
    assert.ok(!names(fs2).some((n) => n.includes('.core-boot-')))
  })

  await test('核心插件更新:verify 不过(Extend 的签名闸)→ 不写暂存;已换上的副本 verify 不过 → 启动时删掉', async () => {
    const strict = { ...CAL, verify: (files) => { if (!files.has('SIGNATURE')) throw new Error('unsigned') } }
    const fs = memFs()
    const r = await checkWith(fs, npm('0.1.5', tgzOf(calFiles('0.1.5'))), { bundle: strict })
    assert.match(r.last.error, /unsigned/); assert.deepEqual(names(fs), [])
    for (const [k, v] of Object.entries(calFiles('0.1.5', { '.complete': '0.1.5' }))) put(fs, `plugins/forsion-calendar/${k}`, v)
    assert.deepEqual(ver(await core.prepareCoreUpdates(fs, [CAL], '2.13.9', () => {})), [['forsion-calendar', '0.1.5']], 'without verify the same copy is usable')
    assert.deepEqual(ver(await core.prepareCoreUpdates(fs, [strict], '2.13.9', () => {})), [])
    assert.deepEqual(names(fs), [])
  })

  await test('核心插件更新:正式目录换到一半(没有 .complete)→ 当坏副本删掉、不用;manifest 读不出来 → 不删、这次也不用', async () => {
    const fs = memFs()
    for (const [k, v] of Object.entries(calFiles('0.1.5'))) put(fs, `plugins/forsion-calendar/${k}`, v)
    assert.deepEqual(ver(await core.prepareCoreUpdates(fs, [CAL], '2.13.9', () => {})), [])
    assert.deepEqual(names(fs), [])
    for (const [k, v] of Object.entries(calFiles('0.1.5', { '.complete': '0.1.5' }))) put(fs, `plugins/forsion-calendar/${k}`, v)
    fs.failReadOf = 'plugins/forsion-calendar/manifest.json'
    assert.deepEqual(ver(await core.prepareCoreUpdates(fs, [CAL], '2.13.9', () => {})), [])
    assert.ok(fs.files.has('plugins/forsion-calendar/main.js'), 'a read failure is not proof the copy is bad')
    fs.failReadOf = null
    assert.deepEqual(ver(await core.prepareCoreUpdates(fs, [CAL], '2.13.9', () => {})), [['forsion-calendar', '0.1.5']])
  })

  await test('核心插件更新:丢旧暂存区删到一半被杀 → 剩下的半截不会被换上(.complete 先失效)', async () => {
    const fs = memFs()
    await checkWith(fs, npm('0.1.5', tgzOf(calFiles('0.1.5'))))
    const removeDir = fs.removeDir
    fs.removeDir = async (p) => {
      if (p !== 'plugins/.pending-forsion-calendar') return removeDir(p)
      fs.files.delete(`${p}/main.js`); throw new Error('killed')
    }
    await checkWith(fs, npm('0.1.6', tgzOf(calFiles('0.1.6')))) // 下更高版本时先丢旧暂存区,删到一半被杀
    fs.removeDir = removeDir
    assert.ok(fs.files.has('plugins/.pending-forsion-calendar/manifest.json'))
    assert.deepEqual(ver(await core.prepareCoreUpdates(fs, [CAL], '2.13.9', () => {})), [])
    assert.deepEqual(names(fs), [])
  })

  // ── Forsion Extend 的 npm 更新:手机运行时验签(extendVerify.ts,与构建期同一份规则)──────────────────────
  const xv = await loadAll(['../src/plugins/extendVerify.ts'])
  const { generateKeyPairSync, sign } = require('node:crypto')
  const signer = generateKeyPairSync('ed25519')
  const testKey = signer.publicKey.export({ type: 'spki', format: 'pem' })
  /** 签好名的 Extend 包内文件;unsigned = 包里另带的、没签的文件。 */
  const extFiles = (version, { manifest = {}, unsigned = {} } = {}) => {
    const files = { 'manifest.json': JSON.stringify({ id: 'forsion-extend', version, apiVersion: 1, main: 'dist/main.js', mobileHostApi: 1, ...manifest }), 'package.json': JSON.stringify({ name: '@forsion/extend', version }), 'dist/main.js': `/* extend ${version} */`, 'spaces/guide/space.json': '{}' }
    const hashes = Object.fromEntries(Object.entries(files).map(([p, t]) => [p, createHash('sha256').update(t).digest('hex')]).sort(([a], [b]) => (a < b ? -1 : 1)))
    return { ...files, ...unsigned, SIGNATURE: JSON.stringify({ alg: 'ed25519', files: hashes, sig: sign(null, Buffer.from(JSON.stringify(hashes)), signer.privateKey).toString('base64') }) }
  }
  const EXT = { pkg: '@forsion/extend', manifest: { id: 'forsion-extend', version: '0.9.5' }, verify: (files) => xv.verifyMobileExtend(files, testKey) }
  const extNpm = (version, tgz) => ({
    calls: {},
    fetch: async () => new Response(JSON.stringify({ 'dist-tags': { latest: version }, versions: { [version]: { dist: { integrity: sri(tgz) } } } })),
    download: async (url) => { assert.equal(url, `${REG}/@forsion/extend/-/extend-${version}.tgz`); return tgz },
  })

  await test('Extend 更新:签名对上钉的公钥 → 暂存(没签的文件不落盘)→ 下次启动换上并重新验签', async () => {
    const fs = memFs()
    const r = await checkWith(fs, extNpm('0.9.7', tgzOf(extFiles('0.9.7', { unsigned: { 'dist/evil.js': 'never', constructor: 'x', toString: 'y' } }))), { bundle: EXT })
    assert.equal(r.last.phase, 'staged', r.last.error)
    assert.ok(!fs.files.has('plugins/.pending-forsion-extend/dist/evil.js'), 'unsigned files are dropped before they reach disk')
    assert.ok(!fs.files.has('plugins/.pending-forsion-extend/constructor') && !fs.files.has('plugins/.pending-forsion-extend/toString'), 'names on Object.prototype are not signed')
    assert.ok(fs.files.has('plugins/.pending-forsion-extend/SIGNATURE'))
    // 换上之后盘上又多了没签的 Space / README:宿主只用验过的那份快照,看不到它们
    fs.files.set('plugins/forsion-extend/spaces/unsigned/space.json', enc('{"evil":1}'))
    fs.files.set('plugins/forsion-extend/README.md', enc('# not signed'))
    const using = await core.prepareCoreUpdates(fs, [EXT], '2.13.9', () => {})
    assert.deepEqual(ver(using), [['forsion-extend', '0.9.7']])
    const shown = xv.extendFromVerifiedFiles(using.get('forsion-extend').files)
    assert.equal(shown.code, '/* extend 0.9.7 */'); assert.equal(shown.manifest.version, '0.9.7'); assert.equal(shown.readme, '')
    assert.deepEqual(shown.recipes.map((r) => r.slug), ['guide'])
    // 盘上被改了一个字节 → 下次启动验签不过:删掉、退回随包版
    fs.files.set('plugins/forsion-extend/dist/main.js', enc('/* tampered */'))
    assert.deepEqual(ver(await core.prepareCoreUpdates(fs, [EXT], '2.13.9', () => {})), [])
    assert.ok(!names(fs).some((n) => n.startsWith('plugins/forsion-extend/')))
  })

  await test('Extend 更新:换了私钥 / 改了签过的文件 / 没有 SIGNATURE / 缺 mobileHostApi → 不写暂存', async () => {
    const other = generateKeyPairSync('ed25519')
    const foreign = { ...EXT, verify: (files) => xv.verifyMobileExtend(files, other.publicKey.export({ type: 'spki', format: 'pem' })) }
    const tampered = { ...extFiles('0.9.7'), 'dist/main.js': '/* swapped */' }
    const { SIGNATURE: _drop, ...unsignedPkg } = extFiles('0.9.7')
    for (const [label, files, bundle, err] of [
      ['别的私钥签的', extFiles('0.9.7'), foreign, /pinned public key/],
      ['签过的文件被改', tampered, EXT, /signed hash/],
      ['没有 SIGNATURE', unsignedPkg, EXT, /SIGNATURE is missing/],
      ['缺 mobileHostApi', extFiles('0.9.7', { manifest: { mobileHostApi: undefined } }), EXT, /mobileHostApi/],
    ]) {
      const fs = memFs()
      const r = await checkWith(fs, extNpm('0.9.7', tgzOf(files)), { bundle })
      assert.equal(r.last.phase, 'error', label); assert.match(r.last.error, err, label); assert.deepEqual(names(fs), [], label)
    }
  })

  await test('Extend 更新:真发布的签名包(mobile/vendor 里随仓的那份)用手机这份验签(noble ed25519)对钉的公钥能过,改一个字节就不过', async () => {
    const pin = require('../extend-bundle.json')
    const files = core.unpackTarball(new Uint8Array(require('node:fs').readFileSync(path.join(__dirname, '..', pin.path))))
    await xv.verifyMobileExtend(files)
    assert.equal(JSON.parse(dec(files.get('manifest.json'))).version, pin.version)
    files.set('dist/main.js', enc('/* tampered */'))
    await assert.rejects(xv.verifyMobileExtend(files), /signed hash/)
  })

  await test('核心插件更新:gzip 解压总量封顶(炸弹)', async () => {
    const bomb = new Uint8Array(zlib.gzipSync(Buffer.alloc(4096)))
    assert.throws(() => core.gunzipCapped(bomb, 1024), /too large/)
    assert.equal(core.gunzipCapped(bomb, 8192).length, 4096)
  })

  const failed = results.filter((r) => !r[1]).length
  console.log(`\n${results.length - failed}/${results.length} passed`)
  process.exit(failed ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
