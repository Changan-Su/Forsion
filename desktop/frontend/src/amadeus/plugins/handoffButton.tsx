/** ctx.handoff.mountButton 的那颗按钮和它旁边、下面的两句话。规矩在 handoff.ts。 */
import { useEffect, useSyncExternalStore, type ReactElement } from 'react'
import { mountHostReact, useUserPress } from '@lcl/components'
import { HostLocaleProvider, registerMessages, useI18n } from '../../i18n'
import type { HandoffInterrupted } from '../../../../shared/pluginHandoff'
import { titleAt, type Failure, type TargetState } from './handoff'
import { vocabIcon } from './pluginIcon'
import { pluginText } from './pluginText'
import type { PluginHandoffOffer } from './types'
import './pluginParts.css'

registerMessages({
  'handoff.missing': { zh: '要用 {name}，还没装', en: 'Needs {name}, which is not installed' },
  'handoff.old': { zh: '装着的 {name} 太旧，接不住', en: 'The installed {name} is too old for this' },
  'handoff.off': { zh: '{name} 停用了', en: '{name} is turned off' },
  'handoff.stuck': { zh: '{name} 没有跑起来', en: '{name} is not running' },
  'handoff.do.missing': { zh: '安装 {name}', en: 'Install {name}' },
  'handoff.do.old': { zh: '更新 {name}', en: 'Update {name}' },
  'handoff.do.off': { zh: '启用 {name}', en: 'Turn on {name}' },
  'handoff.do.stuck': { zh: '查看 {name}', en: 'Check {name}' },
  'handoff.copying': { zh: '正在拷 {n}/{m}', en: 'Copying {n} of {m}' },
  'handoff.why.gone': { zh: '文件已经不在了', en: 'the file is gone' },
  'handoff.why.refused': { zh: '不是这里的文件', en: 'the file is not from here' },
  'handoff.why.changed': { zh: '拷的途中被改动或移走了', en: 'something was changed or moved during the copy' },
  'handoff.why.full': { zh: '磁盘满了', en: 'the disk is full' },
  'handoff.why.library_changed': { zh: '途中换了智库', en: 'another library was opened' },
  'handoff.why.stopped': { zh: '插件中途停了', en: 'a plugin was stopped' },
  'handoff.why.receiver': { zh: '{name} 没能接住', en: '{name} could not take it' },
  'handoff.why.failed': { zh: '出错了：{detail}', en: 'something went wrong: {detail}' },
  'handoff.no_library': { zh: '还没有打开智库。先打开一个本机智库，再点一次。', en: 'No library is open. Open one on this computer, then try again.' },
  'handoff.cloud': { zh: '现在打开的是云端智库，这一步要在本机智库里做。', en: 'An online library is open. This works in a library on this computer.' },
  'handoff.busy': { zh: '另一次还没拷完，等它做完再点。', en: 'Another copy is still running. Try again when it is done.' },
  // list = 没过去的那几个
  'handoff.failed': { zh: '{list}没拷过去：{why}。', en: '{list} could not be copied: {why}.' },
  'handoff.failedAll': { zh: '没做成：{why}。', en: 'That did not work: {why}.' },
  'handoff.clean': { zh: '{name} 里没有新建东西，原来的文件没动。', en: ' Nothing was created in {name}, and the original files are unchanged.' },
  'handoff.cut': { zh: '上次还没拷完 Forsion 就关了，{list}都没过去，拷了一半的已经清掉。可以再点一次。', en: 'Forsion closed before the last copy finished. {list} did not make it, and the partial copy was removed. You can try again.' },
  'handoff.left': { zh: '「{folder}」可能还留着这次拷的东西，请看一眼。', en: ' “{folder}” may still hold something from this copy, so please have a look.' },
  'handoff.quoted': { zh: '「{x}」', en: '“{x}”' },
  'handoff.sep': { zh: '、', en: ', ' },
  'handoff.more': { zh: '等 {n} 个', en: ' and {n} more' },
})

export interface ButtonHost {
  /** 目标插件此刻接不接得住;变了叫 cb。 */
  state(offer: PluginHandoffOffer): TargetState
  watch(cb: () => void): () => void
  run(offer: PluginHandoffOffer, onStep: (done: number) => void): Promise<Failure | null>
  /** 带用户去能解决的地方:没装、太旧 → 插件商店;停用、没在跑 → 这个插件自己的设置页(开关和原因在那里)。 */
  solve(offer: PluginHandoffOffer, state: Exclude<TargetState, 'ready'>): void
  interrupted(offer: PluginHandoffOffer): Promise<HandoffInterrupted | null>
  /** 同一个地方的同一颗按钮(插件 + 对话 + 目标)。卸了再挂、换到别的视图,拷到哪了、上次为什么没成都还在。 */
  key(offer: PluginHandoffOffer): string
}
interface Now { step?: number; files?: number; said?: Failure; cut?: HandoffInterrupted; offer?: PluginHandoffOffer }
const states = new Map<string, Now>()
const listeners = new Set<() => void>()
const put = (key: string, now: Now): void => { states.set(key, now); for (const f of [...listeners]) f() }
const subscribe = (cb: () => void): (() => void) => { listeners.add(cb); return () => { listeners.delete(cb) } }
const EMPTY: Now = {}
/** 一次只跑一个:拷完一个再说下一个。 */
let running = false

type Tr = ReturnType<typeof useI18n>['t']
function listOf(titles: string[], t: Tr): string {
  const quoted = titles.slice(0, 3).map((x) => t('handoff.quoted', { x }))
  return quoted.join(t('handoff.sep')) + (titles.length > 3 ? t('handoff.more', { n: titles.length }) : '')
}
function sayFailure(f: Failure, offer: PluginHandoffOffer, name: string, t: Tr): string {
  const left = f.left ? t('handoff.left', { folder: f.left }) : ''
  if (f.code === 'no_library' || f.code === 'cloud' || f.code === 'busy') return t(`handoff.${f.code}`) + left
  // 这几样是收的插件自己走错了步骤
  if (['unfinished', 'exists', 'bad_request'].includes(f.code)) f = { ...f, code: 'receiver' }
  const known = ['gone', 'refused', 'changed', 'full', 'library_changed', 'stopped', 'receiver'].includes(f.code)
  const why = known ? t(`handoff.why.${f.code}`, { name }) : t('handoff.why.failed', { detail: f.message || f.code })
  return (f.files.length ? t('handoff.failed', { list: listOf(f.files.map((i) => titleAt(offer, i)), t), why }) : t('handoff.failedAll', { why })) + (left || t('handoff.clean', { name }))
}

function HandoffButton({ host, offer }: { host: ButtonHost; offer: PluginHandoffOffer }): ReactElement {
  const { t } = useI18n()
  const key = host.key(offer), name = offer.to.name
  // 一个都没有时先不提缺哪个插件:这时还用不上它
  const empty = !offer.files.length
  const state = useSyncExternalStore(host.watch, () => (empty ? 'ready' : host.state(offer)))
  const now = useSyncExternalStore(subscribe, () => states.get(key) ?? EMPTY)
  useEffect(() => {
    // 只说一次:回来时按钮已经卸了也记下,再挂上时看得到
    void host.interrupted(offer).then((cut) => { if (cut && !states.get(key)?.files) put(key, { cut }) }, () => {})
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const busy = now.step !== undefined
  const press = useUserPress(() => {
    if (state !== 'ready') { host.solve(offer, state); return }
    if (busy || empty) return
    if (running) { put(key, { said: { code: 'busy', message: '', files: [], left: null }, offer }); return }
    running = true
    const files = offer.files.length
    put(key, { step: 0, files, offer })
    void host.run(offer, (step) => put(key, { step, files, offer }))
      .catch((e): Failure => ({ code: 'failed', message: String((e as Error)?.message || e), files: [], left: null }))
      .then((said) => { running = false; put(key, said ? { said, offer } : {}) })
  })
  const Icon = vocabIcon(offer.icon)
  const line = state === 'ready' ? pluginText(offer.note) : t(`handoff.${state}`, { name })
  // 上次没成之后又加进来别的文件:那句话说的已经不是现在这一批了。还留着东西的照说
  const had = (now.offer?.files ?? []).map((f) => JSON.stringify(f)), moved = !now.said?.left && offer.files.some((f) => !had.includes(JSON.stringify(f)))
  const said = now.said ? moved ? '' : sayFailure(now.said, now.offer ?? offer, name, t)
    : now.cut ? t('handoff.cut', { list: listOf(now.cut.titles, t) }) + (now.cut.left ? t('handoff.left', { folder: now.cut.left }) : '') : ''
  return <>
    <div className="plugin-handoff" data-part="send" data-handoff-state={state}>
      {line && <span className="plugin-handoff-note">{line}</span>}
      <button ref={press} type="button" className={`plugin-handoff-btn${offer.look === 'main' ? ' is-main' : ''}`} data-handoff-button="" disabled={state === 'ready' && (busy || empty)} aria-busy={busy || undefined}>
        {Icon && state === 'ready' && <Icon size={14} />}
        <span>{state !== 'ready' ? t(`handoff.do.${state}`, { name }) : busy ? t('handoff.copying', { n: Math.min(now.step! + 1, now.files!), m: now.files! }) : pluginText(offer.label)}</span>
      </button>
    </div>
    {said && <div key={said} className="plugin-handoff-said" role="status" data-part="said" data-motion="enter">{said}</div>}
  </>
}

export function mountHandoffButton(el: HTMLElement, host: ButtonHost, offer: PluginHandoffOffer, onDispose?: () => void): { show(offer: PluginHandoffOffer): void; dispose(): void } {
  const tree = (o: PluginHandoffOffer): ReactElement => <HostLocaleProvider><HandoffButton key={host.key(o)} host={host} offer={o} /></HostLocaleProvider>
  const m = mountHostReact(el, tree(offer), onDispose)
  return { show: (o) => m.render(tree(o)), dispose: m.dispose }
}
