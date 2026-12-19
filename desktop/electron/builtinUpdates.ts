/**
 * 内置捆绑包的 npm 更新通道(2026-09-25,首例 Computer Use):在跑的桌面后台问 npm 有没有更新的版本,有就下载、
 * 校验、解到 `<pluginsRoot>/.pending/<随包目录名>/`,**下次启动**由 seedBuiltinBundles 换上。
 *
 * 为什么不当场换:引擎只在启动时扫一次 bundle 根,在跑的引擎与 helper 还拿着旧文件;播种是启动期唯一写点,
 * 版本比较 / 原子替换 / 永不降级 / 标「内置」都在那里。更新器只负责把字节安全地放进暂存区。
 *
 * 写暂存区前的闸(缺一不写):
 *  · registry 只用调用方给的官方 + npmmirror,不读任何覆盖 env;tarball 地址按 registry 规范路径自己拼,不跟 packument 里的 URL;
 *  · tarball 必须对上 packument 的 sha512 integrity(没有 sha512 就不装,不退到 sha1);
 *  · 包内 manifest 的 id 必须等于随包那份、version 必须等于 latest(坏发布不能覆盖别的插件目录);
 *  · gatePluginManifest(apiVersion / minAppVersion):插件更新不能把宿主带崩,宿主太旧就等宿主升级;
 *  · 清单声明了签名的(desktop 主进程半身 / signingKey 只验签):包内 SIGNATURE 用钉住的公钥整包验过(verifyBuiltinBytes);
 *  · 解包:minitar 拒 symlink / 硬链接,safeJoin 防穿越,条目数与解压总量封顶。
 */
import type { CorePluginUpdate } from '../shared/corePlugins'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { cmpVersion, gatePluginManifest } from '@amadeus-shared/ipc'
import { installedDirFor, pendingDirFor, readManifest, verifyBuiltinBytes, withPendingLock, type BuiltinSource, type BundleManifest } from './builtinPlugins'
import { validateXuanArchive } from '../shared/xuanArchive'
import { downloadZip, GZIP_MAGIC } from './marketInstall'
import { stripTopDir, untar } from './minitar'
import { RELEASE_VERSION, resolveLatest, type RegistryFetch } from '../shared/npmRegistry'

export { NPM_MIRROR, NPM_OFFICIAL, registryOrder, resolveLatest, tarballUrl, type RegistryFetch } from '../shared/npmRegistry'
const MAX_ENTRIES = 5000
const MAX_UNPACK = 500 * 1024 * 1024

/** 小洛书有界面和引擎两半,外层 manifest 对上不等于两半都在:缺入口、引擎半身 id / 版本不符,
 *  或引擎插件 API 和本机随包那份不同(引擎启动时才判,那时旧副本已被换掉)→ 不暂存。 */
export async function validateLuoshuArchive(files: ReadonlyMap<string, Uint8Array>, version: string, bundledDir: string): Promise<void> {
  const text = (rel: string): string => new TextDecoder('utf-8', { fatal: true }).decode(files.get(rel))
  for (const rel of ['main.js', 'spaces/luoshu/space.json', 'tangu-plugins/luoshu/index.mjs', 'tangu-plugins/luoshu/store.mjs']) {
    if (!files.get(rel)?.byteLength) throw new Error('Incomplete Luoshu package: ' + rel)
  }
  const engine = JSON.parse(text('tangu-plugins/luoshu/tangu-plugin.json')) as Record<string, unknown>
  const bundled = JSON.parse(await fs.readFile(path.join(bundledDir, 'tangu-plugins/luoshu/tangu-plugin.json'), 'utf8')) as Record<string, unknown>
  if (engine.id !== bundled.id || engine.version !== version || engine.entry !== 'index.mjs' || engine.apiVersion !== bundled.apiVersion) {
    throw new Error(`Luoshu engine half ${String(engine.id)}@${String(engine.version)} (api ${String(engine.apiVersion)}) does not match ${String(bundled.id)}@${version} (api ${String(bundled.apiVersion)})`)
  }
}

/** 落盘防穿越:rel 归一后必须仍在 root 之内(同引擎 npmInstall.safeJoin)。 */
export function safeJoin(root: string, rel: string): string {
  const out = path.join(root, rel.replace(/\\/g, '/').replace(/^\/+/, ''))
  const back = path.relative(root, out)
  if (!back || back.startsWith('..') || path.isAbsolute(back)) throw new Error(`unsafe path in package: ${rel}`)
  return out
}

/** 写盘前整体核一遍归档路径:同一落点出现两次(重复条目 / `a//b` 与 `a/b` / 大小写不同,Windows 与默认 macOS 卷上是同一个文件)
 *  会让「门禁看的 manifest」和「最后落盘的那份」不是同一份;带 `:` 的段在 Windows 上是 NTFS 命名数据流,目录遍历和摘要都看不见。
 *  一律整包拒。 */
export function checkArchivePaths(paths: readonly string[]): void {
  const seen = new Set<string>()
  for (const rel of paths) {
    const norm = path.posix.normalize(rel.replace(/\\/g, '/').replace(/^\/+/, ''))
    if (norm.split('/').some((seg) => seg.includes(':'))) throw new Error(`unsafe path in package: ${rel}`)
    const key = norm.toLowerCase()
    if (seen.has(key)) throw new Error(`duplicate path in package: ${rel}`)
    seen.add(key)
  }
}

/** 本进程里验过「宿主不兼容」的版本:别每 6 小时重下一遍。跨进程不记,下次启动最多再下一次。 */
const incompatible = new Set<string>()

export interface BuiltinUpdateOpts {
  pluginsRoot: string
  /** 当前平台的内置包(builtinBundleSources,已按 platforms 过滤);随包 manifest 是「这个包该是哪个 id」的锚。 */
  sources: readonly BuiltinSource[]
  appVersion: string
  registries: string[]
  fetch: RegistryFetch
  log?: (m: string) => void
  onStatus?: (status: CorePluginUpdate) => void
}


/** 查一遍各内置包;有更新的下载进暂存区。返回暂存了的 `id@version`。逐包吞错,只进 log。 */
export async function checkBuiltinUpdates(o: BuiltinUpdateOpts): Promise<string[]> {
  const log = o.log ?? ((m: string) => console.log(m))
  const staged: string[] = []
  for (const source of o.sources) {
    const { pkg, dir: src } = source
    let status: CorePluginUpdate = { id: source.id, packageName: pkg, phase: 'checking' }
    const report = (patch: Partial<CorePluginUpdate>): void => {
      status = { ...status, ...patch }
      o.onStatus?.({ ...status })
    }
    report({})
    try {
      const bundled = await readManifest(src)
      if (!bundled) {
        log(`[builtin-updates] ${pkg} 随包来源缺失,跳过:${src}`)
        report({ phase: 'error', error: 'bundled source missing' })
        continue
      }
      const pendingPath = pendingDirFor(o.pluginsRoot, src)
      const installedDir = await installedDirFor(o.pluginsRoot, bundled.id)
      // 带主进程半身的包:已装 / 暂存那份验不过签名就不算「已经有的版本」(播种会把它换掉,装载器也不载它),
      // 否则一份改了版本号的假副本会让更新器永远以为已是最新。只验签的包(signingKey)只核暂存那份(播种只拒进场的字节,
      // 已装副本照常按版本比较;这里也照常把它当基线,不然播种不换、这里每次启动都重下)。
      const counted = async (m: BundleManifest | null, dir: string, incoming: boolean): Promise<BundleManifest | null> => {
        if (!m || m.id !== bundled.id) return null
        if (!incoming && !source.desktop) return m
        const v = await verifyBuiltinBytes(source, dir, incoming)
        return !v || v.ok ? m : null
      }
      const installed = installedDir ? await counted(await readManifest(installedDir), installedDir, false) : null
      const pending = await counted(await readManifest(pendingPath), pendingPath, true)
      report({ installedVersion: installed?.version ?? bundled.version, pendingVersion: pending?.version })
      const have = [bundled, installed, pending]
        .filter((m): m is BundleManifest => !!m)
        .reduce((v, m) => (cmpVersion(m.version, v) > 0 ? m.version : v), '0.0.0')
      const latest = await resolveLatest(pkg, o.registries, o.fetch)
      if (!latest) throw new Error('no latest dist-tag')
      report({ latestVersion: latest.version })
      if (!RELEASE_VERSION.test(latest.version)) {
        log(`[builtin-updates] ${pkg} latest=${latest.version} 不是正式版,跳过`)
        report({ phase: 'incompatible' })
        continue
      }
      if (cmpVersion(latest.version, have) <= 0) {
        report({ phase: pending && cmpVersion(pending.version, status.installedVersion!) > 0 ? 'staged' : 'current' })
        continue
      }
      if (incompatible.has(`${pkg}@${latest.version}`)) { report({ phase: 'incompatible' }); continue }

      report({ phase: 'downloading' })
      const tgz = await downloadZip(latest.tarballs, o.fetch, undefined, GZIP_MAGIC)
      if (`sha512-${createHash('sha512').update(tgz).digest('base64')}` !== latest.integrity) throw new Error('integrity mismatch')
      const entries = stripTopDir(untar(gunzipSync(tgz, { maxOutputLength: MAX_UNPACK })))
      if (entries.length > MAX_ENTRIES) throw new Error(`too many entries (${entries.length})`)
      checkArchivePaths(entries.map((e) => e.path))
      if (pkg === '@forsion/xuan') validateXuanArchive(new Map(entries.map(e => [e.path, e.data])), latest.version)
      if (pkg === '@forsion/luoshu') await validateLuoshuArchive(new Map(entries.map(e => [e.path, e.data])), latest.version, src)
      const raw = entries.find((e) => e.path === 'manifest.json')
      const manifest = raw ? (JSON.parse(raw.data.toString('utf8')) as Record<string, unknown>) : null
      if (manifest?.id !== bundled.id || manifest.version !== latest.version) {
        throw new Error(`manifest ${String(manifest?.id)}@${String(manifest?.version)} is not ${bundled.id}@${latest.version}`)
      }
      const gate = gatePluginManifest(manifest, o.appVersion)
      if (gate) {
        incompatible.add(`${pkg}@${latest.version}`)
        report({ phase: 'incompatible' })
        log(`[builtin-updates] ${bundled.id}@${latest.version} 需要${gate === 'minApp' ? `宿主 ≥ ${String(manifest.minAppVersion)}` : '另一版插件 API'},等 Forsion 升级`)
        continue
      }

      // staging 与暂存区同在 .pending/ 下(点开头,两边加载器都看不见),写完才换位。旧暂存区先整体改名挪开,
      // 绝不原地递归删:删到一半被杀会留下「manifest 还在、文件缺了」的半截目录,下次启动会被当成完整更新换上。
      const staging = path.join(path.dirname(pendingPath), `.${path.basename(pendingPath)}.staging-${process.pid}`)
      const retired = `${staging}.old`
      // 写暂存区与播种互斥(builtinPlugins.withPendingLock):首次启动预取超时后,这里可能和播种同时发生。
      await withPendingLock(async () => {
        await fs.rm(staging, { recursive: true, force: true })
        try {
          for (const e of entries) {
            const dest = safeJoin(staging, e.path)
            await fs.mkdir(path.dirname(dest), { recursive: true })
            await fs.writeFile(dest, e.data)
            if (e.mode && process.platform !== 'win32') await fs.chmod(dest, e.mode) // helper 可执行位
          }
          // 声明了签名的包(desktop / signingKey):落暂存区之前就验签,坏发布连暂存区都不进、已有的暂存区原样留着
          // (播种时还会再核一次)。registry 的 sha512 只证明「下的就是 registry 上那份」,证不了是我们发的。
          const v = await verifyBuiltinBytes(source, staging, true)
          if (v && !v.ok) throw new Error(`signature: ${v.reason}`)
          await fs.rm(retired, { recursive: true, force: true })
          await fs.rename(pendingPath, retired).catch((err: NodeJS.ErrnoException) => {
            if (err.code !== 'ENOENT') throw err
          })
          await fs.rename(staging, pendingPath)
        } finally {
          await fs.rm(staging, { recursive: true, force: true })
          await fs.rm(retired, { recursive: true, force: true })
        }
      })
      staged.push(`${bundled.id}@${latest.version}`)
      report({ phase: 'staged', pendingVersion: latest.version })
      log(`[builtin-updates] ${bundled.id} ${have} → ${latest.version} 已下载,下次启动生效`)
    } catch (e) {
      report({ phase: 'error', error: (e as Error)?.message || String(e) })
      log(`[builtin-updates] ${pkg} 检查更新失败(忽略,下次再试):${(e as Error)?.message || e}`)
    }
  }
  return staged
}
