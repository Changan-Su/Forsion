/**
 * 问卷答案并进多维表。服务端只收着答案,写表由主人开着的客户端做。
 *
 * 写的是云端那份,不管当前打开的是哪个库、有没有同步到本机:读到什么版本就只在那个版本上写(序号、内容、文件编号都要对上),
 * 写成功才告诉服务端「已并入」。打开着的表和本机的副本按平常的外部改动跟上来。
 * 中间任何一步没把握就停:答案还在服务端,下一轮再来,mergeResponses 重放不会多出行。
 *
 * ⚠️ 表读不出、解析不了时一律不写。别拿空表接着往下走。
 */
import { mergeResponses } from '@amadeus-shared/db/formView'
import { parseDb, serializeDb } from '@amadeus-shared/db/schema'
import { registerMessages, translate } from '../../i18n'
import type { CloudTableRef } from '../../types'
import { newRowCells } from '../blocks/database/propertyTypes'

registerMessages({
  'formintake.time': { zh: '提交时间', en: 'Submitted at' },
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
  const { responses, hideIn } = await collab.claimResponses(target, deviceId())
  if (!responses.length) return 0
  for (let tries = 0; tries < MAX_CONFLICTS; tries++) {
    const file = await collab.readCloudTable(target)
    const parsed = parseDb(file.content)
    if (!parsed.ok) return 0
    const next = mergeResponses(parsed.data, responses, formColumnNames(), { hideIn, stamp: newRowCells })
    // 没变 = 上一轮其实写进去了,只差确认
    if (next !== parsed.data && !(await collab.writeCloudTable(target, serializeDb(next), file))) continue
    const done = responses.filter((r) => r.seq <= (next.intake?.[r.token] ?? 0)).map((r) => r.id)
    await collab.ackResponses(done)
    return done.length
  }
  return 0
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
  const r = await collab.pendingResponses()
  live = r.live
  for (const { vaultId, path } of r.pending) await intakeTable({ vaultId, path }).catch(() => {}) // 一张表没并成不影响别的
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
