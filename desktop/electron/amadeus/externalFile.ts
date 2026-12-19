/** Read-only access to files outside the vault for plugin file views.
 * Only absolute paths with an allowed suffix whose last component is a regular
 * file (not a symlink) are accepted; reads open with O_NOFOLLOW. Office files are
 * read-only on purpose: there is no write, sidecar or save-as path for them. */
import { constants, promises as fs } from 'node:fs'
import path from 'node:path'

/** Suffixes the Office read bridge serves. Macro formats (.docm/.xlsm/.pptm), .csv/.tsv
 * and legacy binary formats stay out (mirrors PLUGIN_TAKEOVER_SUFFIXES in shared/amadeus/builtinTypes.ts). */
export const OFFICE_SUFFIXES = ['.docx', '.xlsx', '.pptx'] as const

/** Byte cap for one Office read. The whole file crosses IPC as one buffer (copied once more into the
 * renderer) and plugins unzip it in memory, so a file much larger than this would stall or crash the
 * view anyway. 128 MB covers decks with embedded media; the PDF bridge is unchanged and has no cap. */
export const MAX_OFFICE_BYTES = 128 * 1024 * 1024

/** Validate an absolute path with one of `suffixes`: resolve the directory's real path, require the
 * last component to be a regular file (lstat, so a symlink is rejected), and return both forms. */
export async function checkedExternalPath(file: string, suffixes: readonly string[], kind: string): Promise<{ dir: string; source: string; real: string }> {
  if (typeof file !== 'string' || !path.isAbsolute(file) || !suffixes.includes(path.extname(file).toLowerCase())) throw new Error(`Expected an absolute ${kind} path`)
  const dir = await fs.realpath(path.dirname(file))
  const source = path.join(dir, path.basename(file))
  const st = await fs.lstat(source)
  if (!st.isFile() || st.isSymbolicLink()) throw new Error(`Expected a regular ${kind} file`)
  return { dir, source, real: await fs.realpath(source) }
}

/** Suffixes a plugin file view may hand to the system app (`file.openWithSystem`): the same set the bridges serve.
 * Checked on the **final** target (after realpath), so a plugin that claims `.exe` or a link named `x.docx`
 * pointing at an executable cannot get it opened. */
export const SYSTEM_OPEN_SUFFIXES = ['.pdf', ...OFFICE_SUFFIXES] as const

const systemOpenable = (p: string): boolean => (SYSTEM_OPEN_SUFFIXES as readonly string[]).includes(path.extname(p).toLowerCase())

/** Validate an external file view's own path, then return the real path to hand to `shell.openPath`.
 * Same checks as the read bridge (absolute, .pdf/.docx/.xlsx/.pptx, last component a regular file, no symlink),
 * plus the suffix again on the resolved target. */
export async function externalSystemOpenPath(file: string): Promise<string> {
  const { real } = await checkedExternalPath(file, SYSTEM_OPEN_SUFFIXES, 'PDF or Office')
  if (!systemOpenable(real)) throw new Error('Expected a PDF or Office file')
  return real
}

/** Validate a vault file view's own path (`abs` = the vault manager's lexical resolution) for `shell.openPath`:
 * the requested name and the realpath'd target must both be .pdf/.docx/.xlsx/.pptx, the target a regular file,
 * and the target must still be inside the vault root's real path (an in-vault symlink cannot point outside). */
export async function vaultSystemOpenPath(root: string | null, abs: string): Promise<string> {
  if (!root) throw new Error('No vault is open')
  if (!systemOpenable(abs)) throw new Error('Expected a PDF or Office file')
  const [rootReal, real] = await Promise.all([fs.realpath(root), fs.realpath(abs)])
  const rel = path.relative(rootReal, real)
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error('Target is outside the vault')
  if (!systemOpenable(real)) throw new Error('Expected a PDF or Office file')
  if (!(await fs.stat(real)).isFile()) throw new Error('Expected a regular file')
  return real
}

/** Hand a validated target to the OS. `opener` is the OS boundary (`shell.openPath`, which resolves to '' on
 * success and an error string otherwise); a target that fails validation never reaches it. True only when the
 * system accepted the open request. */
export async function openCheckedWithSystem(resolve: () => Promise<string>, opener: (p: string) => Promise<string>): Promise<boolean> {
  const target = await resolve()
  return (await opener(target)) === ''
}

/** Read a .docx / .xlsx / .pptx outside the vault. Read-only; rejects symlinks, other suffixes,
 * relative paths and files over MAX_OFFICE_BYTES. */
export async function readExternalOffice(file: string, max = MAX_OFFICE_BYTES): Promise<Uint8Array> {
  const p = await checkedExternalPath(file, OFFICE_SUFFIXES, 'Office')
  const f = await fs.open(p.real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const st = await f.stat()
    if (!st.isFile()) throw new Error('Expected a regular file')
    if (st.size > max) throw new Error(`File too large (${st.size} bytes, limit ${max})`)
    const body = await f.readFile()
    if (body.byteLength > max) throw new Error(`File too large (limit ${max})`)
    return new Uint8Array(body)
  } finally { await f.close() }
}
