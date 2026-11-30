// 拖入 / 粘贴 / 上传的统一文件导入。三端多态:直接调 window.amadeus.saveAttachment/saveAsset
// (本地磁盘 / 云端 HTTP / 移动 FS 各自实现)。云端写入由实际目标智库按属主权益校验。
import { amadeus } from '@amadeus/api'
import { create } from 'zustand'
import { onBatchSettled, oneSaveAtATime, startUpload } from './services/uploads'
import { usePageStore } from '@amadeus/store/pageStore'
import { vaultScopeKey } from '@amadeus/store/vaultKind'
import { getAttachmentPrefs } from '@amadeus/lib/attachments'
import { useUiStore } from '@amadeus/store/uiStore'
import { b64ToBytes } from './services/fileKinds'
import { registerMessages, translate } from './i18n'
import { HttpError } from '../../../web/src/amadeus/cloudHttp'

registerMessages({
  'fileimport.tooLargeCloud': { zh: '超过云端单文件上限', en: 'Over the cloud file size limit' },
  'fileimport.vaultFull': { zh: '云端智库容量已满', en: 'The cloud vault is full' },
  'fileimport.unknownError': { zh: '未知错误', en: 'Unknown error' },
  'fileimport.vaultChanged': { zh: '智库已切换，请在目标智库重新导入。', en: 'The vault changed. Import the file again in the destination vault.' },
  'fileimport.overCloudLimit': { zh: '超过云端单文件上限 {limit}', en: 'over the {limit} cloud file limit' },
  'fileimport.over50mb': { zh: '超 50MB', en: 'over 50 MB' },
  'fileimport.unreadable': { zh: '读不到', en: 'unreadable' },
  'fileimport.withReason': { zh: '{name}（{reason}）', en: '{name} ({reason})' },
  'fileimport.uploading': { zh: '正在上传 {name}… {pct}%', en: 'Uploading {name}… {pct}%' },
  'fileimport.placeholder': { zh: '⏳ 正在上传 {name}…', en: '⏳ Uploading {name}…' },
  'fileimport.placeholderFailed': { zh: '⚠️ 上传失败：{name}', en: '⚠️ Upload failed: {name}' },
  'fileimport.notImportedOne': { zh: '{n} 个文件未导入：{first}', en: '{n} file was not imported: {first}' },
  'fileimport.notImportedMany': { zh: '{n} 个文件未导入：{first}', en: '{n} files were not imported: {first}' },
  'fileimport.movedAway': { zh: '文件已存入原笔记（已切换页，占位行未替换）', en: 'The file was saved to the original note (you switched pages, so the placeholder line was left as is)' },
  'fileimport.imageMovedAway': { zh: '图片已存入原笔记（已切换页，占位行未替换）', en: 'The image was saved to the original note (you switched pages, so the placeholder line was left as is)' },
  'fileimport.importedOne': { zh: '已导入 {n} 个文件', en: 'Imported {n} file' },
  'fileimport.importedMany': { zh: '已导入 {n} 个文件', en: 'Imported {n} files' },
  'fileimport.uploadedOne': { zh: '已上传 {name}', en: 'Uploaded {name}' },
  'fileimport.vaultRoot': { zh: '库根目录', en: 'Vault root' },
  'fileimport.importedToOne': { zh: '已导入 {n} 个文件到「{where}」', en: 'Imported {n} file to “{where}”' },
  'fileimport.importedToMany': { zh: '已导入 {n} 个文件到「{where}」', en: 'Imported {n} files to “{where}”' },
  'fileimport.unreadableOne': { zh: '{n} 个文件读不了：{first}', en: 'Could not read {n} file: {first}' },
  'fileimport.unreadableMany': { zh: '{n} 个文件读不了：{first}', en: 'Could not read {n} files: {first}' },
  'fileimport.pasteFailed': { zh: '粘贴图片：{first}', en: 'Could not paste image: {first}' },
})

/** `名字(原因)` 的统一拼法(中文用全角括号,英文用半角+空格)。 */
const withReason = (name: string, reason: string): string => translate('fileimport.withReason', { name, reason })


const ps = () => usePageStore.getState()
// amadeus 语境吐司走 uiStore(AmadeusOverlays 在主窗与独立窗都渲染;单条即时替换,多文件不刷屏)。
const notify = (text: string): void => useUiStore.getState().notify(text)
const limitMessage = (maxBytes: number): string =>
  translate('fileimport.overCloudLimit', { limit: `${+(maxBytes / 1048576).toFixed(1)} MB` })

async function overCloudLimit(check: typeof amadeus.attachmentUploadLimit, f: File): Promise<number | null> {
  try { return await check?.(f.name, f.size) ?? null }
  catch { return null } // 请求失败交写入端判,本机镜像额度不能用来猜。
}

/** 关预览的附件链接;含空格/括号的路径包 `<>`(名字里的 `[]` 去掉)。 */
function mdLink(name: string, rel: string): string {
  const dest = /[ ()<>]/.test(rel) ? `<${rel}>` : rel
  return `[${name.replace(/[[\]]/g, '')}](${dest})`
}

/** 预览嵌入 ![[base]] 会被 `]` / `|`(宽度分隔)/ `#` 破坏 → 这类文件名回落到 [名](相对路径)。 */
function embedOrLink(base: string, name: string, pageRel: string, preview: boolean): string {
  return preview && !/[[\]|#]/.test(base) ? `![[${base}]]` : mdLink(name, pageRel)
}

/** 把服务端/本地错误折成用户能懂的一句话。 */
function explain(e: unknown): string {
  if (e instanceof HttpError && e.status === 413) {
    const body = e.body as { code?: unknown; maxBytes?: unknown } | null
    if (body?.code === 'VAULT_FULL') return translate('fileimport.vaultFull')
    const max = body?.maxBytes
    if (body?.code === 'TOO_LARGE' && typeof max === 'number' && Number.isSafeInteger(max) && max > 0) return limitMessage(max)
  }
  const s = e instanceof Error ? e.message : String(e)
  if (/TOO_LARGE|\b413\b/.test(s)) return translate('fileimport.tooLargeCloud')
  if (/VAULT_FULL/.test(s)) return translate('fileimport.vaultFull')
  return s || translate('fileimport.unknownError')
}

async function refreshTree(): Promise<void> {
  try { await ps().refreshStructure?.() } catch { /* 刷新失败不致命 */ }
}

/** 上传进度吐司(云端 XHR 才回调;本地磁盘瞬时,不触发)。pct 整数变化才刷,progress 事件很密。 */
function progressNotifier(name: string): (sent: number, total: number) => void {
  let last = -1
  return (sent, total) => {
    const pct = total > 0 ? Math.min(100, Math.floor((sent / total) * 100)) : 0
    if (pct !== last) { last = pct; notify(translate('fileimport.uploading', { name, pct })) }
  }
}

/** 正文占位:上传开始就插「⏳ 上传中」块,完成后原地替换 / 失败改成失败标记。只在仍是原页、
 *  块还在、且**内容仍是占位文本**时才动它——切页后 blocks 已是新页集合(直接 set 造幽灵块);
 *  BlockId 是 max+1 复用的,用户删掉尾部占位再插新块会拿到同一 id,内容校验挡住误覆盖。
 *  失败不走 deleteBlock:它内部 await 云端 backlinks、await 前捕获的旧 manifest 会在切页后混页提交;
 *  同步 setBlockContent 无竞态,失败标记留正文用户可见可手删。
 *  ponytail: 占位插入/替换是两步 undo(完成后 undo 一次回到 ⏳ 文本),pageStore 无免历史突变,不值得加;
 *  切页场景占位行随自动保存留在原页,由吐司提示,不做跨页读改写回收。 */
function placeholder(page: string, name: string): { done(text: string): boolean; fail(): void } {
  // ⚠️ marker 只在这里求值一次:alive() 拿它与块内容逐字比对,若改成每次现调 translate(),
  // 上传途中切语言就会比对不上(占位永远替换不掉)。翻译对这条自比对是不变量,勿内联。
  const marker = translate('fileimport.placeholder', { name })
  const pid = ps().activePage === page ? ps().insertBlockAfter(null, undefined, marker) : null
  const alive = (): boolean => !!pid && ps().activePage === page && ps().blocks[pid!]?.content === marker
  return {
    // false = 占位已不可替换(切了页,或用户删/改了占位——后者尊重用户操作,不再硬插)。
    done: (text) => { if (!alive()) return false; ps().setBlockContent(pid!, text); return true },
    fail: () => { if (alive()) ps().setBlockContent(pid!, translate('fileimport.placeholderFailed', { name })) },
  }
}

/** 拖入 / 上传到当前笔记:存到配置的附件位置 + 插入 ![[嵌入]] 或 [名](相对路径)。 */
export async function importToPage(files: File[], page: string): Promise<void> {
  if (!files.length || !page) return
  const saveAttachment = amadeus.saveAttachment.bind(amadeus)
  const checkLimit = amadeus.attachmentUploadLimit?.bind(amadeus)
  const { opts, preview } = await getAttachmentPrefs()
  let ok = 0
  let movedAway = 0 // 上传期间用户切了笔记:文件已存入原页,但不误插到当前别的笔记
  const fails: string[] = []
  for (const f of files) {
    const cap = await overCloudLimit(checkLimit, f)
    if (cap !== null) { fails.push(withReason(f.name, limitMessage(cap))); continue }
    const ph = placeholder(page, f.name)
    try {
      const bytes = new Uint8Array(await f.arrayBuffer())
      const { pageRel, base } = await saveAttachment(page, f.name, bytes, opts, progressNotifier(f.name))
      // 占位原地换成真实引用;占位被用户删了 = 尊重删除(文件已在库,树里可见);切页才计 movedAway。
      if (ph.done(embedOrLink(base, f.name, pageRel, preview)) || ps().activePage === page) ok++
      else movedAway++
    } catch (e) { ph.fail(); fails.push(withReason(f.name, explain(e))) }
  }
  await refreshTree()
  if (fails.length) notify(translate(fails.length === 1 ? 'fileimport.notImportedOne' : 'fileimport.notImportedMany', { n: fails.length, first: fails[0] }))
  else if (movedAway) notify(translate('fileimport.movedAway'))
  else if (files.length > 1) notify(translate(ok === 1 ? 'fileimport.importedOne' : 'fileimport.importedMany', { n: ok }))
  else notify(translate('fileimport.uploadedOne', { name: files[0].name }))
}

/** 拖到文件树里、正在传的文件(目标文件夹 → 上传台账 id):树里先出这一行,行尾一颗小环;每个传完就刷树,真行接上
 *  (附件上传进度方案 r2;此前只有吐司百分比,传完那一行才出现)。失败的留在树里给重试 / 移除。 */
export const useFolderUploads = create<Record<string, string[]>>(() => ({}))
export const folderUploadKey = (vaultScope: string, folder: string): string => JSON.stringify([vaultScope, folder])
const setFolderRows = (key: string, fn: (ids: string[]) => string[]): void =>
  useFolderUploads.setState((all) => {
    const next = fn(all[key] ?? [])
    const { [key]: _old, ...rest } = all
    return next.length ? { ...rest, [key]: next } : rest
  }, true)

/** 拖到文件树 / 库侧栏:把文件写进库里的目标文件夹(空串=库根,不插入嵌入),类似文件管理器导入。 */
export async function importToFolder(files: File[], folder: string): Promise<void> {
  if (!files.length) return
  const scope = vaultScopeKey(ps())
  const key = folderUploadKey(scope, folder)
  const saveAttachment = amadeus.saveAttachment.bind(amadeus)
  const checkLimit = amadeus.attachmentUploadLimit?.bind(amadeus)
  const fails: string[] = []
  const ids: string[] = []
  for (const f of files) {
    const cap = await overCloudLimit(checkLimit, f)
    if (cap !== null) { fails.push(withReason(f.name, limitMessage(cap))); continue }
    ids.push(startUpload(f.name, f.size, async ({ stage, progress }) => {
      stage('uploading')
      const bytes = new Uint8Array(await f.arrayBuffer())
      try {
        await oneSaveAtATime(() => {
          if (vaultScopeKey(ps()) !== scope) throw new Error(translate('fileimport.vaultChanged'))
          return saveAttachment('', f.name, bytes, { mode: 'vault', folder }, (sent, total) => progress(total > 0 ? (sent / total) * f.size : null))
        })
      } catch (error) {
        throw new Error(explain(error), { cause: error })
      }
      await refreshTree() // 真行先出来,再收在传的那一行(不闪空)
    }))
  }
  if (fails.length) notify(translate(fails.length === 1 ? 'fileimport.notImportedOne' : 'fileimport.notImportedMany', { n: fails.length, first: fails[0] }))
  if (!ids.length) return
  setFolderRows(key, (prev) => [...prev, ...ids])
  const done = await new Promise<string[]>((resolve) => onBatchSettled(ids, resolve))
  setFolderRows(key, (prev) => prev.filter((id) => !ids.includes(id)))
  const where = folder ? (folder.split('/').pop() || folder) : translate('fileimport.vaultRoot')
  if (done.length && !fails.length) notify(translate(done.length === 1 ? 'fileimport.importedToOne' : 'fileimport.importedToMany', { n: done.length, where }))
}

/** 应用内路径拖拽(文件面板的行)要走进「导入」这条链,得先把主机文件读成 File —— 主进程
 *  `fs:readFile` 给 base64(>50MB 只回 tooLarge,不读)。读不动的逐个报名字,不整批失败。
 *  ponytail: 逐个串行读,拖十几个文件的量级不值得并发。 */
export async function filesFromHostPaths(paths: string[]): Promise<File[]> {
  const read = window.tangu?.readHostFile
  if (!read) return []
  const out: File[] = []
  const fails: string[] = []
  for (const p of paths) {
    const name = p.split(/[\\/]/).pop() || p
    try {
      const r = await read(p)
      if (!r || r.tooLarge) { fails.push(withReason(name, translate(r?.tooLarge ? 'fileimport.over50mb' : 'fileimport.unreadable'))); continue }
      out.push(new File([b64ToBytes(r.content) as unknown as BlobPart], name, { type: r.mimeType }))
    } catch (e) { fails.push(withReason(name, explain(e))) }
  }
  if (fails.length) notify(translate(fails.length === 1 ? 'fileimport.unreadableOne' : 'fileimport.unreadableMany', { n: fails.length, first: fails[0] }))
  return out
}

/** 粘贴图片:存 .amadeus/ 并以规范 markdown 图片形式插入。用 ![](.amadeus/x.png) 而非 ![[…]]:
 *  这是磁盘规范形式,assets.ts joinRel/toDisplayMarkdown 必解析;名字空格会破坏 IMG_RE,入库前清洗。 */
export async function pasteImagesToPage(imgs: File[], page: string): Promise<void> {
  if (!imgs.length || !page) return
  const saveAsset = amadeus.saveAsset.bind(amadeus)
  const checkLimit = amadeus.attachmentUploadLimit?.bind(amadeus)
  let movedAway = 0
  const fails: string[] = []
  for (const f of imgs) {
    const cap = await overCloudLimit(checkLimit, f)
    if (cap !== null) { fails.push(limitMessage(cap)); continue }
    const name = (f.name || 'pasted.png').replace(/\s+/g, '_')
    const ph = placeholder(page, name)
    try {
      const bytes = new Uint8Array(await f.arrayBuffer())
      const rel = await saveAsset(page, name, bytes, progressNotifier(name)) // → ".amadeus/<unique>"(页相对)
      // 占位原地换成图片;占位被用户删了 = 尊重删除(图片已存原页 .amadeus/);切页才计 movedAway。
      if (!ph.done(`![](${rel})`) && ps().activePage !== page) movedAway++
    } catch (e) { ph.fail(); fails.push(explain(e)) }
  }
  await refreshTree()
  if (fails.length) notify(translate('fileimport.pasteFailed', { first: fails[0] }))
  else if (movedAway) notify(translate('fileimport.imageMovedAway'))
}
