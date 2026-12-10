/** 笔记改名 / 移动之后的全库 `[[链接]]` 重写 —— 宿主无关的那一半(评审 G2-04)。
 *
 *  判定照 rewriteNoteRefs(纯函数,规则见那边):快照「操作前」页表,逐页「读 → 重写 → 比对交换写」。桌面主进程
 *  自带同篇写锁(vaultHandlers.propagateRenames);web / 移动端桥没有,所以这里的写一律带基线:写口把「读到时的
 *  textFingerprint」交给宿主,宿主发现盘上已不是它(编辑器刚存过 / 别的设备刚改过)就不写、交回现文,这里拿现文
 *  重算再试,有限次仍冲突 → 记入 failed。**失败必须交回调用方去提示**,不许静默吞(被重写的笔记里链接断着,用户
 *  却以为改名一切正常)。 */
import { diffIndices } from 'node-diff3'
import { fileRenameTargets, markdownAttachmentTarget } from './fileRenameTargets'
import { rebaseFileRefs } from './assets'
import { rewriteNoteRefs, type NoteRenamePlan } from './rewriteNoteRefs'
import { textFingerprint } from './writeConflict'
import type { TextWriteOptions, TextWriteResult } from './ipc'

/** 挪 / 改名文件夹时,库内路径的新旧换算:`[旧文件夹, 新文件夹]` 之下的整棵树跟着走;没给 = 没有文件换位置。
 *  进出都是 `/` 分隔的库内路径(Windows 上宿主给的文件夹路径可能带 `\`,先换掉)。 */
export const movedUnder = (folder?: readonly [string, string]) => {
  const [from, to] = (folder ?? []).map((p) => p.replace(/\\/g, '/').replace(/\/+$/, ''))
  return (f: string): string => (from && (f === from || f.startsWith(`${from}/`)) ? to + f.slice(from.length) : f)
}

export interface RenamePropagationIO {
  /** 这条库内路径眼下有没有文件(点目录里的也算)。给了才重算正文里的图片 / 附件相对引用(assets.rebaseFileRefs)。 */
  exists?(path: string): boolean | Promise<boolean>
  /** 读一篇的原文;不存在 → null(快照之后被删 / 挪走:它里面的链接没改成,记入 failed,不静默跳过)。 */
  read(path: string): Promise<string | null>
  /** 比对交换写:base = 读到那版的 textFingerprint。`{ ok:false, current }` = 盘上已变、本次没写;void / ok:true = 写成。
   *  'gone' = 目标已不在(读完之后被删 / 挪走):**只更新已存在的文件**,绝不按旧路径重建 —— 记入 failed(路径已变)。 */
  write(path: string, text: string, base: string): Promise<void | TextWriteResult | 'gone'>
}

export interface RenamePropagationResult {
  /** 真被改写了的笔记(调用方据此通知开着它们的编辑器回灌)。 */
  rewritten: string[]
  /** 没能改写的笔记(读 / 写抛错,或冲突重试用尽)。 */
  failed: Array<{ path: string; error: string }>
}

/** 旧 → 新(vault 相对、含 .md;文件夹操作 = 树下每页一对)+ 操作前页表 → 逐页重写。
 *  `opts.folder` = 挪 / 改名的是文件夹时的 `[旧, 新]`:夹里的附件跟着换了位置,图片 / 附件引用据此重算;
 *  夹里一篇笔记都没有(只装附件)也照样扫 —— 别的笔记里指向它的引用要跟着改。
 *  `opts.only` = 宿主预筛过的候选(操作后路径):只扫这些 + 挪了位置的页本身(自链接 / 页相对引用)。必须是超集 ——
 *  漏一篇就是那篇断链且不提示;给不出可信超集就别传(全库扫)。 */
export async function propagateNoteRenames(
  io: RenamePropagationIO,
  pairsIn: Record<string, string>,
  pagesBefore: readonly string[],
  opts: { concurrency?: number; attempts?: number; filesBefore?: readonly string[]; folder?: readonly [string, string]; only?: ReadonlySet<string> } = {},
): Promise<RenamePropagationResult> {
  const out: RenamePropagationResult = { rewritten: [], failed: [] }
  const norm = (p: string): string => p.replace(/\\/g, '/')
  const pairs = new Map(Object.entries(pairsIn).map(([o, n]) => [norm(o), norm(n)] as const).filter(([o, n]) => o !== n))
  if (!pairs.size && !opts.folder) return out
  const backMap = new Map([...pairs].map(([o, n]) => [n, o]))
  const before = pagesBefore.map(norm).sort()
  const after = before.map((p) => pairs.get(p) ?? p).sort()
  const moved = opts.folder ? movedUnder(opts.folder) : opts.filesBefore ? (p: string) => pairs.get(p) ?? p : null
  const fileTarget = opts.filesBefore && moved ? fileRenameTargets(opts.filesBefore, moved) : undefined
  const attachmentTarget = !opts.folder && opts.filesBefore ? markdownAttachmentTarget(opts.filesBefore) : undefined
  const plan: NoteRenamePlan = { pairs, pagesBefore: before, pagesAfter: after, fileTarget, attachmentTarget }
  const exists = io.exists?.bind(io)
  const paths = opts.only ? after.filter((p) => opts.only!.has(p) || backMap.has(p)) : after
  return rewriteExistingFiles(io, paths, (p) => {
    const src = backMap.get(p) ?? p
    const seen = new Set<string>()
    let original: string[] | undefined
    let fileEdits: string[] = []
    return async (raw, attempt) => {
      // Retry only the originally planned file edits. A link typed later may refer to a replacement file.
      // Page links and relative Markdown assets still rebase against fresh text using their own rules.
      if (!attempt && (fileTarget || attachmentTarget)) {
        original = raw.split('\n')
        fileEdits = rewriteNoteRefs(raw, src, p, plan, true).split('\n')
      }
      const links = attempt && original
        ? rewriteNoteRefs(rebaseRewrittenLines(original, fileEdits, raw), src, p, { ...plan, fileTarget: undefined, attachmentTarget: undefined })
        : rewriteNoteRefs(raw, src, p, plan)
      return exists ? rebaseFileRefs(links, src, p, moved, exists, attempt ? { only: seen } : { seen }) : links
    }
  }, opts)
}

/** Reapply planned line replacements to the latest text, rejecting overlapping concurrent edits. */
export function rebaseRewrittenLines(original: string[], rewritten: string[], raw: string): string {
  const lines = [...rewritten]
  for (const edit of diffIndices(original, raw.split('\n')).reverse()) {
    const [start, length] = edit.buffer1
    if (edit.buffer1Content.some((line, i) => line !== rewritten[start + i])) throw new Error('Concurrent reference edit')
    lines.splice(start, length, ...edit.buffer2Content)
  }
  return lines.join('\n')
}

/** A conflict supplies fresh text to the same transformation. Only existing files may be updated. */
export async function rewriteExistingFiles(
  io: RenamePropagationIO,
  paths: readonly string[],
  transformFor: (path: string) => (raw: string, attempt: number) => string | Promise<string>,
  opts: { concurrency?: number; attempts?: number } = {},
): Promise<RenamePropagationResult> {
  const out: RenamePropagationResult = { rewritten: [], failed: [] }
  const attempts = Math.max(1, opts.attempts ?? 3)
  const one = async (p: string): Promise<void> => {
    try {
      let raw = await io.read(p)
      if (raw == null) {
        out.failed.push({ path: p, error: 'gone' })
        return
      }
      const transform = transformFor(p)
      for (let i = 0; i < attempts; i++) {
        const next = await transform(raw, i)
        if (next === raw) return
        const r = await io.write(p, next, textFingerprint(raw))
        if (r === 'gone') {
          out.failed.push({ path: p, error: 'gone' })
          return
        }
        if (!r || r.ok) {
          out.rewritten.push(p)
          return
        }
        if (r.current == null) {
          out.failed.push({ path: p, error: 'gone' }) // 宿主报文件已不在(读完之后被删 / 挪走):同 'gone'
          return
        }
        raw = r.current // 盘上刚被别人写过:按现文重算(对方的字一个不丢),再试
      }
      out.failed.push({ path: p, error: 'conflict' })
    } catch (e) {
      out.failed.push({ path: p, error: e instanceof Error ? e.message : String(e) })
    }
  }

  // 有界并发:web 端每篇一个往返,全库串行会把改名拖到秒级以上;并发封顶免得一次改名打满连接。
  const queue = [...paths]
  const workers = Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 6, queue.length)) }, async () => {
    for (let p = queue.shift(); p !== undefined; p = queue.shift()) await one(p)
  })
  await Promise.all(workers)
  out.rewritten.sort()
  return out
}

/** 会改路径 / 删东西的结构操作(改名 / 移动 / 删除 / 回收站)。 */
export const STRUCTURE_OPS = ['renamePage', 'renamePageFile', 'renameAttachmentFile', 'renameDbFile', 'movePage', 'renameFolder', 'moveFolder', 'deletePage', 'deleteFolder', 'trashEntry', 'restoreTrash'] as const

/** 把桥上的结构操作排进一条**库级有序队列**(G2-04 复核 P1):一次结构变更连同它的全库链接重写跑完,下一次才开始。
 *  否则 B→C 的重写还在跑,C→D 已按「页表里没有 B」扫完 → 前一次随后写入的 [[C]] 指向已不存在的 C,静默断链。
 *  与各桥按路径的写队列分开(结构操作内部还要占路径写锁,混成一条会自锁);重写本身不经这条队列。
 *  只管本端:别的设备上的连续改名要服务端按路径身份组合,不在这里。 */
export function createStructureQueue() {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(operation: () => Promise<T>): Promise<T> => {
    const run = tail.then(operation)
    tail = run.catch(() => {})
    return run
  }
}

export function queueStructureOps<T extends object>(api: T, localQueue?: ReturnType<typeof createStructureQueue>): T {
  const rec = api as unknown as Record<string, unknown>
  const enqueue = localQueue ?? createStructureQueue()
  const operations = localQueue ? [...STRUCTURE_OPS, 'writeTextFile'] : STRUCTURE_OPS
  for (const k of operations) {
    const fn = rec[k]
    if (typeof fn !== 'function') continue
    rec[k] = (...args: unknown[]): Promise<unknown> => {
      const call = () => (fn as (...a: unknown[]) => Promise<unknown>)(...args)
      // A reviewed batch must not race a local rename of its parent folder.
      if (k === 'writeTextFile' && !(args[2] as TextWriteOptions | undefined)?.strictExisting) return call()
      return enqueue(call)
    }
  }
  return api
}
