/**
 * 问卷答案并进多维表。服务端只收着答案,写表由主人的客户端做(表文件只有一个写者:dbStore)。
 *
 * 一轮:问哪些表有没并入的 → 当前库里打得开的那几张逐张来 → 领一批(服务端占住 5 分钟)→ 经 dbStore 写进去 →
 * 落盘后重读一次,进度到了才告诉服务端「已并入」。中间任何一步没把握就停:答案还在服务端,下一轮再来,
 * mergeResponses 重放不会多出行。
 *
 * ⚠️ 表读不出、文件不在、有没落盘的改动时一律不写。别拿空表接着往下走。
 */
import { mergeResponses } from '@amadeus-shared/db/formView'
import { registerMessages, translate } from '../../i18n'
import { localOfShared } from '../../stores/sharePath'
import { newRowCells } from '../blocks/database/propertyTypes'
import { amadeus } from '../api'
import { dbBusy, useDbStore } from './dbStore'
import { fileReferenceKey } from './fileIdentity'
import { usePageStore } from './pageStore'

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

const refOf = (path: string): string => fileReferenceKey(path, path)

/** 并一张表。回并进去并确认了几份。 */
export async function intakeTable(cloudPath: string, path: string): Promise<number> {
  const collab = window.amadeusCollab
  if (!collab?.claimResponses || !collab.ackResponses) return 0
  const store = useDbStore.getState, ref = refOf(path)
  const gen = store().gen
  await store().load(path, path)
  if (store().entries[ref]?.status !== 'ok' || dbBusy(ref)) return 0
  const { responses, hideIn } = await collab.claimResponses(cloudPath, deviceId())
  // 领的这会儿可能切了库、表被删了:条目换了就不写
  if (!responses.length || store().gen !== gen || store().entries[ref]?.status !== 'ok') return 0
  const names = formColumnNames()
  store().mutate(ref, (d) => mergeResponses(d, responses, names, { hideIn, stamp: newRowCells }))
  await store().flushAll()
  if (store().gen !== gen || dbBusy(ref)) return 0
  const disk = await amadeus.readDatabase(path, path)
  if (disk.status !== 'ok') return 0
  const done = responses.filter((r) => r.seq <= (disk.data.intake?.[r.token] ?? 0)).map((r) => r.id)
  if (done.length) await collab.ackResponses(done)
  return done.length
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
  for (const { path } of r.pending) {
    const local = localOfShared(path)
    if (local) await intakeTable(path, local).catch(() => {}) // 一张表没并成不影响别的
  }
}

const EVERY_MS = 60_000, FOCUS_GAP_MS = 10_000
let installed = false
/** 桌面、手机、网页共用:启动后、切回窗口时、切库后、发布问卷后各来一次,有问卷时每分钟一次。 */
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
  usePageStore.subscribe((s, p) => { if (s.vaultRoot !== p.vaultRoot && s.vaultRoot) window.setTimeout(run, 2000) })
}
