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
 *
 * 清单分两类(2026-12-19,格式不变,按路径分):签名仍覆盖包内每个文件。
 *   - 延后验 = 资产协议能送出的路径(normalizeAssetPath(rel) === rel,即规范形的 assets/…,和 pluginAssetProtocol.ts
 *     的 servable 同一个判定):播种 / 装载 / 更新时只核它在签过名的清单里,不读字节;由资产协议每次送出前按 sha256 核。
 *   - 启动必验 = 其余所有文件(manifest、入口、主进程半身、Tangu 插件、spaces…):照旧逐个哈希。
 *   主进程会 import 的东西绝不能落进延后验:deferAssets 时调用方点名的必验文件(require)只要有一个落在延后验就整包拒。
 *   不规范的 assets 路径(Assets/x、assets//x、assets/.x)协议不送,所以留在启动必验 —— 不会有「启动不验、协议也不送」的文件。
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

/** 延后验:资产协议能送出的路径(规范形的 assets/…)。播种 / 装载 / 更新时不读它的字节,送出时才核。 */
export const isDeferredFile = (rel: string): boolean => normalizeAssetPath(rel) === rel

export interface VerifyOptions {
  /** SIGNATURE 最多可列的文件数;缺省 5000。Unit 远程安装的 Server 插件带整份 node_modules,由调用方给一个有界的大值。 */
  maxFiles?: number
  /** 只核启动必验的文件(播种 / 装载 / 更新用);延后验的只要在签过名的清单里。缺省 false = 每个文件都哈希。 */
  deferAssets?: boolean
}

/**
 * 核对 dir 下的 SIGNATURE。require = 必须被签到的文件(相对路径)。任何一条不满足都返回 ok:false + 原因。
 * 第四个参数给数字 = maxFiles(旧写法);给对象见 VerifyOptions。
 */
export async function verifyBundleSignature(dir: string, publicKeyPem: string, require: readonly string[] = [], opts: number | VerifyOptions = {}): Promise<SignatureVerdict> {
  const { maxFiles = MAX_FILES, deferAssets = false } = typeof opts === 'number' ? { maxFiles: opts } : opts
  const listed = await readSignedFileList(dir, publicKeyPem, maxFiles)
  if (!listed.ok) return listed
  for (const rel of require) {
    if (!(rel in listed.digests)) return { ok: false, reason: `${rel} is not covered by ${SIGNATURE_FILE}` }
    // 点名的必验文件(主进程入口、manifest)落在延后验那一类 = 主进程会 import 一份启动时没核过的字节:整包拒
    if (deferAssets && isDeferredFile(rel)) return { ok: false, reason: `${rel} is under assets/ (deferred files are not verified at startup)` }
  }
  for (const [rel, digest] of Object.entries(listed.digests)) {
    if (deferAssets && isDeferredFile(rel)) continue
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

/**
 * 只核 SIGNATURE 本身(格式、条目、签名对得上公钥),不逐个哈希文件 —— 插件资产协议(pluginAssetProtocol.ts)
 * 按需取某个文件时才哈希那一个,几 MB 的分块不在装载 / 列插件时读。返回的 digests 是签过名的清单。
 */
export async function readSignedFileList(dir: string, publicKeyPem: string, maxFiles = MAX_FILES): Promise<SignatureVerdict> {
  let raw: string
  try {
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
