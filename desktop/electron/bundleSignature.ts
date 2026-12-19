/**
 * 内置捆绑包的包内签名(2026-09-27,首例 Forsion Extend):带主进程半身的捆绑包在 CI 里对包内每个文件签名,
 * 桌面端播种 / 装载前用钉在 builtinBundles.json 里的公钥核对。npm 更新通道只有 registry 自报的 sha512,
 * 证得了「下载的就是 registry 上那份」,证不了「那份是我们发的」;渲染层 / 引擎半身沿用这一档就够,
 * 但要被 import 进主进程的代码得多这一道 —— 公钥在 Genesis 手里,换 registry、换镜像、换 npm 账号都绕不过。
 *
 * SIGNATURE(包根,JSON):
 *   { "alg": "ed25519",
 *     "files": { "<posix 相对路径>": "<sha256 hex>", … },   // 包内除 SIGNATURE 外的每个普通文件
 *     "sig": "<base64(ed25519 签名)>" }
 *   被签名的字节 = canonicalFiles(files):键按码点升序排好后 JSON.stringify,不含空白。
 *
 * 核对规则:签名对得上公钥;files 里每一项都存在、是普通文件(符号链接一律拒)、sha256 一致;
 * 调用方点名的文件(主进程入口)必须在 files 里。目录里多出来的文件不算错 —— 入口是 esbuild 单文件、
 * 不会 require 相邻文件,而宿主以后可能往插件目录写自己的东西。
 * 生成侧(Forsion-Extend 仓 scripts/sign.mjs)与这里是同一份口径,改格式两边同改。
 */
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { normalizeAssetPath } from '../shared/pluginAssetPath'

export const SIGNATURE_FILE = 'SIGNATURE'
const MAX_FILES = 5000

export interface BundleSignature {
  alg: 'ed25519'
  files: Record<string, string>
  sig: string
}

import { canonicalFiles } from '../shared/extendSignature'

export { canonicalFiles }

export type SignatureVerdict = { ok: true; files: string[]; digests: Record<string, string> } | { ok: false; reason: string }

const SAFE_REL = /^(?!\/)(?!.*(^|\/)\.\.(\/|$))[^\0]+$/

/**
 * 延后验(2026-12-19):资产协议能送出的路径(规范形的 assets/…,与 pluginAssetProtocol.ts 的 servable 同一判定)。
 * 只用在「没有主进程半身、经资产协议取资产」的包上:下发资产根时只核 manifest 与入口,assets/ 下的文件到送出时才对摘要。
 * 带主进程半身的包(播种 / 更新 / cloudHost)不用这条,照旧由 verifyBundleSignature 逐个哈希全部文件。
 */
export const isDeferredFile = (rel: string): boolean => normalizeAssetPath(rel) === rel

/**
 * 核对 dir 下的 SIGNATURE。require = 必须被签到的文件(相对路径)。任何一条不满足都返回 ok:false + 原因。
 * maxFiles = SIGNATURE 最多可列的文件数;桌面端的捆绑包是 esbuild 单文件,一律用缺省 5000。
 * Unit 远程安装的 Server 插件带 bundled 依赖(整份 node_modules),由调用方给一个有界的大值。
 * exact = 整包验(2026-12-19,只验签的随包插件用):目录里除 SIGNATURE 外不许有清单之外的条目(文件、符号链接、空目录都不行)。
 * 只用在「原样的发布包」上(随包来源、npm 暂存区),不用在已装目录 —— 宿主和插件会往已装目录里写自己的东西。
 */
export async function verifyBundleSignature(dir: string, publicKeyPem: string, require: readonly string[] = [], maxFiles = MAX_FILES,
  opts: { exact?: boolean } = {}): Promise<SignatureVerdict> {
  const listed = await readSignedFileList(dir, publicKeyPem, maxFiles)
  if (!listed.ok) return listed
  for (const rel of require) {
    if (!hasOwn(listed.digests, rel)) return { ok: false, reason: `${rel} is not covered by ${SIGNATURE_FILE}` }
  }
  if (opts.exact) {
    const extra = await firstUnlisted(dir, listed.digests, maxFiles)
    if (extra) return { ok: false, reason: extra }
  }
  for (const [rel, digest] of Object.entries(listed.digests)) {
    const file = path.join(dir, ...rel.split('/'))
    let stat: import('node:fs').Stats
    try {
      stat = await fs.lstat(file)
    } catch {
      return { ok: false, reason: `${rel} is missing` }
    }
    if (!stat.isFile()) return { ok: false, reason: `${rel} is not a regular file` }
    const actual = createHash('sha256').update(await fs.readFile(file)).digest('hex')
    if (actual !== digest) return { ok: false, reason: `${rel} does not match its signed hash` }
  }
  return listed
}

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k)

/** 目录里第一个不在签名清单里的条目(拒收原因);全在 = null。只有清单里文件的祖先目录才往下走,别的一律算多余。
 *  按自有键判(别用 `in`:根目录一个叫 constructor 的文件会被当成签过)。 */
async function firstUnlisted(dir: string, digests: Record<string, string>, maxFiles: number): Promise<string | null> {
  const parents = new Set<string>()
  for (const rel of Object.keys(digests)) {
    const parts = rel.split('/')
    for (let i = 1; i < parts.length; i++) parents.add(parts.slice(0, i).join('/'))
  }
  let seen = 0
  const walk = async (rel: string): Promise<string | null> => {
    for (const e of await fs.readdir(rel ? path.join(dir, ...rel.split('/')) : dir, { withFileTypes: true })) {
      if (++seen > maxFiles * 4) return `directory holds more than ${maxFiles * 4} entries`
      const child = rel ? `${rel}/${e.name}` : e.name
      if (!rel && e.name === SIGNATURE_FILE && e.isFile()) continue
      if (e.isFile() && hasOwn(digests, child)) continue
      if (e.isDirectory() && parents.has(child)) {
        const hit = await walk(child)
        if (hit) return hit
        continue
      }
      return `${child} is not covered by ${SIGNATURE_FILE}`
    }
    return null
  }
  return walk('')
}

/**
 * 只核 SIGNATURE 本身(格式、条目、签名对得上公钥),不逐个哈希文件 —— 插件资产协议(pluginAssetProtocol.ts)
 * 按需取某个文件时才哈希那一个,几 MB 的分块不在装载 / 列插件时读。返回的 digests 是签过名的清单。
 */
export async function readSignedFileList(dir: string, publicKeyPem: string, maxFiles = MAX_FILES): Promise<SignatureVerdict> {
  let raw: string
  try {
    // 先 lstat:SIGNATURE 是命名管道 / 设备 / 符号链接时 readFile 会卡住或读到别处
    const st = await fs.lstat(path.join(dir, SIGNATURE_FILE))
    if (!st.isFile() || st.size > 16 * 1024 * 1024) return { ok: false, reason: `${SIGNATURE_FILE} is not a regular file` }
    raw = await fs.readFile(path.join(dir, SIGNATURE_FILE), 'utf8')
  } catch (e) {
    return { ok: false, reason: `no readable ${SIGNATURE_FILE}: ${(e as Error)?.message || e}` }
  }
  return checkSignedFileList(raw, publicKeyPem, maxFiles)
}

/** 同 readSignedFileList,但核的是调用方已经读到手的 SIGNATURE 字节(资产协议按这份字节的 sha256 缓存验签结果)。 */
export function checkSignedFileList(raw: string, publicKeyPem: string, maxFiles = MAX_FILES): SignatureVerdict {
  let parsed: Partial<BundleSignature>
  try {
    parsed = JSON.parse(raw) as Partial<BundleSignature>
  } catch (e) {
    return { ok: false, reason: `no readable ${SIGNATURE_FILE}: ${(e as Error)?.message || e}` }
  }
  if (!parsed || typeof parsed !== 'object' || parsed.alg !== 'ed25519' || typeof parsed.sig !== 'string' || !parsed.files || typeof parsed.files !== 'object') {
    return { ok: false, reason: `${SIGNATURE_FILE} is malformed` }
  }
  const entries = Object.entries(parsed.files)
  if (entries.length === 0 || entries.length > maxFiles) return { ok: false, reason: `${SIGNATURE_FILE} lists ${entries.length} files` }
  for (const [rel, digest] of entries) {
    if (!SAFE_REL.test(rel) || rel === SIGNATURE_FILE || !/^[0-9a-f]{64}$/.test(digest)) return { ok: false, reason: `bad entry ${JSON.stringify(rel)}` }
  }
  let key: ReturnType<typeof createPublicKey>
  try {
    key = createPublicKey(publicKeyPem)
  } catch (e) {
    return { ok: false, reason: `bad public key: ${(e as Error)?.message || e}` }
  }
  let sigOk = false
  try {
    sigOk = verifySignature(null, Buffer.from(canonicalFiles(parsed.files), 'utf8'), key, Buffer.from(parsed.sig, 'base64'))
  } catch (e) {
    return { ok: false, reason: `signature check failed: ${(e as Error)?.message || e}` }
  }
  if (!sigOk) return { ok: false, reason: 'signature does not match the pinned public key' }
  return { ok: true, files: entries.map(([rel]) => rel), digests: { ...parsed.files } }
}
