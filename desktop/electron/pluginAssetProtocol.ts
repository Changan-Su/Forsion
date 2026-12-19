/**
 * 插件读自己包里的文件(2026-12-18,宿主口子 1):`forsion-plugin://<插件 id>/<版本>/assets/<…>`,只读。
 *
 * 外置插件今天只有 main.js 在启动时被读进来。文档引擎这类几 MB 的东西要「用到才取」:插件经 ctx.assets.url(rel)
 * 拿到这里的地址,自己 import() / fetch() / FontFace。四条口径(别改回):
 *   1. 分块签名 —— 只开给包根 SIGNATURE 能用钉死的公钥验过的插件。钉公钥的来源两张表取并集:builtinBundles.json 里同 id 的
 *      desktop.signingKey 或 signingKey(只验签),以及 pinnedPluginKeys.json(2026-12-19:插件 id → 官方公钥;这张表只决定资产协议信不信这个签名,
 *      不播种、不装、不改默认打开方式,除本文件外谁都不许读它);
 *      只给 SIGNATURE 列出、且在 assets/ 之下的文件。每次送出前对「这次读到的字节」算 sha256 对清单,不符 404 并记日志;
 *      SIGNATURE 的验签结果按它的字节 sha256 缓存(不按 mtime / size)。没有官方签名的插件一律 404。
 *      没有任何「环境变量让宿主多信一把公钥」的口:端到端台架改的是它自己那份应用副本里的钉公钥表。
 *      启动必验 / 延后验(2026-12-19,只用于没有主进程半身、经本协议取资产的包):下发资产根时只核 manifest 与入口 ——
 *      用 listPlugins 这一轮实际读到、交给渲染层的那两份字节对签名清单的摘要,不另读;入口必须签在清单里、不许在 assets/ 下,
 *      对不上就不给资产根(记一行原因)。assets/ 下的文件启动时不读,送出时才核。带主进程半身的包另走 verifyBundleSignature 全量。
 *   2. 资源作用域 —— 只从宿主登记过的该插件安装目录取(正式 listPlugins 下发资产根时登记,见 amadeus/ipc.ts);
 *      URL 里的 id 是运行 id(商店装的是 market-<UUID>),登记时与「签过名的 manifest 里的包 id」、安装目录绑在一起:
 *      路由用运行 id,查钉公钥 / 核 manifest 用包 id;
 *      只给 assets/ 之下(manifest、SIGNATURE、main.js、主进程半身都取不到);相对路径不许越界,realpath 必须等于规范路径
 *      (任何一段是符号链接都拒),打开前 lstat 必须是普通文件,带 O_NOFOLLOW;各类文件有字节上限。
 *   3. 同版本 —— URL 里的版本必须等于签过名的 manifest.json 里的版本(字符串),否则 404:升级后旧地址取不到新包。
 *   入口本身能不能交给渲染层另由 verifyDeclaredEntry 判(2026-12-19,只管随包清单声明了签名的包,同一套 signedListFor / checkManifest)。
 *   4. 失败回退在渲染端(ctx.assets.url 返回 null);这里只管「给 / 不给」,不给一律 404,不透露原因。
 *
 * 不泛化 xuanProtocol.ts:那条写死一个插件、自有白名单,保持原样。
 * 测试口只有一个布尔开关 FORSION_TEST_PLUGIN_ASSET_TRACE=1:往 userData 下固定文件名追加请求记录(端到端数「启动时零次请求」),
 * 不接受外部给的路径;文件已存在且不是普通文件就不写。
 */
import { createHash } from 'node:crypto'
import { constants as fsConstants, promises as fs } from 'node:fs'
import path from 'node:path'
import { app, protocol } from 'electron'
import bundlesJson from './builtinBundles.json'
import pinnedKeysJson from './pinnedPluginKeys.json'
import { checkSignedFileList, isDeferredFile } from './bundleSignature'
import { isAssetVersion, normalizeAssetPath } from '../shared/pluginAssetPath'
import { safeEntryPath } from '../shared/marketPackage'

export const PLUGIN_ASSET_SCHEME = 'forsion-plugin'
export const TEST_TRACE_ENV = 'FORSION_TEST_PLUGIN_ASSET_TRACE'
export const TRACE_FILE = 'plugin-asset-trace.jsonl'

/** 字节上限:资产 64 MB;SIGNATURE / manifest.json 1 MB。 */
export const MAX_ASSET_BYTES = 64 * 1024 * 1024
export const MAX_META_BYTES = 1024 * 1024

const MIME: Record<string, string> = {
  js: 'text/javascript', mjs: 'text/javascript', cjs: 'text/javascript',
  wasm: 'application/wasm', // 流式编译(WebAssembly.instantiateStreaming)只认这个
  css: 'text/css', json: 'application/json', map: 'application/json', txt: 'text/plain; charset=utf-8',
  woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  svg: 'image/svg+xml', ico: 'image/x-icon',
}
/** 按文件名(basename)的真实扩展名查自有键;没有扩展名 / 不认识 → octet-stream。 */
export const mimeOf = (rel: string): string => {
  const base = rel.slice(rel.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return 'application/octet-stream'
  const ext = base.slice(dot + 1).toLowerCase()
  return Object.prototype.hasOwnProperty.call(MIME, ext) ? MIME[ext] : 'application/octet-stream'
}

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/
export { normalizeAssetPath }

interface BundleEntry { id: string; desktop?: { signingKey?: string }; signingKey?: string }
interface PinnedKey { id: string; signingKey: string }

/** 该 id 信任的公钥:随包清单里钉死的同 id signingKey(desktop.signingKey / 只验签的 signingKey)∪ 钉公钥表(pinnedPluginKeys.json)里同 id 的公钥,去重。 */
export function trustedKeysFor(id: string, bundles: readonly BundleEntry[] = bundlesJson as BundleEntry[],
  pinned: readonly PinnedKey[] = pinnedKeysJson as PinnedKey[]): string[] {
  const b = bundles.find((x) => x.id === id)
  const keys = [b?.desktop?.signingKey, b?.signingKey, ...pinned.filter((p) => p.id === id).map((p) => p.signingKey)]
  return [...new Set(keys.filter((k): k is string => typeof k === 'string' && !!k))]
}

const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')

/** 读一个普通文件:lstat 必须是普通文件且不超上限(挡命名管道 / 设备 / 符号链接),O_NOFOLLOW 打开后再核一次。不合格 → null。 */
export async function readRegularFile(file: string, max: number): Promise<Buffer | null> {
  const st = await fs.lstat(file).catch(() => null)
  if (!st?.isFile() || st.size > max) return null
  const fh = await fs.open(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0)).catch(() => null)
  if (!fh) return null
  try {
    const fst = await fh.stat()
    if (!fst.isFile() || fst.size > max) return null
    const body = await fh.readFile()
    return body.byteLength > max ? null : body
  } finally { await fh.close() }
}

export interface SignedList { files: Record<string, string> }

/** 验签结果按「SIGNATURE 字节的 sha256 + 公钥」缓存:字节变了一定重验,和 mtime / size 无关。 */
const verdictCache = new Map<string, SignedList | null>()

/** 包根 SIGNATURE 用信任的公钥验过 → 签名清单;没有 / 验不过 → null。只验签名,不在这里哈希别的文件。 */
export async function signedListFor(dir: string, keys: readonly string[]): Promise<SignedList | null> {
  if (!keys.length) return null
  const raw = await readRegularFile(path.join(dir, 'SIGNATURE'), MAX_META_BYTES)
  if (!raw) return null
  const cacheKey = `${sha256(raw)}|${keys.join('|')}`
  if (verdictCache.has(cacheKey)) return verdictCache.get(cacheKey)!
  let list: SignedList | null = null
  for (const key of keys) {
    const v = checkSignedFileList(raw.toString('utf8'), key)
    if (v.ok) { list = { files: v.digests }; break }
  }
  if (verdictCache.size > 256) verdictCache.clear()
  verdictCache.set(cacheKey, list)
  return list
}

/** manifest 字节对上签名清单、id 相符、版本是合规字符串 → 版本与 main;否则 null。生成资产根和服务请求走同一个判定。 */
function checkManifest(bytes: Buffer, list: SignedList, id: string): { version: string; mainRel: string | null } | null {
  if (bytes.byteLength > MAX_META_BYTES || !list.files['manifest.json'] || sha256(bytes) !== list.files['manifest.json']) return null
  let m: { id?: unknown; version?: unknown; main?: unknown }
  try { m = JSON.parse(bytes.toString('utf8')) } catch { return null }
  if (!m || typeof m !== 'object' || m.id !== id || !isAssetVersion(m.version)) return null
  const mainRel = m.main === undefined || m.main === null || m.main === '' ? 'main.js' : typeof m.main === 'string' ? safeEntryPath(m.main, '') : null
  return { version: m.version, mainRel }
}

/** 能经协议给出去的已签文件:assets/ 之下、路径合规、不是入口(= bundleSignature.ts 的延后验那一类,去掉入口)。 */
const servable = (list: SignedList, mainRel: string | null) =>
  Object.keys(list.files).filter((rel) => isDeferredFile(rel) && rel !== mainRel)

/** manifest 原字节里自称的包 id(还没核签名;只用来查该信哪把公钥,随后 checkManifest 用同一份字节核摘要和 id)。 */
function claimedId(bytes: Buffer): string | null {
  try {
    const m = JSON.parse(bytes.toString('utf8')) as { id?: unknown }
    return typeof m?.id === 'string' && ID.test(m.id) ? m.id : null
  } catch { return null }
}

export interface PluginAssetInfo { base: string; files: string[]; signedId: string }

/**
 * 渲染端要的资产根。runtimeId = 宿主给这个插件的运行 id(URL 里用它;商店装的是 market-<UUID>);
 * manifestBytes / entryBytes = listPlugins 这一轮读到、要交给渲染层的 manifest.json 与入口原字节(入口没读到给 null)。
 * 用这两份字节核签名清单里的摘要:包 id(查钉公钥用)取自签过名的 manifest;入口必须签在清单里、不在 assets/ 下、字节一致;
 * 有可给的资产才下发。base 带签过名的版本,files = 能取的相对路径。不给时,钉了公钥的包记一行原因(没钉的第三方不记)。
 */
export async function pluginAssetInfo(runtimeId: string, dir: string, manifestBytes: Buffer, entryBytes: Uint8Array | null,
  keysFor: (id: string) => string[] = (id) => trustedKeysFor(id),
  log: (m: string) => void = (m) => console.warn(m)): Promise<PluginAssetInfo | null> {
  if (!ID.test(runtimeId)) return null
  const signedId = claimedId(manifestBytes)
  if (!signedId) return null
  const keys = keysFor(signedId)
  if (!keys.length) return null
  const refuse = (why: string): null => { log(`[plugin-asset] ${runtimeId} (${signedId}): no asset root, ${why}`); return null }
  const list = await signedListFor(dir, keys)
  if (!list) return refuse('SIGNATURE missing or not signed by the pinned key')
  const m = checkManifest(manifestBytes, list, signedId)
  if (!m) return refuse('manifest.json does not match its signed hash / id / version')
  // 先查入口合法(签在清单里、不在 assets/ 下),再看有没有可给的资产
  if (!m.mainRel || !list.files[m.mainRel]) return refuse('entry is not covered by SIGNATURE')
  if (isDeferredFile(m.mainRel)) return refuse(`entry ${m.mainRel} is under assets/`)
  const files = servable(list, m.mainRel)
  if (!files.length) return null
  if (!entryBytes || sha256(entryBytes) !== list.files[m.mainRel]) return refuse(`entry ${m.mainRel} does not match its signed hash`)
  return { base: `${PLUGIN_ASSET_SCHEME}://${runtimeId}/${encodeURIComponent(m.version)}/`, files, signedId }
}

/** 随包清单(builtinBundles.json)里给这个包 id 声明的签名公钥:desktop.signingKey 或只验签的 signingKey;没声明 = []。
 *  只看随包清单,不看钉公钥表(那张表只管资产协议信不信签名,见文件头)。 */
export function declaredKeysFor(id: string, bundles: readonly BundleEntry[] = bundlesJson as BundleEntry[]): string[] {
  const b = bundles.find((x) => x.id === id)
  const keys = [b?.desktop?.signingKey, b?.signingKey]
  return [...new Set(keys.filter((k): k is string => typeof k === 'string' && !!k))]
}

export type EntryTrust = { declared: false } | { declared: true; id: string; ok: true } | { declared: true; id: string; ok: false; reason: string }

/**
 * 入口加载时验签(2026-12-19):随包清单声明了签名的包,listPlugins 把入口交给渲染层执行之前,用这一轮实际读到的
 * manifest.json 与入口原字节对签名清单的摘要(SIGNATURE 验签结果按字节缓存,见 signedListFor)。不另读文件。
 * 哪些目录要验:运行 id(普通目录 = 包 id,manifest 没写 id 时取目录名)、manifest 自称的包 id(商店 market-<UUID> 那份)、
 * 物理目录名,以及它们的小写形式,任何一个是声明了签名的包 id 就要验,而且每个都要过 —— 删掉 / 改掉官方目录里 manifest 的 id、
 * 改大小写都躲不开(checkManifest 要签过名的 manifest 的 id 逐字等于声明的 id)。
 * 躲不开的边界:商店 market-<UUID> 目录没有宿主侧的安装记录,manifest 的 id 被改成别的包,就只能按那个包判(见 PR 说明)。
 * 没签名的同 id 副本(开发者 install.sh / 商店里的未签包)一律拒载:能改 main.js 的人也能删 SIGNATURE,放行未签副本 = 这道闸没用。
 * 开发者改这几个包走开发态来源(先扫、遮蔽安装版,不经这里)。
 * 只核 manifest 与入口:assets/ 之下的分块由资产协议送出时核,其余已签文件(README 之类)不在这里读。
 */
export async function verifyDeclaredEntry(runtimeId: string, dir: string, manifestBytes: Buffer, entryBytes: Uint8Array | null,
  keysFor: (id: string) => string[] = (id) => declaredKeysFor(id)): Promise<EntryTrust> {
  let rawId: unknown
  try { rawId = (JSON.parse(manifestBytes.toString('utf8')) as { id?: unknown } | null)?.id } catch { /* 解析不了:只按运行 id 判 */ }
  const names = [runtimeId, path.basename(dir), ...(typeof rawId === 'string' ? [rawId] : [])]
  const ids = [...new Set(names.flatMap((n) => [n, n.toLowerCase()]))].filter((id) => keysFor(id).length > 0)
  if (!ids.length) return { declared: false }
  for (const id of ids) {
    const refuse = (reason: string): EntryTrust => ({ declared: true, id, ok: false, reason })
    const list = await signedListFor(dir, keysFor(id))
    if (!list) return refuse('SIGNATURE is missing or not signed by the official key')
    const m = checkManifest(manifestBytes, list, id)
    if (!m) return refuse('manifest.json does not match its signed hash / id / version')
    if (!m.mainRel || !list.files[m.mainRel]) return refuse('entry is not covered by SIGNATURE')
    if (!entryBytes) return refuse(`entry ${m.mainRel} could not be read`)
    if (sha256(entryBytes) !== list.files[m.mainRel]) return refuse(`entry ${m.mainRel} does not match its signed hash`)
  }
  return { declared: true, id: ids[0], ok: true }
}

/** 宿主登记的插件安装目录(正式 listPlugins 下发资产根时整表替换)。没登记的 id 一律 404:协议不自己去扫插件目录;
 *  卸载 / 换目录 / 被门禁拦下后下一轮清单里没有它,旧根随之作废。 */
export interface AssetRoot { dir: string; signedId: string }
let roots = new Map<string, AssetRoot>()
/** 运行 id → { 安装目录, 签过名的包 id }。 */
export function setPluginAssetRoots(next: ReadonlyMap<string, AssetRoot>): void { roots = new Map(next) }

/**
 * 装载时 manifest main 的越界校验(以前只在本地 zip 安装时校)。口径同手机 mainRelOf:缺省 main.js;规范化后的相对路径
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
export async function servePluginAsset(rawUrl: string, method = 'GET',
  dirFor: (id: string) => AssetRoot | string | undefined = (id) => roots.get(id),
  keysFor: (id: string) => string[] = (id) => trustedKeysFor(id)): Promise<AssetResponse> {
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
  if (!ID.test(id) || !isAssetVersion(version) || !rel) return notFound()
  const root = dirFor(id)
  if (!root) return notFound()
  // 运行 id 路由;包 id(签过名的 manifest 里的)查公钥、核 manifest。测试直接给目录字符串时两者相同。
  const { dir, signedId } = typeof root === 'string' ? { dir: root, signedId: id } : root
  if (!ID.test(signedId)) return notFound()
  try {
    const list = await signedListFor(dir, keysFor(signedId))
    const expected = list?.files[rel]
    if (!list || !expected) return notFound()
    // 「同版本」比的是签过名的 manifest:先核 manifest.json 的哈希再读版本,否则改一下没签名的 manifest 就能骗过
    const manifestBytes = await readRegularFile(path.join(dir, 'manifest.json'), MAX_META_BYTES)
    const m = manifestBytes && checkManifest(manifestBytes, list, signedId)
    if (!m || m.version !== version || rel === m.mainRel) return notFound()
    const realRoot = await fs.realpath(dir)
    const file = path.join(realRoot, ...rel.split('/'))
    // 规范路径与 realpath 不等 = 某一段是符号链接(或大小写 / 越界花样),一律拒
    if ((await fs.realpath(file)) !== file) return notFound()
    const body = await readRegularFile(file, MAX_ASSET_BYTES)
    if (!body) return notFound()
    // 每次都对这次读到、将要送出的字节核哈希:缓存不能代替校验
    if (sha256(body) !== expected) {
      console.warn(`[plugin-asset] ${id}/${rel} does not match its signed hash; refused`)
      return notFound()
    }
    return { status: 200, body: new Uint8Array(body.buffer, body.byteOffset, body.byteLength), type: mimeOf(rel) }
  } catch {
    return notFound()
  }
}

/** 测试记录:只在 FORSION_TEST_PLUGIN_ASSET_TRACE=1 时、往 userData/plugin-asset-trace.jsonl 追加一行。
 *  路径固定,不跟链接;已存在但不是普通文件就不写。 */
export async function appendAssetTrace(entry: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env,
  dir: () => string = () => app.getPath('userData')): Promise<void> {
  if (env[TEST_TRACE_ENV] !== '1') return
  let fh: Awaited<ReturnType<typeof fs.open>> | null = null
  try {
    fh = await fs.open(path.join(dir(), TRACE_FILE), fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_CREAT | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0), 0o600)
    if (!(await fh.stat()).isFile()) return
    await fh.write(JSON.stringify({ at: Date.now(), ...entry }) + '\n')
  } catch { /* 测试记录写不了就算了 */ } finally { await fh?.close().catch(() => {}) }
}

async function traceRequest(rawUrl: string, r: AssetResponse): Promise<void> {
  if (process.env[TEST_TRACE_ENV] !== '1') return
  let id = '', rel = ''
  try { const u = new URL(rawUrl); id = u.hostname; rel = u.pathname.split('/').slice(2).join('/') } catch { /* 记原样 */ }
  await appendAssetTrace({ kind: 'request', id, rel, status: r.status, bytes: r.body?.byteLength ?? 0 })
}

/** 挂协议处理器(app ready 之后;scheme 特权在 amadeus/assetProtocol.ts registerAssetSchemes 里一起登记)。 */
export function registerPluginAssetProtocol(): void {
  protocol.handle(PLUGIN_ASSET_SCHEME, async (request) => {
    const r = await servePluginAsset(request.url, request.method)
    await traceRequest(request.url, r)
    // 不给也带 ACAO:插件那头能看到 404,而不是一个说不清的跨源失败(404 本身不透露原因)
    if (r.status !== 200 || !r.body) return new Response(null, { status: r.status, headers: { 'Access-Control-Allow-Origin': '*' } })
    // 只读。nosniff 防把文件当成别的类型执行;CSP sandbox 让它被直接导航时也只是个无权限的沙箱文档
    // (CSP 响应头对 import() 的脚本、fetch、字体不起作用,台架里 ② 实测)
    return new Response(r.body as unknown as BodyInit, { status: 200, headers: {
      'Content-Type': r.type!, 'Content-Length': String(r.body.byteLength),
      'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache',
      'Content-Security-Policy': 'sandbox',
    } })
  })
}
