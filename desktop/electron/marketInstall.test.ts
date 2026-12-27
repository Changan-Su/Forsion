/**
 * Market 安装解压单测:重点是**安全边界**(路径穿越拒绝)+ GitHub source zip 的剥顶层。
 */
import { createHash } from 'crypto'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync, statSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import JSZip from 'jszip'
import { planZipFiles, planZipEntries, ZipPlanError } from '../shared/marketPackage'
import { MARKET_SUBDIR, assertNewPluginFolder, HEALTH_STORE_SLUG, installMarketZip, skillVersion, isSafeSlug, isJunkPath, computeStripPrefix, safeEntryPath, extractZipToDir, readInstalledVersion, readInstalledPluginId, readUserPluginDirs, detectMarketType, marketItemDir, toArchiveUrl, downloadCandidates, downloadZip, DownloadFailed, matchesIntegrity, INTEGRITY_MISMATCH, packageIntegrityOf, writeStorePlugin, storeKeepBefore, removeStaleCrossTypeCopy, ADDON_KEEP_FAILED, PLUGIN_KEEP_FAILED, type DownloadProgress } from './marketInstall'
import { createFolderLock, type FolderLock } from './addonRebase'

async function zipOf(names: string[]): Promise<Buffer> {
  const z = new JSZip()
  for (const n of names) z.file(n, '{}')
  return Buffer.from(await z.generateAsync({ type: 'nodebuffer' }))
}

describe('detectMarketType(插件双类型实测纠偏)', () => {
  it('后端标 plugin 但包里是 manifest.json → 纠正为 amadeus-plugin(forsion-mindmap 场景)', async () => {
    expect(await detectMarketType(await zipOf(['manifest.json', 'main.js']), 'plugin')).toBe('amadeus-plugin')
  })
  it('后端标 amadeus-plugin 但包里是 tangu-plugin.json → 纠正为 plugin', async () => {
    expect(await detectMarketType(await zipOf(['tangu-plugin.json', 'dist/index.js']), 'amadeus-plugin')).toBe('plugin')
  })
  it('正确标注不动:引擎包(tangu-plugin.json)保持 plugin', async () => {
    expect(await detectMarketType(await zipOf(['tangu-plugin.json']), 'plugin')).toBe('plugin')
  })
  it('二者皆有/皆无 → 尊重后端 type', async () => {
    expect(await detectMarketType(await zipOf(['tangu-plugin.json', 'manifest.json']), 'plugin')).toBe('plugin')
    expect(await detectMarketType(await zipOf(['readme.md']), 'amadeus-plugin')).toBe('amadeus-plugin')
  })
  it('嵌套目录里的 manifest 也算(单层文件夹包)', async () => {
    expect(await detectMarketType(await zipOf(['my-plugin/manifest.json', 'my-plugin/main.js']), 'plugin')).toBe('amadeus-plugin')
  })
  it('包根 manifest.json + 嵌套 example 的 tangu-plugin.json → 以最浅者(amadeus-plugin)为准', async () => {
    expect(await detectMarketType(await zipOf(['manifest.json', 'examples/engine/tangu-plugin.json', 'main.js']), 'plugin')).toBe('amadeus-plugin')
  })
  it('引擎包根 tangu-plugin.json + 嵌套 example 的 manifest.json → 以最浅者(plugin)为准', async () => {
    expect(await detectMarketType(await zipOf(['tangu-plugin.json', 'examples/ui/manifest.json']), 'amadeus-plugin')).toBe('plugin')
  })
  it('非插件类型原样返回(即便含 manifest.json)', async () => {
    expect(await detectMarketType(await zipOf(['manifest.json']), 'theme')).toBe('theme')
    expect(await detectMarketType(await zipOf(['theme.json']), 'theme')).toBe('theme')
  })
})

describe('isSafeSlug', () => {
  it('接受 kebab', () => { expect(isSafeSlug('my-skill')).toBe(true); expect(isSafeSlug('a1')).toBe(true) })
  it('拒绝穿越/大写/空/斜杠', () => {
    for (const s of ['../x', 'A', '', 'a/b', '.', 'a..b/../c', '-x']) expect(isSafeSlug(s)).toBe(false)
  })
})

describe('isJunkPath', () => {
  it('命中 __MACOSX/.DS_Store/Thumbs.db', () => {
    expect(isJunkPath('__MACOSX/my-skill/._SKILL.md')).toBe(true)
    expect(isJunkPath('my-skill/.DS_Store')).toBe(true)
    expect(isJunkPath('Thumbs.db')).toBe(true)
    expect(isJunkPath('my-skill/SKILL.md')).toBe(false)
  })
})

describe('computeStripPrefix', () => {
  it('单层顶级目录(source zip)无 manifest → 剥该目录', () => {
    expect(computeStripPrefix(['repo-sha/SKILL.md', 'repo-sha/lib/x.js'])).toBe('repo-sha/')
  })
  it('内容在根 / 多个顶级 → 不剥', () => {
    expect(computeStripPrefix(['SKILL.md', 'lib/x.js'])).toBe('')
    expect(computeStripPrefix(['SKILL.md'])).toBe('')
  })
  it('macOS 压缩文件夹(__MACOSX 兄弟目录)→ 按 manifest 重定根到包裹目录', () => {
    expect(
      computeStripPrefix(['my-skill/SKILL.md', '__MACOSX/my-skill/._SKILL.md'], ['SKILL.md']),
    ).toBe('my-skill/')
  })
  it('嵌套多层 → 以最浅 manifest 所在目录为根', () => {
    expect(computeStripPrefix(['parent/my-skill/SKILL.md', 'parent/my-skill/lib/x.js'], ['SKILL.md'])).toBe('parent/my-skill/')
  })
  it('manifest 已在根 → 不剥', () => {
    expect(computeStripPrefix(['SKILL.md', 'lib/x.js'], ['SKILL.md'])).toBe('')
  })
  it('plugin/agent/space manifest 名', () => {
    expect(computeStripPrefix(['pkg/tangu-plugin.json'], ['tangu-plugin.json'])).toBe('pkg/')
    expect(computeStripPrefix(['pkg/config.toml', 'pkg/SOUL.md'], ['config.toml'])).toBe('pkg/')
    expect(computeStripPrefix(['focus/space.json'], ['space.json'])).toBe('focus/')
  })
  it('theme/amadeus-plugin manifest 名', () => {
    expect(computeStripPrefix(['kami/theme.json', 'kami/theme.css'], ['theme.json'])).toBe('kami/')
    expect(computeStripPrefix(['pkg/manifest.json', 'pkg/main.js'], ['manifest.json'])).toBe('pkg/')
  })
})

describe('readInstalledVersion(theme/amadeus-plugin)', () => {
  it('theme 读 theme.json version(去前导 v)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mk-th-'))
    writeFileSync(join(dir, 'theme.json'), JSON.stringify({ id: 'kami', name: 'Kami', version: 'v1.2.0' }))
    expect(await readInstalledVersion('theme', dir)).toBe('1.2.0')
  })
  it('amadeus-plugin 读 manifest.json version;缺 manifest → null', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mk-ap-'))
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id: 'hello', version: '0.3.1' }))
    expect(await readInstalledVersion('amadeus-plugin', dir)).toBe('0.3.1')
    expect(await readInstalledVersion('amadeus-plugin', join(dir, 'nope'))).toBeNull()
  })
})

describe('readInstalledPluginId(目录名可 ≠ 装载 id)', () => {
  const dirWith = (name: string, file: string, manifest: unknown): string => {
    const dir = join(mkdtempSync(join(tmpdir(), 'mk-id-')), name)
    mkdirSync(dir)
    writeFileSync(join(dir, file), JSON.stringify(manifest))
    return dir
  }
  it('Forsion 插件:manifest id 优先,不合法回落目录名', async () => {
    expect(await readInstalledPluginId('amadeus-plugin', dirWith('my-dir', 'manifest.json', { id: 'real-id' }))).toBe('real-id')
    expect(await readInstalledPluginId('amadeus-plugin', dirWith('my-dir', 'manifest.json', { id: 'com.demo.Plugin' }))).toBe('my-dir')
  })
  it('引擎插件:只认 kebab id;非插件类型 / 没有 manifest → null', async () => {
    expect(await readInstalledPluginId('plugin', dirWith('my-dir', 'tangu-plugin.json', { id: 'real-id' }))).toBe('real-id')
    expect(await readInstalledPluginId('plugin', dirWith('my-dir', 'tangu-plugin.json', { id: 'Bad Id' }))).toBeNull()
    expect(await readInstalledPluginId('theme', dirWith('kami', 'theme.json', { id: 'kami' }))).toBeNull()
    expect(await readInstalledPluginId('amadeus-plugin', join(tmpdir(), 'mk-id-nope'))).toBeNull()
  })
})

describe('readUserPluginDirs', () => {
  it('manifest id → 目录名映射(id 可 ≠ 目录名);无/坏 manifest、非 kebab id 与点目录跳过;根缺失 → 空', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mk-up-'))
    mkdirSync(join(root, 'my-dir'), { recursive: true })
    writeFileSync(join(root, 'my-dir', 'tangu-plugin.json'), JSON.stringify({ id: 'real-id', version: '1.0.0' }))
    mkdirSync(join(root, 'broken'))
    writeFileSync(join(root, 'broken', 'tangu-plugin.json'), '{oops')
    mkdirSync(join(root, 'bad-id'))
    writeFileSync(join(root, 'bad-id', 'tangu-plugin.json'), JSON.stringify({ id: 'MyPlugin' })) // loader 也不会加载它
    mkdirSync(join(root, 'no-manifest'))
    mkdirSync(join(root, '.hidden'))
    expect(await readUserPluginDirs(root)).toEqual([{ id: 'real-id', slug: 'my-dir' }])
    expect(await readUserPluginDirs(join(root, 'missing'))).toEqual([])
  })
})

describe('safeEntryPath', () => {
  it('剥前缀后取相对路径', () => { expect(safeEntryPath('repo/SKILL.md', 'repo/')).toBe('SKILL.md') })
  it('不在前缀下 → null(旁支丢弃)', () => { expect(safeEntryPath('other/x.js', 'repo/')).toBeNull() })
  it('垃圾条目 → null', () => { expect(safeEntryPath('__MACOSX/x', '')).toBeNull() })
  it('穿越路径 → null', () => {
    expect(safeEntryPath('../evil', '')).toBeNull()
    expect(safeEntryPath('repo/../../etc/passwd', 'repo/')).toBeNull()
  })
  // 绝对路径整条拒收(评审 2026-10-02):此前 `/abs` 被剥成相对路径 `abs` 照装 —— 能顶替包里真正的同名文件。
  it('绝对路径 → null(前导 / 、UNC、盘符),不剥成相对路径', () => {
    for (const name of ['/abs', '/main.js', '//host/share/main.js', '\\\\host\\share\\main.js', '\\main.js', 'C:\\x\\main.js', 'C:/x/main.js', 'c:main.js']) {
      expect(safeEntryPath(name, ''), name).toBeNull()
    }
    expect(safeEntryPath('/repo/SKILL.md', 'repo/')).toBeNull()
    expect(safeEntryPath('repo//SKILL.md', 'repo/')).toBe('SKILL.md') // 剥前缀后的重复分隔符不算绝对
  })
})

// ── 解包计划:按**包里的原名**判(jszip 读包时会把 ../x、/x 规整成 x,只看规整名就照装了)──
describe('planZipFiles / planZipEntries', () => {
  const rejected = (fn: () => unknown): ZipPlanError => {
    try { fn() } catch (e) { if (e instanceof ZipPlanError) return e; throw e }
    throw new Error('expected a ZipPlanError')
  }
  it('原名带 .. 段 → 整包拒(即便 jszip 已把它规整成一个安全的名字)', () => {
    const e = rejected(() => planZipFiles([{ name: 'manifest.json' }, { name: 'main.js', unsafeOriginalName: '../main.js' }]))
    expect([e.code, e.entry]).toEqual(['traversal', '../main.js'])
    expect(rejected(() => planZipFiles([{ name: 'a/c.js', unsafeOriginalName: 'a/b/../c.js' }])).entry).toBe('a/b/../c.js')
    expect(rejected(() => planZipFiles([{ name: '..\\main.js' }])).entry).toBe('..\\main.js') // jszip 不规整反斜杠
  })
  it('原名是绝对路径 → 整包拒(/x、UNC、盘符),不当成相对路径照装', () => {
    for (const original of ['/main.js', '//host/share/main.js', '\\\\host\\share\\main.js', 'C:\\plugin\\main.js', 'C:/plugin/main.js']) {
      const e = rejected(() => planZipFiles([{ name: 'manifest.json' }, { name: 'main.js', unsafeOriginalName: original }]))
      expect([e.code, e.entry], original).toEqual(['traversal', original])
    }
    // 不经 jszip 的名单(planZipEntries)同样拒:此前 `C:\x` 被静默丢弃、`/x` 被剥成相对路径。
    expect(rejected(() => planZipEntries(['manifest.json', '/main.js'])).entry).toBe('/main.js')
    expect(rejected(() => planZipEntries(['manifest.json', 'C:\\x\\main.js'])).entry).toBe('C:\\x\\main.js')
    expect(rejected(() => planZipEntries(['manifest.json', '/__MACOSX/._x'])).code).toBe('traversal') // 绝对的垃圾名也不放过
  })
  it('无害的规整(./a、a//b)放行;目录条目不参与;重定根照旧', () => {
    expect(planZipFiles([
      { name: 'pkg/', dir: true, unsafeOriginalName: '../ignored-dir/' },
      { name: 'pkg/manifest.json', unsafeOriginalName: './pkg/manifest.json' },
      { name: 'pkg/dist/main.js', unsafeOriginalName: 'pkg//dist/main.js' },
    ], ['manifest.json'])).toEqual([
      { name: 'pkg/manifest.json', rel: 'manifest.json' },
      { name: 'pkg/dist/main.js', rel: 'dist/main.js' },
    ])
  })
})

describe('extractZipToDir', () => {
  it('preserves helper executable permissions without privilege bits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'market-mode-'))
    const zip = new JSZip().file('helper', '#!/bin/sh\nexit 0', { unixPermissions: 0o104755 })
    await extractZipToDir(await zip.generateAsync({ type: 'nodebuffer', platform: 'UNIX' }), dir)
    if (process.platform !== 'win32') expect(statSync(join(dir, 'helper')).mode & 0o7777).toBe(0o755)
    await import('node:fs/promises').then((fs) => fs.rm(dir, { recursive: true, force: true }))
  })
  it('正常解压 + 剥 GitHub source zip 顶层', async () => {
    const zip = new JSZip()
    zip.file('owner-repo-abc123/SKILL.md', '# hi')
    zip.file('owner-repo-abc123/lib/util.js', 'export const x=1')
    const buf = await zip.generateAsync({ type: 'nodebuffer' })
    const dest = mkdtempSync(join(tmpdir(), 'mk-'))
    const n = await extractZipToDir(buf, dest)
    expect(n).toBe(2)
    expect(readFileSync(join(dest, 'SKILL.md'), 'utf8')).toBe('# hi')
    expect(existsSync(join(dest, 'lib/util.js'))).toBe(true)
    expect(existsSync(join(dest, 'owner-repo-abc123'))).toBe(false) // 顶层已剥
  })

  it('macOS 压缩文件夹(__MACOSX 兄弟目录)→ manifest 重定根到 dest 根,不写垃圾/包裹层', async () => {
    const zip = new JSZip()
    zip.file('my-skill/SKILL.md', '# hi')
    zip.file('my-skill/lib/util.js', 'export const x=1')
    zip.file('__MACOSX/my-skill/._SKILL.md', 'junk')
    zip.file('.DS_Store', 'junk')
    const buf = await zip.generateAsync({ type: 'nodebuffer' })
    const dest = mkdtempSync(join(tmpdir(), 'mk-'))
    const n = await extractZipToDir(buf, dest, ['SKILL.md'])
    expect(n).toBe(2)
    expect(readFileSync(join(dest, 'SKILL.md'), 'utf8')).toBe('# hi')
    expect(existsSync(join(dest, 'lib/util.js'))).toBe(true)
    expect(existsSync(join(dest, 'my-skill'))).toBe(false) // 包裹层已剥
    expect(existsSync(join(dest, '__MACOSX'))).toBe(false) // 垃圾未写
    expect(existsSync(join(dest, '.DS_Store'))).toBe(false)
  })

  it('space 包(space.json manifest)重定根解压', async () => {
    const zip = new JSZip()
    zip.file('focus/space.json', JSON.stringify({ id: 'focus', name: 'Focus', layout: { main: [{ type: 'chat' }] } }))
    const buf = await zip.generateAsync({ type: 'nodebuffer' })
    const dest = mkdtempSync(join(tmpdir(), 'mk-'))
    const n = await extractZipToDir(buf, dest, ['space.json'])
    expect(n).toBe(1)
    expect(JSON.parse(readFileSync(join(dest, 'space.json'), 'utf8')).id).toBe('focus')
  })

  // jszip 的 generate 原样写出 `../../evil.sh`,**读包**时才规整成 `evil.sh`(原名留在 unsafeOriginalName)。
  // 此前桌面只看规整名:这一条被当成包里的普通文件 `evil.sh` 装进了 dest。现在按原名判 → 整包拒、一个字节不写。
  it('穿越条目 → 整包拒,dest 内外都不落盘', async () => {
    const zip = new JSZip()
    zip.file('SKILL.md', 'ok')
    zip.file('../../evil.sh', 'rm -rf')
    const buf = await zip.generateAsync({ type: 'nodebuffer' })
    const dest = join(mkdtempSync(join(tmpdir(), 'mk-')), 'skill')
    await expect(extractZipToDir(buf, dest)).rejects.toThrow('压缩包含非法路径: ../../evil.sh')
    expect(existsSync(dest)).toBe(false) // 连目录都没建:拒收发生在写盘之前
    expect(existsSync(join(dest, '..', 'evil.sh'))).toBe(false)
    expect(existsSync(join(dest, '..', '..', 'evil.sh'))).toBe(false)
  })

  it('绝对路径条目 → 整包拒(不把 /main.js 当成 main.js 顶替包里真正的入口)', async () => {
    const zip = new JSZip()
    zip.file('manifest.json', '{"id":"p"}')
    zip.file('main.js', 'real')
    zip.file('/main.js', 'evil')
    const buf = await zip.generateAsync({ type: 'nodebuffer' })
    // 前提自检:jszip 确实把原名留在了 unsafeOriginalName(否则本用例测不到东西)。
    const loaded = await JSZip.loadAsync(buf)
    expect(Object.values(loaded.files).map((f) => (f as { unsafeOriginalName?: string }).unsafeOriginalName)).toContain('/main.js')
    const dest = join(mkdtempSync(join(tmpdir(), 'mk-')), 'plugin')
    await expect(extractZipToDir(buf, dest, ['manifest.json'])).rejects.toThrow('压缩包含非法路径: /main.js')
    expect(existsSync(dest)).toBe(false)
  })
})

// ── marketItemDir:卸载的安全面(2026-08-25)──────────────────────────────
describe('marketItemDir', () => {
  const HOME = join(tmpdir(), 'forsion-home')

  it('六类各自落到自己的安装目录', () => {
    expect(marketItemDir(HOME, 'skill', 'my-skill')).toBe(join(HOME, 'tangu', 'skills', 'my-skill'))
    expect(marketItemDir(HOME, 'agent', 'my-agent')).toBe(join(HOME, 'tangu', 'agents', 'my-agent'))
    expect(marketItemDir(HOME, 'plugin', 'my-plugin')).toBe(join(HOME, 'tangu', 'plugins', 'my-plugin'))
    expect(marketItemDir(HOME, 'space', 'my-space')).toBe(join(HOME, 'spaces', 'my-space'))
    expect(marketItemDir(HOME, 'theme', 'my-theme')).toBe(join(HOME, 'themes', 'my-theme'))
    expect(marketItemDir(HOME, 'amadeus-plugin', 'my-fp')).toBe(join(HOME, 'plugins', 'my-fp'))
  })

  it('未知 type 一律拒绝 —— 不许把任意子目录拼进 rm 的目标', () => {
    for (const t of ['webapp', 'plugins', '', '..', 'Skill']) {
      expect(marketItemDir(HOME, t, 'ok-slug')).toBeNull()
    }
  })

  it('不安全的 slug 一律拒绝(目录穿越/绝对路径/大写/空)', () => {
    for (const s of ['../../etc', '..', '/abs', 'a/b', 'UPPER', '', '-lead', 'x'.repeat(65)]) {
      expect(marketItemDir(HOME, 'skill', s)).toBeNull()
    }
  })

  it('拒绝时返回 null 而不是抛 —— 调用方靠 null 判定,不能靠 catch', () => {
    expect(() => marketItemDir(HOME, 'nope', '../x')).not.toThrow()
  })
})

// ── 下载(2026-09-21 用户实报:中国用户点 GitHub 插件「安装」只转圈、失败也不吭声)──
describe('toArchiveUrl(api.github.com 的 zipball → 代理站前置得了的 archive)', () => {
  it('无 ref(无 release 的仓)→ archive/HEAD.zip', () => {
    expect(toArchiveUrl('https://api.github.com/repos/o/r/zipball')).toBe('https://github.com/o/r/archive/HEAD.zip')
  })
  it('release 的 zipball_url(裸 tag)与锁版兜底(refs/tags/…)都保留 ref', () => {
    expect(toArchiveUrl('https://api.github.com/repos/o/r/zipball/v0.1.0')).toBe('https://github.com/o/r/archive/v0.1.0.zip')
    expect(toArchiveUrl('https://api.github.com/repos/o/r/zipball/refs/tags/v1.2.0')).toBe('https://github.com/o/r/archive/refs/tags/v1.2.0.zip')
  })
  it('release 资产 / 已是 archive / 对象存储地址原样不动', () => {
    for (const u of ['https://github.com/o/r/releases/download/v1/p.zip', 'https://github.com/o/r/archive/HEAD.zip', 'https://oss.example.com/a.zip?sig=1']) expect(toArchiveUrl(u)).toBe(u)
  })
})

describe('downloadCandidates(中国大陆镜像 = 多代理站 + 直连兜底;默认只直连)', () => {
  const U = 'https://github.com/o/r/archive/HEAD.zip'
  it('默认:只直连 —— 第三方代理站回来的字节未经校验就当插件执行,这份信任得用户自己开「中国大陆镜像」', () => {
    expect(downloadCandidates(U, 'default')).toEqual([U])
  })
  it('中国大陆:先代理站,最后直连', () => {
    expect(downloadCandidates(U, 'china')).toEqual([`https://ghfast.top/${U}`, `https://ghproxy.net/${U}`, `https://gh-proxy.com/${U}`, U])
  })
  it('TANGU_GITHUB_PROXY 排代理之首且不重复', () => {
    expect(downloadCandidates(U, 'china', 'https://ghproxy.net/')).toEqual([`https://ghproxy.net/${U}`, `https://ghfast.top/${U}`, `https://gh-proxy.com/${U}`, U])
  })
  it('老服务端回的 api.github.com zipball 先转 archive 再进代理(09-21 前镜像对它一次都没试过)', () => {
    expect(downloadCandidates('https://api.github.com/repos/o/r/zipball/v0.1.0', 'china')[0]).toBe('https://ghfast.top/https://github.com/o/r/archive/v0.1.0.zip')
  })
  it('非 github 地址(Forsion 对象存储)单发', () => {
    expect(downloadCandidates('https://oss.example.com/a.zip?sig=1', 'china')).toEqual(['https://oss.example.com/a.zip?sig=1'])
  })
})

describe('downloadZip(每个候选有超时,失败带逐个原因)', () => {
  const ZIP = Buffer.from('PK\x03\x04 fake zip bytes')
  const body = (chunks: Uint8Array[], close = true): ReadableStream<Uint8Array> => new ReadableStream({
    start(c) { for (const x of chunks) c.enqueue(x); if (close) c.close() },
  })
  const ok = (): Promise<Response> => Promise.resolve(new Response(body([ZIP.subarray(0, 6), ZIP.subarray(6)]), { status: 200 }))
  const hang = (): Promise<Response> => new Promise(() => {}) // 被墙时的真实形态:不报错,永远不回
  const env = { c: process.env.FORSION_MARKET_CONNECT_TIMEOUT_MS, s: process.env.FORSION_MARKET_STALL_TIMEOUT_MS }
  beforeAll(() => { process.env.FORSION_MARKET_CONNECT_TIMEOUT_MS = '60'; process.env.FORSION_MARKET_STALL_TIMEOUT_MS = '60' })
  afterAll(() => {
    for (const [k, v] of [['FORSION_MARKET_CONNECT_TIMEOUT_MS', env.c], ['FORSION_MARKET_STALL_TIMEOUT_MS', env.s]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v
    }
  })

  it('第一个地址挂起 → 连接超时后换下一个;进度报出在试第几个、收了多少', async () => {
    const seen: DownloadProgress[] = []
    const fetchFn = (u: string) => (u.includes('a.test') ? hang() : ok())
    const buf = await downloadZip(['https://a.test/x.zip', 'https://b.test/x.zip'], fetchFn, (p) => seen.push(p))
    expect(buf.equals(ZIP)).toBe(true)
    expect(seen[0]).toMatchObject({ attempt: 1, attempts: 2, host: 'a.test', received: 0 })
    expect(seen.at(-1)).toMatchObject({ attempt: 2, host: 'b.test', received: ZIP.length, total: null })
  })

  it('下载到一半断流 → stalled,换下一个', async () => {
    const stall = (): Promise<Response> => Promise.resolve(new Response(body([ZIP.subarray(0, 4)], false), { status: 200 }))
    const buf = await downloadZip(['https://a.test/x.zip', 'https://b.test/x.zip'], (u) => (u.includes('a.test') ? stall() : ok()))
    expect(buf.equals(ZIP)).toBe(true)
  })

  it('全部失败 → DownloadFailed 逐个列出 主机: 原因(HTTP 码 / 超时 / 断流 / 非 zip / 网络错误)', async () => {
    const fetchFn = (u: string): Promise<Response> => {
      if (u.includes('h404')) return Promise.resolve(new Response('nope', { status: 404 }))
      if (u.includes('hang')) return hang()
      if (u.includes('html')) return Promise.resolve(new Response('<html>rate limited</html>', { status: 200 }))
      if (u.includes('stall')) return Promise.resolve(new Response(body([ZIP.subarray(0, 4)], false), { status: 200 }))
      return Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }))
    }
    const urls = ['https://h404.test/x', 'https://hang.test/x', 'https://html.test/x', 'https://stall.test/x', 'https://reset.test/x']
    const err = await downloadZip(urls, fetchFn).catch((e) => e)
    expect(err).toBeInstanceOf(DownloadFailed)
    expect((err as DownloadFailed).attempts).toEqual([
      { host: 'h404.test', reason: 'HTTP 404' },
      { host: 'hang.test', reason: 'timeout' },
      { host: 'html.test', reason: 'not a zip' },
      { host: 'stall.test', reason: 'stalled' },
      { host: 'reset.test', reason: 'ECONNRESET' },
    ])
    expect(err.message).toBe('h404.test: HTTP 404 · hang.test: timeout · html.test: not a zip · stall.test: stalled · reset.test: ECONNRESET')
  })

  // 商店给锁版 GitHub 条目下发过审那份包的哈希:作者过审后在同一个 tag 下换了资产,下到的字节对不上 → 拒装
  describe('integrity(商店过审那份包的哈希)', () => {
    const sri = (b: Buffer, alg = 'sha256') => `${alg}-${createHash(alg).update(b).digest('base64')}`
    const OTHER = Buffer.from('PK\x03\x04 swapped after review')
    const serve = (b: Buffer) => (): Promise<Response> => Promise.resolve(new Response(body([b]), { status: 200 }))

    it('matchesIntegrity:sha256 / sha512 都认、多值任一对上即可;不认识的算法或格式 → false', () => {
      expect(matchesIntegrity(ZIP, sri(ZIP))).toBe(true)
      expect(matchesIntegrity(ZIP, sri(ZIP, 'sha512'))).toBe(true)
      expect(matchesIntegrity(ZIP, `${sri(OTHER)} ${sri(ZIP, 'sha384')}`)).toBe(true)
      expect(matchesIntegrity(ZIP, sri(OTHER))).toBe(false)
      expect(matchesIntegrity(ZIP, `md5-${createHash('md5').update(ZIP).digest('base64')}`)).toBe(false)
      expect(matchesIntegrity(ZIP, 'garbage')).toBe(false)
    })

    it('对得上 → 照常返回;第一个候选(代理站)给的字节不对 → 换下一个', async () => {
      expect((await downloadZip(['https://a.test/x'], serve(ZIP), () => {}, undefined, sri(ZIP))).equals(ZIP)).toBe(true)
      const fetchFn = (u: string) => (u.includes('proxy') ? serve(OTHER)() : serve(ZIP)())
      expect((await downloadZip(['https://proxy.test/x', 'https://github.test/x'], fetchFn, () => {}, undefined, sri(ZIP))).equals(ZIP)).toBe(true)
    })

    it('所有候选下到的都不是过审那份 → 抛 INTEGRITY_MISMATCH(拒装,不报成网络问题)', async () => {
      const err = await downloadZip(['https://github.test/x', 'https://proxy.test/x'], serve(OTHER), () => {}, undefined, sri(ZIP)).catch((e) => e)
      expect(err).not.toBeInstanceOf(DownloadFailed)
      expect(err.message).toBe(INTEGRITY_MISMATCH)
      // 一个超时、一个对不上:照样是拒装(对不上的那份说明源头字节变了)
      const mixed = await downloadZip(['https://hang.test/x', 'https://github.test/x'], (u) => (u.includes('hang') ? hang() : serve(OTHER)()), () => {}, undefined, sri(ZIP)).catch((e) => e)
      expect(mixed.message).toBe(INTEGRITY_MISMATCH)
    })

    it('packageIntegrityOf:github 直连和镜像(zip)回包带了就核;npm 交给 npmTarballToZip;没给 / 不是字符串 → 不核', () => {
      expect(packageIntegrityOf({ source: 'github', integrity: 'sha256-AAAA' })).toBe('sha256-AAAA')
      expect(packageIntegrityOf({ source: 'zip', integrity: 'sha256-AAAA' })).toBe('sha256-AAAA')
      expect(packageIntegrityOf({ source: 'npm', integrity: 'sha512-AAAA' })).toBeNull()
      expect(packageIntegrityOf({ source: 'github' })).toBeNull()
      expect(packageIntegrityOf({ source: 'github', integrity: '' })).toBeNull()
      expect(packageIntegrityOf({ source: 'github', integrity: 42 })).toBeNull()
    })

    it('没给哈希(老服务端 / 存量条目)→ 不核,和以前一样', async () => {
      expect((await downloadZip(['https://a.test/x'], serve(OTHER))).equals(OTHER)).toBe(true)
      expect((await downloadZip(['https://a.test/x'], serve(OTHER), () => {}, undefined, null)).equals(OTHER)).toBe(true)
    })
  })
})

// 与 server zipVersion.ts 的 skillField 同一组用例:两边对不上 = 服务端有版本、装机读成 null、永不提示更新
describe('skillVersion(SKILL.md frontmatter)', () => {
  it('顶层优先,没有再读 metadata.version', () => {
    expect(skillVersion('---\nname: a\nmetadata:\n  version: 1.2.0\n  author: x\n---\n')).toBe('1.2.0')
    expect(skillVersion('---\nname: a\nversion: 2.0.0\nmetadata:\n  version: 1.2.0\n---\n')).toBe('2.0.0')
    expect(skillVersion('---\r\nname: a\r\nmetadata:\r\n  version: "1.3.0"\r\n---\r\n')).toBe('1.3.0')
    expect(skillVersion('---\nname: a\nmetadata:\n  author: x\n\n  version: 1.4.0\n---\n')).toBe('1.4.0')
    expect(skillVersion('---\r\nname: a\r\nmetadata:\r\n  author: x\r\n\r\n  version: 1.4.1\r\n---\r\n')).toBe('1.4.1')
    expect(skillVersion('---\nname: a\nmetadata:\n  author: x\n\nother:\n  version: 9.9.9\n---\n')).toBeNull()
    expect(skillVersion('---\nname: a\nmetadata:\n  author: x\nother:\n  version: 9.9.9\n---\n')).toBeNull()
    expect(skillVersion('# no frontmatter')).toBeNull()
  })
})

it('only replaces the Health store installation with a fully verified archive', async () => {
  const source = join(__dirname, '../../extensions/forsion-health')
  const signature = JSON.parse(readFileSync(join(source, 'SIGNATURE'), 'utf8'))
  const archive = new JSZip()
  for (const name of ['SIGNATURE', ...Object.keys(signature.files)]) archive.file(name, readFileSync(join(source, name)))
  const root = mkdtempSync(join(tmpdir(), 'health-store-'))
  const dest = join(root, HEALTH_STORE_SLUG)
  const install = async () => installMarketZip(await archive.generateAsync({ type: 'nodebuffer' }), dest, ['manifest.json'])
  try {
    await install()
    const original = readFileSync(join(dest, 'main.js'))
    archive.file('unsigned.js', 'extra')
    await expect(install()).rejects.toThrow('unsigned')
    archive.remove('unsigned.js')
    archive.file('main.js', 'changed')
    await expect(install()).rejects.toThrow('signature')
    expect(readFileSync(join(dest, 'main.js'))).toEqual(original)
    expect(existsSync(join(dest, 'unsigned.js'))).toBe(false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

describe('writeStorePlugin(商店装 Forsion 插件写目录:本机适配过的拓展同版本重装先留底、整目录换)', () => {
  const FOLDER = 'market-0f8f3c1e-2d4b-4c6a-9b1e-7a2f5d3c4b1a'
  const addon = (version = '1.0.0', id = 'review-boost') => ({ id, name: 'Review boost', version, extends: { id: 'flashcards' } })
  async function pkg(files: Record<string, string>): Promise<Buffer> {
    const z = new JSZip()
    for (const [n, t] of Object.entries(files)) z.file(n, t)
    return Buffer.from(await z.generateAsync({ type: 'nodebuffer' }))
  }
  function tree(dir: string): Record<string, string> {
    const out: Record<string, string> = {}
    const walk = (d: string, rel: string): void => {
      for (const n of readdirSync(d)) {
        const p = join(d, n), r = rel ? `${rel}/${n}` : n
        if (statSync(p).isDirectory()) walk(p, r); else out[r] = readFileSync(p, 'utf8')
      }
    }
    walk(dir, '')
    return out
  }
  /** 装着的 = 本机适配过的那份(多一个文件);商店的包 = 同版本原版。 */
  const made: string[] = []
  afterAll(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }) })
  function home(installed: Record<string, unknown> = addon()): { dest: string; plugins: string } {
    const h = mkdtempSync(join(tmpdir(), 'store-write-')); made.push(h)
    const plugins = join(h, 'plugins'), dest = join(plugins, FOLDER)
    mkdirSync(dest, { recursive: true })
    writeFileSync(join(dest, 'manifest.json'), JSON.stringify(installed))
    writeFileSync(join(dest, 'main.js'), 'adapted')
    writeFileSync(join(dest, 'adapted-extra.js'), 'only in the adapted copy')
    return { dest, plugins }
  }
  const storeZip = (m: Record<string, unknown> = addon()) => pkg({ 'manifest.json': JSON.stringify(m), 'main.js': 'store original' })
  /** 假的 rebase:记下调用;reinstall 照真的那样把包解进旁边的目录再整目录换。 */
  function fakeRebase(record: 'adapted' | 'yes' | 'no' | 'unknown', fail?: { code: string }) {
    const calls: { record: string[]; reinstall: Array<{ folder: string; addonId: string; version: string; records: unknown }> } = { record: [], reinstall: [] }
    return {
      calls,
      rebase: {
        storeRecord: async (f: string) => { calls.record.push(f); return record },
        storeReinstall: async (r: Parameters<NonNullable<Parameters<typeof writeStorePlugin>[0]['rebase']>['storeReinstall']>[0]) => {
          calls.reinstall.push({ folder: r.folder, addonId: r.addonId, version: r.version, records: r.records })
          if (fail) throw Object.assign(new Error(`rebase ${fail.code}`), fail)
          const dir = join(dirname(join(tmpdir(), 'x')), `fake-${Date.now()}`) // 只为拿到文件数;真实换法在 addonRebase.test.ts
          await r.extract(dir); rmSync(dir, { recursive: true, force: true })
          return { kept: true as const, jobId: '0123456789abcdef', records: { k: 'v' }, adapted: true }
        },
      },
    }
  }
  const keepSpy = () => { const calls: boolean[] = []; return { calls, keepBefore: async (replace: boolean) => { calls.push(replace) } } }

  it.each(['unreadable', 'failed'] as const)('手动更新留底失败 %s → PLUGIN_KEEP_FAILED，安装目录不变', async (why) => {
    const a = home({ id: 'review-boost', version: '1.0.0' })
    const before = tree(a.dest)
    const run = writeStorePlugin({ buf: await storeZip({ id: 'review-boost', version: '1.1.0' }), dest: a.dest, slug: FOLDER, keepBefore: async () => ({ kept: false, why }), rebase: null, isBuiltin: () => false })
    await expect(run).rejects.toThrow(`${PLUGIN_KEEP_FAILED} (${why})`)
    expect(tree(a.dest)).toEqual(before)
  })
  it('按规则无需留版时照常解压', async () => {
    for (const why of ['too-big', 'version', 'exists', 'not-installed', 'same-version'] as const) {
      const a = home({ id: 'review-boost', version: '1.0.0' })
      await writeStorePlugin({ buf: await storeZip({ id: 'review-boost', version: '1.1.0' }), dest: a.dest, slug: FOLDER, keepBefore: async () => ({ kept: false, why }), rebase: null, isBuiltin: () => false })
      expect(tree(a.dest)['main.js']).toBe('store original')
    }
  })
  it('没给 rebase(开关关着 / 沙箱实例)、记录 = no、来的或装着的不是拓展:和以前一字不差(keepBefore(false) + 原地解压,多出来的文件还在)', async () => {
    const cases: Array<{ name: string; rebase: 'none' | 'yes' | 'no'; installed?: Record<string, unknown>; incoming?: Record<string, unknown> }> = [
      { name: 'off', rebase: 'none' },
      { name: 'no record', rebase: 'no' },
      { name: 'plain plugin', rebase: 'yes', installed: { id: 'review-boost', version: '1.0.0' }, incoming: { id: 'review-boost', version: '1.0.0' } },
      { name: 'incoming not an add-on', rebase: 'yes', incoming: { id: 'review-boost', version: '1.0.0' } },
    ]
    for (const c of cases) {
      const a = home(c.installed), b = home(c.installed)
      const buf = await storeZip(c.incoming)
      const k = keepSpy()
      const f = c.rebase === 'none' ? null : fakeRebase(c.rebase)
      const r = await writeStorePlugin({ buf, dest: a.dest, slug: FOLDER, keepBefore: k.keepBefore, rebase: f?.rebase ?? null, isBuiltin: () => false })
      const legacy = await installMarketZip(buf, b.dest, ['manifest.json']) // 今天的那一行
      expect({ name: c.name, r, keep: k.calls, reinstall: f?.calls.reinstall ?? [] }).toEqual({ name: c.name, r: { files: legacy }, keep: [false], reinstall: [] })
      expect(tree(a.dest)).toEqual(tree(b.dest))
      expect(tree(a.dest)['adapted-extra.js']).toBe('only in the adapted copy')
    }
  })
  it('有记录 / 记录读不全 + 同版本(或装着的读不出版本):走留底重装,带上筛过的记录', async () => {
    for (const record of ['adapted', 'yes', 'unknown'] as const) {
      for (const installed of [addon(), { ...addon(), version: undefined }, { ...addon(), version: '1.0' }]) {
        const a = home(installed)
        const k = keepSpy()
        const f = fakeRebase(record)
        const r = await writeStorePlugin({ buf: await storeZip(), dest: a.dest, slug: FOLDER, keepBefore: k.keepBefore, rebase: f.rebase, records: { x: 'y' }, isBuiltin: () => false })
        expect(r).toEqual({ files: 2, kept: { jobId: '0123456789abcdef', records: { k: 'v' }, adapted: true } })
        expect(k.calls).toEqual([]) // 同版本:不进 .plugin-versions(同版本号两份会互相盖)
        expect(f.calls.reinstall).toEqual([{ folder: FOLDER, addonId: FOLDER, version: '1.0.0', records: { x: 'y' } }])
        expect(tree(a.dest)['main.js']).toBe('adapted') // 换法交给 rebase(这里是假的,没动目录)
      }
    }
  })
  it('有记录 + 不同版本(手动更新):照常原地解压、装着的那份进旧版;只有它此刻正是换上的副本(adapted)才换掉版本库里同版本号的那份', async () => {
    for (const record of ['adapted', 'yes', 'unknown'] as const) {
      const a = home()
      const k = keepSpy()
      const f = fakeRebase(record)
      const r = await writeStorePlugin({ buf: await storeZip(addon('1.1.0')), dest: a.dest, slug: FOLDER, keepBefore: k.keepBefore, rebase: f.rebase, isBuiltin: () => false })
      expect({ record, r, keep: k.calls, reinstall: f.calls.reinstall }).toEqual({ record, r: { files: 2 }, keep: [record === 'adapted'], reinstall: [] })
      expect(tree(a.dest)['main.js']).toBe('store original')
    }
  })
  // 12-12 返修 E(R1 P0-1)翻面:以前 unknown 时这三种回落原地解压(本机改过的文件被商店的包盖掉),现在一律不装、报 ADDON_KEEP_FAILED
  it('记录读不全(unknown)而这份走不了留底(不是 market 文件夹 / 摘要认不准 / 换到一半挪回了原样):不回落原地解压 —— 报 ADDON_KEEP_FAILED、keepBefore 没调、目录不动;有记录(yes)时照样报原错', async () => {
    for (const code of ['source', 'digest', 'untouched']) {
      for (const record of ['unknown', 'yes'] as const) {
        const a = home()
        const before = tree(a.dest)
        const k = keepSpy()
        const f = fakeRebase(record, { code })
        const run = writeStorePlugin({ buf: await storeZip(), dest: a.dest, slug: FOLDER, keepBefore: k.keepBefore, rebase: f.rebase, isBuiltin: () => false })
        if (record === 'unknown') await expect(run).rejects.toMatchObject({ message: `${ADDON_KEEP_FAILED}: rebase ${code}`, code })
        else await expect(run).rejects.toThrow(`rebase ${code}`)
        expect({ code, record, keep: k.calls }).toEqual({ code, record, keep: [] })
        expect(tree(a.dest)).toEqual(before)
      }
    }
  })
  it('来的包是内置 id(非 market 编号的文件夹):换之前就拒,目录不动', async () => {
    const h = mkdtempSync(join(tmpdir(), 'store-write-')); made.push(h)
    const dest = join(h, 'plugins', 'flashcards-pro')
    mkdirSync(dest, { recursive: true })
    writeFileSync(join(dest, 'manifest.json'), JSON.stringify(addon('1.0.0', 'core-pkg'))); writeFileSync(join(dest, 'main.js'), 'adapted')
    const f = fakeRebase('yes')
    await expect(writeStorePlugin({ buf: await storeZip(addon('1.0.0', 'core-pkg')), dest, slug: 'flashcards-pro', keepBefore: async () => {}, rebase: f.rebase, isBuiltin: (x) => x === 'core-pkg' })).rejects.toThrow('install: builtin')
    expect(f.calls.reinstall).toEqual([])
    expect(readFileSync(join(dest, 'main.js'), 'utf8')).toBe('adapted')
  })

  // ── B1 收尾(12-11 独立评审的 P2)──
  it('留底槽写不进(slot):记录读不全(unknown)时也不回落原地解压 —— 报错、keepBefore 没调、目录不动', async () => {
    for (const record of ['unknown', 'yes', 'adapted'] as const) {
      const a = home()
      const before = tree(a.dest)
      const k = keepSpy()
      const f = fakeRebase(record, { code: 'slot' })
      await expect(writeStorePlugin({ buf: await storeZip(), dest: a.dest, slug: FOLDER, keepBefore: k.keepBefore, rebase: f.rebase, isBuiltin: () => false })).rejects.toThrow('rebase slot')
      expect({ record, keep: k.calls, reinstall: f.calls.reinstall.length }).toEqual({ record, keep: [], reinstall: 1 })
      expect(tree(a.dest)).toEqual(before)
    }
  })
  it('版本号比不了(1.0.0.1 这类):按「不知道」走留底重装,不按字面判成不同版本后原地盖(同版本 / 字面不同都一样)', async () => {
    for (const record of ['adapted', 'yes', 'unknown'] as const) {
      for (const [installed, incoming] of [['1.0.0.1', '1.0.0.1'], ['1.0.0.1', '1.0.0.2'], ['1.0.0', '1.0.0.2']]) {
        const a = home(addon(installed))
        const k = keepSpy()
        const f = fakeRebase(record)
        const r = await writeStorePlugin({ buf: await storeZip(addon(incoming)), dest: a.dest, slug: FOLDER, keepBefore: k.keepBefore, rebase: f.rebase, isBuiltin: () => false })
        expect({ record, installed, incoming, kept: !!r.kept, keep: k.calls, reinstall: f.calls.reinstall.map((x) => x.version) }).toEqual({ record, installed, incoming, kept: true, keep: [], reinstall: [incoming] })
        expect(tree(a.dest)['adapted-extra.js']).toBe('only in the adapted copy') // 没被原地解压盖过(换法交给 rebase)
      }
    }
  })
  it('keepBefore 拿到的版本 = 比过的包内清单版本(不是商店目录里的);没比过(开关关着 / 不是拓展)不给,调用方照旧用目录里的', async () => {
    const seen: Array<[boolean, string | undefined]> = []
    const keepBefore = async (replace: boolean, incoming?: string) => { seen.push([replace, incoming]) }
    // 比过:不同版本(手动更新)。记录读不全时留底走不了不再回落原地解压(R1 P0-1),keepBefore 不调
    await writeStorePlugin({ buf: await storeZip(addon('v1.1.0')), dest: home().dest, slug: FOLDER, keepBefore, rebase: fakeRebase('adapted').rebase, isBuiltin: () => false })
    await expect(writeStorePlugin({ buf: await storeZip(), dest: home().dest, slug: FOLDER, keepBefore, rebase: fakeRebase('unknown', { code: 'digest' }).rebase, isBuiltin: () => false })).rejects.toThrow(ADDON_KEEP_FAILED)
    // 没比过
    await writeStorePlugin({ buf: await storeZip(addon('1.1.0')), dest: home().dest, slug: FOLDER, keepBefore, rebase: null, isBuiltin: () => false })
    await writeStorePlugin({ buf: await storeZip(addon('1.1.0')), dest: home().dest, slug: FOLDER, keepBefore, rebase: fakeRebase('no').rebase, isBuiltin: () => false })
    expect(seen).toEqual([[true, '1.1.0'], [false, undefined], [false, undefined]])
    // main.ts 的那一行:给了用给的,没给用商店目录里的
    const calls: unknown[][] = []
    const kb = storeKeepBefore(async (...a: unknown[]) => { calls.push(a) }, 'amadeus-plugin', FOLDER, '1.0.0')
    await kb(true, '1.1.0'); await kb(false)
    expect(calls).toEqual([['amadeus-plugin', FOLDER, '1.1.0', true], ['amadeus-plugin', FOLDER, '1.0.0', false]])
  })
})


// 返修 E(12-12,Codex 补评 R1 P1-1):装同 slug 的另一类插件后清「误装的旧副本」:判定(对方类型的清单不存在)和删除包在对方文件夹那把锁里
// (和「让 Tangu 适配」的换上 / 换回、商店重装同一把,addonRebase.ts folderLock)。以前不拿锁:对方正被挪开换新的时读到 ENOENT,
// 等 rm 时新的已经落进来,合法插件被删。负对照写在同一条里:不排队的锁(= 改前)在换到一半时当场判成误装。
describe('removeStaleCrossTypeCopy(R1 P1-1)', () => {
  const fresh = (): string => { const d = mkdtempSync(join(tmpdir(), 'cross-type-')); return d }
  it('对方文件夹正在被换(挪走 → 新的落进来):排在换的后面再判,新换上的合法插件不删;负对照:不排队的锁当场判成误装', async () => {
    for (const queued of [true, false]) {
      const home = fresh()
      try {
        const dir = join(home, 'plugins', 'shared-slug')
        mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'manifest.json'), '{"id":"shared-slug","version":"1.0.0"}')
        const shared = createFolderLock()
        const lock: FolderLock = queued ? shared : (_key, fn) => fn()
        let open: () => void = () => {}
        const gate = new Promise<void>((r) => { open = r })
        let away: () => void = () => {}
        const movedAway = new Promise<void>((r) => { away = r })
        const { rename, rm, mkdir, writeFile } = await import('node:fs/promises')
        const swapping = shared('plugins/shared-slug', async () => {
          await rename(dir, `${dir}.aside`); away(); await gate
          await mkdir(dir); await writeFile(join(dir, 'manifest.json'), '{"id":"shared-slug","version":"2.0.0"}'); await rm(`${dir}.aside`, { recursive: true })
        })
        await movedAway
        const cleanup = removeStaleCrossTypeCopy(home, 'plugin', 'shared-slug', lock)
        if (queued) { open(); await swapping; expect(await cleanup).toBe(false) } else { expect(await cleanup).toBe(true); open(); await swapping }
        if (queued) expect(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).version).toBe('2.0.0')
      } finally { rmSync(home, { recursive: true, force: true }) }
    }
  })
  it('真误装的(对方类型的清单确实不在)照旧删;读到合法清单的、读不出(不是不存在)的不删;非插件类型不碰', async () => {
    const home = fresh()
    try {
      const lock = createFolderLock()
      const engineDir = join(home, 'tangu', 'plugins', 'old-copy')
      mkdirSync(engineDir, { recursive: true }); writeFileSync(join(engineDir, 'index.mjs'), 'stale')
      expect(await removeStaleCrossTypeCopy(home, 'amadeus-plugin', 'old-copy', lock)).toBe(true)
      expect(existsSync(engineDir)).toBe(false)
      const legit = join(home, 'tangu', 'plugins', 'legit')
      mkdirSync(legit, { recursive: true }); writeFileSync(join(legit, 'tangu-plugin.json'), '{"id":"legit"}')
      expect(await removeStaleCrossTypeCopy(home, 'amadeus-plugin', 'legit', lock)).toBe(false)
      expect(existsSync(legit)).toBe(true)
      const odd = join(home, 'plugins', 'odd')
      mkdirSync(join(odd, 'manifest.json'), { recursive: true }) // 读出 EISDIR:不知道,不删
      expect(await removeStaleCrossTypeCopy(home, 'plugin', 'odd', lock)).toBe(false)
      expect(existsSync(odd)).toBe(true)
      expect(await removeStaleCrossTypeCopy(home, 'skill', 'odd', lock)).toBe(false)
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
})

it('serializes create-only installs and leaves an intervening copy untouched', async () => {
  const home = mkdtempSync(join(tmpdir(), 'new-plugin-'))
  const lock = createFolderLock()
  const slug = 'sample'
  const dest = join(home, MARKET_SUBDIR['amadeus-plugin'], slug)
  try {
    const first = lock(dest, async () => {
      await assertNewPluginFolder(home, slug)
      mkdirSync(dest, { recursive: true })
      writeFileSync(join(dest, 'manifest.json'), 'first')
    })
    const second = lock(dest, async () => assertNewPluginFolder(home, slug))
    await first
    await expect(second).rejects.toThrow('already present')
    expect(readFileSync(join(dest, 'manifest.json'), 'utf8')).toBe('first')
    mkdirSync(join(home, MARKET_SUBDIR.plugin, 'other'), { recursive: true })
    await expect(assertNewPluginFolder(home, 'other')).rejects.toThrow('already present')
    await expect(assertNewPluginFolder(home, '../escape')).rejects.toThrow()
  } finally { rmSync(home, { recursive: true, force: true }) }
})
