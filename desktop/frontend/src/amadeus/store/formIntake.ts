/**
 * 问卷答案并进多维表。服务端收到就先自己并;没并成的留着(表读不出、有它算不出的列、还不知道主人的时区,或者服务端太旧),由主人开着的客户端并。
 *
 * 写的是云端那份,不管当前打开的是哪个库、有没有同步到本机:读到什么版本就只在那个版本上写(序号、内容、文件编号都要对上),
 * 写成功才告诉服务端「已并入」。打开着的表和本机的副本按平常的外部改动跟上来。
 * 中间任何一步没把握就停:答案还在服务端,下一轮再来,mergeResponses 重放不会多出行。
 *
 * ⚠️ 表读不出、解析不了时一律不写。别拿空表接着往下走。
 */
import { intakeText, mergeResponses } from '@amadeus-shared/db/formView'
import { parseDb } from '@amadeus-shared/db/schema'
import { registerMessages, translate } from '../../i18n'
import type { CloudTableRef } from '../../types'
import { emitAmadeusToast } from '../unified/writeSafety'
import { newRowCells } from '../blocks/database/propertyTypes'
import { useApp } from '../../stores/appStore'

registerMessages({
  'formintake.time': { zh: '提交时间', en: 'Submitted at' },
  'formintake.full': { zh: '「{name}」太大了，新收到的回答放不进去。删掉一些行以后会接着放进来。', en: '“{name}” is too large to take new responses. Remove some rows and they will be added.' },
  'formintake.submitter': { zh: '提交人', en: 'Submitted by' },
})
export const formColumnNames = (): { time: string; submitter: string } => ({ time: translate('formintake.time'), submitter: translate('formintake.submitter') })

const DEVICE_KEY = 'forsion.form.device'
/** 占位用的设备编号。只在本机,不对外显示。 */
function deviceId(): string {
  try {
    const had = localStorage.getItem(DEVICE_KEY)
    if (had) return had
    const id = crypto.randomUUID()
    localStorage.setItem(DEVICE_KEY, id)
    return id
  } catch { return (sessionDevice ??= crypto.randomUUID()) }
}
let sessionDevice: string | null = null

const MAX_CONFLICTS = 3
/** 并一张表。回确认了几份。 */
export async function intakeTable(target: CloudTableRef): Promise<number> {
  const collab = window.amadeusCollab
  if (!collab?.claimResponses || !collab.ackResponses || !collab.readCloudTable || !collab.writeCloudTable) return 0
  const claimed = await collab.claimResponses(target, deviceId())
  let batch = claimed.responses
  for (let conflicts = 0; batch.length && conflicts < MAX_CONFLICTS;) {
    const file = await collab.readCloudTable(target)
    if (file.id !== claimed.fileId) return 0 // 路径上换成了别的表
    const parsed = parseDb(file.content)
    if (!parsed.ok) return 0
    const next = mergeResponses(parsed.data, batch, formColumnNames(), { hideIn: claimed.hideIn, resets: claimed.resets, stamp: newRowCells })
    // 没变 = 上一轮其实写进去了,只差确认
    if (next !== parsed.data) {
      try {
        if (!(await collab.writeCloudTable(target, intakeText(file.content, parsed.data, next), file))) { conflicts++; continue }
      } catch (e) {
        if (!tooLarge(e)) throw e
        if (batch.length === 1) { tellFull(target); return 0 }
        batch = batch.slice(0, Math.floor(batch.length / 2)) // 按链接和序号排好的,留前半进度不会跳
        continue
      }
    }
    const r = await collab.ackResponses(batch.map((x) => x.id))
    return r.merged
  }
  return 0
}
/** 桌面的错误过一道 IPC 只剩文字。 */
const tooLarge = (e: unknown): boolean => (e as { status?: number })?.status === 413 || /\b(413|TOO_LARGE)\b/.test(String((e as Error)?.message ?? ''))
const toldFull = new Set<string>()
/** 表大到一份也放不下:这次打开应用期间只说一次。答案留在服务端。 */
function tellFull(t: CloudTableRef): void {
  const key = `${t.vaultId} ${t.path}`
  if (toldFull.has(key)) return
  toldFull.add(key)
  emitAmadeusToast({ text: translate('formintake.full', { name: t.path.split('/').pop()!.replace(/\.db$/i, '') }), level: 'error' })
}

let running: Promise<void> | null = null
/** 名下有没有问卷。没有就不必隔一分钟问一次。 */
let live = false
export function pullForms(): Promise<void> {
  return (running ??= pull().catch(() => { /* 断网、没登录、旧服务端:下一轮再来 */ }).finally(() => { running = null }))
}
async function pull(): Promise<void> {
  const collab = window.amadeusCollab
  if (!collab?.pendingResponses) return
  const who = account(), r = await collab.pendingResponses()
  live = r.live
  void tellWriter(collab, r, who).catch(() => {}) // 送不成不耽误并表,下一轮再送
  for (const { vaultId, path } of r.pending) await intakeTable({ vaultId, path }).catch(() => {}) // 一张表没并成不影响别的
}

const WRITER_KEY = 'forsion.form.writer'
/** 现在登录的是哪台服务端上的哪个账号(编号里带着服务端地址)。手机端没有编号,用地址加用户名。还不知道时是空的。 */
const account = (): string => {
  const a = useApp.getState().authInfo
  return a?.accountId ?? (a?.username ? `${a.cloudUrl}::${a.username}` : '')
}
const writerNow = (): string => JSON.stringify({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...formColumnNames() })
let telling: Promise<void> | null = null
/** 服务端替主人写表时要用的时区和两个列名。服务端还没有就送;有了,只在这台设备的时区或界面语言变了时再送,
 *  几台设备各在各的时区时才不会互相改来改去。送过什么按账号记在本机,不知道是哪个账号就不记。
 *  上一次还没回来时不送第二次,回来后值变了再送一次。旧服务端不带 writer,不送。 */
async function tellWriter(collab: NonNullable<Window['amadeusCollab']>, r: { live: boolean; pending: unknown[]; writer?: boolean }, who: string): Promise<void> {
  if (typeof r.writer !== 'boolean' || !collab.setFormWriter || (!r.live && !r.pending.length) || telling || account() !== who) return
  const now = writerNow(), key = `${WRITER_KEY}:${who}`
  const remember = (value: string): void => { if (who) try { localStorage.setItem(key, value) } catch { /* 记不住就当没变过 */ } }
  let last: string | null = null
  if (who) try { last = localStorage.getItem(key) } catch { /* 同上 */ }
  if (r.writer && (last === null || last === now)) { if (last === null) remember(now); return }
  const send = async (value: string): Promise<void> => { await collab.setFormWriter!(JSON.parse(value)); remember(value) }
  telling = (async () => {
    await send(now)
    const next = writerNow()
    if (next !== now && account() === who) await send(next)
  })()
  try { await telling } finally { telling = null }
}

const EVERY_MS = 60_000, FOCUS_GAP_MS = 10_000
let installed = false
/** 桌面、手机、网页共用:启动后、切回窗口时、改动发布后各来一次,有问卷时每分钟一次。 */
export function installFormIntake(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  let last = 0
  const run = (gap = 0): void => {
    if (document.visibilityState === 'hidden' || Date.now() - last < gap) return
    last = Date.now()
    void pullForms()
  }
  window.setTimeout(run, 5000)
  window.addEventListener('focus', () => run(FOCUS_GAP_MS))
  window.addEventListener('amadeus:shares-changed', () => { live = true; run() })
  window.setInterval(() => { if (live) run() }, EVERY_MS)
}
