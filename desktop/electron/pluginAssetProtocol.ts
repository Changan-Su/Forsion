/**
 * 插件读自己包里的文件(2026-12-18,宿主口子 1):`forsion-plugin://<插件 id>/<版本>/<包内相对路径>`,只读。
 *
 * 外置插件今天只有 main.js 在启动时被读进来。文档引擎这类几 MB 的东西要「用到才取」:插件经 ctx.assets.url(rel)
 * 拿到这里的地址,自己 import() / fetch() / FontFace。四条口径(别改回):
 *   1. 分块签名 —— 本期只开给包根 SIGNATURE 能用钉死的公钥(builtinBundles.json 里同 id 的 desktop.signingKey)验过的插件;
 *      只给 SIGNATURE 列出的文件,第一次给某个文件时对照清单里的 sha256 核一次(按 路径 + mtime + size 缓存),不符 404 并记日志。
 *      没有官方签名的插件一律 404。第三方以后放开另议。
 *   2. 资源作用域 —— 只从宿主登记过的该插件安装目录取(listPlugins 下发资产根时登记,见 amadeus/ipc.ts);
 *      相对路径不许越界,realpath 必须等于规范路径(任何一段是符号链接都拒),plugin-data 不在插件目录里、本来就取不到。
 *   3. 同版本 —— URL 里的版本必须等于当前已装 manifest 的版本,否则 404:升级后旧页面拿着旧地址取不到新包的分块,不混版本。
 *   4. 失败回退在渲染端(ctx.assets.url 返回 null);这里只管「给 / 不给」,不给一律 404,不透露原因。
 *
 * 不泛化 xuanProtocol.ts:那条写死一个插件、自有白名单,保持原样。
 * 测试口(只在环境变量下生效,生产路径不认):
 *   FORSION_TEST_PLUGIN_ASSET_KEY   = 额外信任的 ed25519 公钥(SPKI PEM),打包版端到端用自签夹具插件;
 *   FORSION_TEST_PLUGIN_ASSET_TRACE = jsonl 路径,处理器每次请求追加一行(端到端数「启动时零次请求」)。
 */
import { createHash } from 'node:crypto'
import { constants as fsConstants, promises as fs } from 'node:fs'
import path from 'node:path'
import { protocol } from 'electron'
import { readSignedFileList } from './bundleSignature'
import bundlesJson from './builtinBundles.json'
import { normalizeAssetPath } from '../shared/pluginAssetPath'
import { safeEntryPath } from '../shared/marketPackage'

export const PLUGIN_ASSET_SCHEME = 'forsion-plugin'
export const TEST_KEY_ENV = 'FORSION_TEST_PLUGIN_ASSET_KEY'
export const TEST_TRACE_ENV = 'FORSION_TEST_PLUGIN_ASSET_TRACE'

const MIME: Record<string, string> = {
  js: 'text/javascript', mjs: 'text/javascript', cjs: 'text/javascript',
  wasm: 'application/wasm', // 流式编译(WebAssembly.instantiateStreaming)只认这个
  css: 'text/css', json: 'application/json', map: 'application/json', txt: 'text/plain; charset=utf-8',
  woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  svg: 'image/svg+xml', ico: 'image/x-icon',
}
export const mimeOf = (rel: string): string => MIME[rel.slice(rel.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream'

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/
export { normalizeAssetPath }

interface BundleEntry { id: string; desktop?: { signingKey?: string } }

/** 测试公钥只认这一族夹具 id(且不在随包清单里):设了环境变量也碰不到任何真实插件。 */
export const TEST_FIXTURE_ID = /^asset-fixture(-[a-z0-9]+)*$/

/** 该 id 信任的公钥:随包清单里钉死的同 id signingKey;夹具 id 另认测试公钥(只在 TEST_KEY_ENV 设了时)。 */
export function trustedKeysFor(id: string, env: NodeJS.ProcessEnv = process.env, bundles: readonly BundleEntry[] = bundlesJson as BundleEntry[]): string[] {
  const entry = bundles.find((b) => b.id === id)
  if (entry) return entry.desktop?.signingKey ? [entry.desktop.signingKey] : []
  const test = env[TEST_KEY_ENV]?.trim()
  if (test && TEST_FIXTURE_ID.test(id)) return [test + '\n']
  return []
}

export interface SignedList { files: Record<string, string> }

const listCache = new Map<string, { stamp: string; key: string; list: SignedList | null }>()
const hashCache = new Map<string, { stamp: string; sha: string }>()

const stampOf = (s: { mtimeMs: number; size: number; ino?: number }) => `${s.mtimeMs}:${s.size}:${s.ino ?? 0}`

/** 包根 SIGNATURE 用信任的公钥验过 → 签名清单;没有 / 验不过 → null。只验签名,不在这里逐个哈希文件(那留到第一次取某个文件时)。
 *  按 SIGNATURE 的 mtime + size + inode 缓存。 */
export async function signedListFor(dir: string, keys: readonly string[]): Promise<SignedList | null> {
  if (!keys.length) return null
  let stamp: string
  try {
    const st = await fs.lstat(path.join(dir, 'SIGNATURE'))
    if (!st.isFile()) return null
    stamp = stampOf(st)
  } catch {
    return null
  }
  const keyId = keys.join('|')
  const hit = listCache.get(dir)
  if (hit && hit.stamp === stamp && hit.key === keyId) return hit.list
  let list: SignedList | null = null
  for (const key of keys) {
    const v = await readSignedFileList(dir, key)
    if (v.ok) { list = { files: v.digests }; break }
  }
  listCache.set(dir, { stamp, key: keyId, list })
  return list
}

/** 渲染端要的资产根:id 有信任公钥且 SIGNATURE 验过才给;base 带当前 manifest 版本,files = 清单里能取的相对路径。 */
export async function pluginAssetInfo(id: string, version: string, dir: string, env: NodeJS.ProcessEnv = process.env):
  Promise<{ base: string; files: string[] } | null> {
  if (!ID.test(id) || !version) return null
  const list = await signedListFor(dir, trustedKeysFor(id, env))
  if (!list?.files['manifest.json']) return null
  const files = Object.keys(list.files).filter((rel) => normalizeAssetPath(rel) === rel)
  return { base: `${PLUGIN_ASSET_SCHEME}://${id}/${encodeURIComponent(version)}/`, files }
}

/** 宿主登记的插件安装目录(正式 listPlugins 下发资产根时整表替换)。没登记的 id 一律 404:协议不自己去扫插件目录;
 *  卸载 / 换目录 / 被门禁拦下后下一轮清单里没有它,旧根随之作废。 */
let roots = new Map<string, string>()
export function setPluginAssetRoots(next: ReadonlyMap<string, string>): void { roots = new Map(next) }

/**
 * 装载时 manifest main 的越界校验(以前只在本地 zip 安装时校)。口径同手机 mobileRelOf:缺省 main.js;规范化后的相对路径
 * (`./main.js` 照收),绝对路径 / 越出包根 → 拒;再核 realpath 不出插件目录(指向外面的符号链接拒)。
 * 返回要读的真实路径;拒绝时抛 `PLUGIN_MAIN_OUTSIDE`(调用方当整个插件拒载并记一行);文件不存在照原样抛 ENOENT。
 */
export const PLUGIN_MAIN_OUTSIDE = 'plugin main is outside the plugin folder'
export async function resolvePluginMain(pdir: string, main: unknown): Promise<string> {
  const rel = main === undefined || main === null || main === '' ? 'main.js' : typeof main === 'string' ? safeEntryPath(main, '') : null
  if (!rel) throw new Error(PLUGIN_MAIN_OUTSIDE)
  const real = await fs.realpath(path.join(pdir, ...rel.split('/')))
  const root = await fs.realpath(pdir)
  if (!real.startsWith(root + path.sep)) throw new Error(PLUGIN_MAIN_OUTSIDE)
  return real
}

export interface AssetResponse { status: number; body?: Uint8Array; type?: string }

const notFound = (): AssetResponse => ({ status: 404 })

/** 协议的核心(无 electron 依赖,单测直接调)。 */
export async function servePluginAsset(rawUrl: string, method = 'GET', env: NodeJS.ProcessEnv = process.env,
  dirFor: (id: string) => string | undefined = (id) => roots.get(id)): Promise<AssetResponse> {
  if (method !== 'GET') return { status: 405 }
  let url: URL
  try { url = new URL(rawUrl) } catch { return notFound() }
  if (url.protocol !== `${PLUGIN_ASSET_SCHEME}:` || url.search || url.hash) return notFound()
  const id = url.hostname
  const [, rawVersion, ...rawParts] = url.pathname.split('/')
  let version: string
  let rel: string | null
  try {
    version = decodeURIComponent(rawVersion ?? '')
    rel = normalizeAssetPath(rawParts.map((p) => decodeURIComponent(p)).join('/'))
  } catch { return notFound() }
  if (!ID.test(id) || !version || !rel) return notFound()
  const dir = dirFor(id)
  if (!dir) return notFound()
  try {
    const list = await signedListFor(dir, trustedKeysFor(id, env))
    const expected = list?.files[rel]
    if (!list || !expected) return notFound()
    // 「同版本」比的是签过名的 manifest:先核 manifest.json 的哈希再读版本,否则改一下没签名的 manifest 就能骗过
    const manifestBytes = await fs.readFile(path.join(dir, 'manifest.json'))
    if (createHash('sha256').update(manifestBytes).digest('hex') !== list.files['manifest.json']) return notFound()
    const manifest = JSON.parse(manifestBytes.toString('utf8')) as { id?: unknown; version?: unknown }
    if (manifest.id !== id || String(manifest.version ?? '') !== version) return notFound()
    const realRoot = await fs.realpath(dir)
    const file = path.join(realRoot, ...rel.split('/'))
    // 规范路径与 realpath 不等 = 某一段是符号链接(或大小写 / 越界花样),一律拒
    if ((await fs.realpath(file)) !== file) return notFound()
    const fh = await fs.open(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
    let body: Buffer
    let stamp: string
    try {
      const st = await fh.stat()
      if (!st.isFile()) return notFound()
      stamp = stampOf(st)
      body = await fh.readFile()
    } finally { await fh.close() }
    const cached = hashCache.get(file)
    if (!cached || cached.stamp !== stamp || cached.sha !== expected) {
      const sha = createHash('sha256').update(body).digest('hex')
      if (sha !== expected) {
        hashCache.delete(file)
        console.warn(`[plugin-asset] ${id}/${rel} does not match its signed hash; refused`)
        return notFound()
      }
      hashCache.set(file, { stamp, sha })
    }
    return { status: 200, body: new Uint8Array(body.buffer, body.byteOffset, body.byteLength), type: mimeOf(rel) }
  } catch {
    return notFound()
  }
}

async function trace(rawUrl: string, r: AssetResponse): Promise<void> {
  const out = process.env[TEST_TRACE_ENV]
  if (!out) return
  let id = '', rel = ''
  try { const u = new URL(rawUrl); id = u.hostname; rel = u.pathname.split('/').slice(2).join('/') } catch { /* 记原样 */ }
  await fs.appendFile(out, JSON.stringify({ at: Date.now(), id, rel, status: r.status, bytes: r.body?.byteLength ?? 0 }) + '\n').catch(() => {})
}

/** 挂协议处理器(app ready 之后;scheme 特权在 amadeus/assetProtocol.ts registerAssetSchemes 里一起登记)。 */
export function registerPluginAssetProtocol(): void {
  protocol.handle(PLUGIN_ASSET_SCHEME, async (request) => {
    const r = await servePluginAsset(request.url, request.method)
    await trace(request.url, r)
    if (r.status !== 200 || !r.body) return new Response(null, { status: r.status })
    // 只读:不带可写能力,不允许跨源以外的任何东西;nosniff 防把清单里的文件当成别的类型执行
    return new Response(r.body as unknown as BodyInit, { status: 200, headers: {
      'Content-Type': r.type!, 'Content-Length': String(r.body.byteLength),
      'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache',
    } })
  })
}
