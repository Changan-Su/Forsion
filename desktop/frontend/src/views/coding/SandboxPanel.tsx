/** Sandbox 面板两档(2026-10-23 插件沙箱方案 A):
 *  · 隔离沙箱(缺省):另起一份独立的 Forsion 只装这个插件(electron/pluginSandbox.ts),状态 / 证据从那边来;
 *  · 我的 Forsion:开发加载器,不是隔离环境。它把项目文件夹里的插件直接加载进**正在运行的这个** Forsion:真应用、用户的真笔记库、
 *    与已安装插件同权。所以「加载」按钮上方那段话不可折叠、不可关闭 —— 用户按下去之前必须看见。
 *  证据(setup 抛错 / 视图 mount 抛错 / 这个插件自己的 console)收在这里,一键带回对话。 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, AppWindow, Download, FlaskConical, Loader2, Play, RefreshCw, RotateCcw, RotateCw, Settings, ShieldAlert, Square, SquareArrowOutUpRight, Trash2 } from 'lucide-react'
import { addonFacts, addonInstallable, addonNotCreationText, installButton, installErrorText, installedFact, setDevLoad, statusAddons, useAddonLoad } from '../../sandbox/sandboxInstall'
import { sandboxUiStorage } from '../../services/pluginSandboxSurface'
import { clearDevPluginLogs, reloadDevPlugin, useDevPluginState } from '@amadeus/plugins/devSandbox'
import { useI18n } from '../../i18n'
import { hiddenSpaceForAgent, hiddenSpaceName, hiddenSpaceReason, useHiddenSpacesOf, useRegisteredViews } from '../../pluginSpaceHealth'
import { useCodeStudio } from '../../stores/codeStudioStore'
import { isNearBottom, isolatedSandboxPrompt, sandboxPrompt } from './sandboxModel'
import { normPath } from './studioModel'
import type { ProductSummary } from '../../../../shared/products'
import type { PluginSandboxState } from '../../types'
import './studioMessages'

/** 隔离沙箱的实时状态(没有沙箱控制面的端 = null)。
 * ponytail: 对话里的沙箱卡(views/chat2/PluginSandboxCard.tsx)有同样的一份 —— 卡片在 Tangu 界面那边,共用就得跨 tangu-boundary 加依赖。 */
function useLiveSandbox(): PluginSandboxState | null {
  const api = window.tangu?.pluginSandbox
  const [live, setLive] = useState<PluginSandboxState | null>(null)
  useEffect(() => {
    if (!api) return
    let alive = true
    void api.state().then((s) => { if (alive) setLive(s) }, () => {})
    const off = api.onChanged((s) => setLive(s))
    return () => { alive = false; off() }
  }, [api])
  return live
}

export type SandboxState = 'unavailable' | 'unloaded' | 'active' | 'blocked' | 'failed'
type Busy = 'load' | 'unload' | 'reload' | null

export interface SandboxPanelProps {
  root: string
  product: ProductSummary | null
  onPrompt(text: string, plan?: boolean): void
  /** 宿主的 devLoad 标志改过之后重新读一次产物(上层据此决定还提不提 Sandbox / 热重载)。 */
  onProductChanged(): void
}

type Tier = 'isolated' | 'mine'

export function SandboxPanel(props: SandboxPanelProps) {
  const { t } = useI18n()
  const iso = !!window.tangu?.pluginSandbox
  // 已经在「我的 Forsion」里加载着的项目,打开面板先看那一档(它的状态与卸载按钮在那边)
  const [tier, setTier] = useState<Tier>(() => (iso && props.product?.devLoad !== true ? 'isolated' : 'mine'))
  const tiers = iso ? (
    <div className="csu-sandbox-tiers" role="group">
      {(['isolated', 'mine'] as const).map((k) => (
        <button key={k} type="button" aria-pressed={tier === k} data-tier={k} onClick={() => setTier(k)}>
          {t(k === 'isolated' ? 'studio.sandbox.tierIsolated' : 'studio.sandbox.tierMine')}
        </button>
      ))}
    </div>
  ) : null
  return tier === 'isolated' && iso ? <IsolatedSandbox {...props} tiers={tiers} /> : <DevLoadSandbox {...props} tiers={tiers} />
}

function IsolatedSandbox({ root, product, onPrompt, onProductChanged, tiers }: SandboxPanelProps & { tiers: ReactNode }) {
  const { t } = useI18n()
  const api = window.tangu!.pluginSandbox!
  const live = useLiveSandbox()
  const [busy, setBusy] = useState<'start' | 'stop' | 'reset' | 'install' | null>(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const pluginId = product?.kind === 'plugin' ? product.pluginId ?? null : null
  const mine = !!live?.running && normPath(live.dir || '') === normPath(root)
  // 被测的是插件拓展(状态 addon 不为空):装进 plugins/ 的拓展读不了原插件的数据,所以不给安装 / 更新,
  // 给「在 Forsion 中加载」—— 和沙箱卡片同一份 useAddonLoad / setDevLoad(= 「我的 Forsion」那一档的加载)。
  // 找不到原插件:那一行已经说了不会启动,加载这一整块都不摆。
  const addon = mine ? live?.status?.addon ?? null : null
  // 适配拓展(12-09)两个原插件:逐个出事实行;任一个没找到就不给加载
  const addons = mine ? statusAddons(live?.status) : []
  const load = useAddonLoad(root, pluginId ?? '', !!addon && addons.every((a) => a.found), t)
  const loadAddon = async () => {
    await load.load()
    if (normPath(useCodeStudio.getState().activeProject || '') === normPath(root)) onProductChanged()
  }
  if (!pluginId) {
    return <div className="csu-panel-body csu-sandbox" data-sandbox-state="unavailable">
      {tiers}<p className="csu-hint" role="status">{t('studio.sandbox.notPlugin')}</p>
    </div>
  }
  const st = mine ? live?.status ?? null : null
  const other = live?.running && !mine ? live.name || live.pluginId || '' : ''
  const state = !mine ? 'unloaded' : !st || st.state === 'starting' ? 'starting' : st.state === 'running' ? 'active' : st.state === 'blocked' ? 'blocked' : 'failed'
  const label = state === 'unloaded' ? t('studio.sandbox.isoIdle') : t(`sandbox.card.${st?.state ?? 'starting'}`)
  const act = async (what: NonNullable<typeof busy>) => {
    if (busy) return
    setBusy(what); setError('')
    try {
      const r = what === 'start' ? await api.exec('start', { dir: root }, { reveal: true, ui: { storage: sandboxUiStorage() } })
        : what === 'reset' ? await api.reset()
          : what === 'install' ? await api.install()
            : (await api.stop(), { ok: true })
      if (what === 'install') {
        setError(installErrorText(r, t))
        // 装的是拓展:主进程撤下了它的开发副本(加载授权变了),让上层重读产物
        if ('addon' in r && r.addon && normPath(useCodeStudio.getState().activeProject || '') === normPath(root)) onProductChanged()
      }
      else if (!r.ok && !('cancelled' in r && r.cancelled) && r.error) setError(r.error)
    } finally { setBusy(null) }
  }
  const spin = (k: typeof busy, icon: ReactNode) => (busy === k ? <Loader2 size={13} className="csx-spin" /> : icon)
  // 用户那份 Forsion 里装没装这一份(11-28):已安装就不给再装,改过了叫「更新」,另装着一份就指到插件设置
  // 拓展带工具 / 技能、用户那份开着「拓展的工具和技能」(12-18 起):也给安装 / 更新(工具和技能装进去才进 Tangu)
  const addonInst = !!addon && addonInstallable(st)
  const inst = mine && (!addon || addonInst) ? (live?.installed ?? st?.installed ?? null) : null
  const ib = installButton(inst)
  const instFact = installedFact(inst, live?.name || pluginId, t)
  return <div className="csu-panel-body csu-sandbox" data-sandbox-tier="isolated" data-sandbox-state={state} data-plugin-id={pluginId}>
    <section className="csu-sandbox-head">
      {tiers}
      <p className="csu-sandbox-status" role="status"><strong data-sandbox-state-label><FlaskConical size={12} /> {label}</strong>
        <span>{other ? t('studio.sandbox.isoOther', { name: other }) : t(mine ? 'studio.sandbox.isoRunningHint' : 'studio.sandbox.isoIdleHint')}</span></p>
      {addon && addonFacts(addons, t).map((f, i) => <p key={`${f.kind}-${i}`} className={f.kind === 'bad' ? 'csu-error' : 'csu-hint'} role="status" data-sandbox-addon={f.kind === 'ok' ? 'base' : f.kind === 'bad' ? 'no-base' : 'switch'}>{f.text}</p>)}
      {state === 'active' && st && (!addon || st.views.length > 0) && <p className="csu-hint" role="status" data-sandbox-views={st.views.length}>
        {st.views.length ? t('plugins.registeredViews', { list: st.views.join(t('common.listSep')) }) : t('plugins.registeredViewsNone')}
      </p>}
      {st?.hiddenSpaces.map((h) => <p key={h.slug} className="csu-hint" role="status" data-sandbox-space-hidden>{t('plugins.spaceHidden.badge')} · {h.slug}: {h.reason}</p>)}
      {st?.blocked && <p className="csu-hint" role="status">{t('studio.sandbox.blockedOther', { reason: st.blocked })}</p>}
      {instFact && <p className="csu-hint" role="status" data-sandbox-installed={inst?.state}>{instFact.text}</p>}
      {load.creation === false && <p className="csu-hint" role="status" data-sandbox-addon="not-creation">{addonNotCreationText(t)}</p>}
      {load.creation && load.loaded && !load.error && <p className="csu-hint" role="status" data-sandbox-addon="loaded">{t('sandbox.addon.loaded')}</p>}
      {/* 按下「在 Forsion 中加载」之前必须读到(「我的 Forsion」那一档长段的短版;长段开头是「这不是隔离沙箱」,放在这一档里自相矛盾) */}
      {load.creation && (!load.loaded || !!load.error) && <p className="csu-sandbox-trust" data-sandbox-trust><ShieldAlert size={14} aria-hidden="true" /><span>{t('sandbox.addon.trust')}</span></p>}
      {addonInst && ib !== 'done' && <p className="csu-hint" role="status" data-sandbox-addon="engine">{t('sandbox.addon.engineHint')}</p>}
      <div className="csu-sandbox-actions">
        {!mine
          ? <button type="button" className="csu-primary" data-action="sandbox-iso-start" disabled={busy !== null} onClick={() => void act('start')}>
            {spin('start', <Play size={13} />)}{t(busy === 'start' ? 'studio.sandbox.isoStarting' : 'studio.sandbox.isoStart')}
          </button>
          : <>
            <button type="button" className="csu-primary" data-action="sandbox-iso-open" onClick={() => void api.show()}><AppWindow size={13} />{t('sandbox.card.open')}</button>
            <button type="button" data-action="sandbox-iso-reset" disabled={busy !== null} onClick={() => void act('reset')}>{spin('reset', <RotateCcw size={13} />)}{t('sandbox.card.reset')}</button>
            <button type="button" data-action="sandbox-iso-stop" disabled={busy !== null} onClick={() => void act('stop')}>{spin('stop', <Square size={13} />)}{t('studio.sandbox.isoStop')}</button>
            {addon && (load.creation && (!load.loaded || !!load.error) && !(addonInst && ib === 'done')
              ? <button type="button" data-action="sandbox-iso-addon-load" disabled={load.busy} onClick={() => void loadAddon()}>{load.busy ? <Loader2 size={13} className="csx-spin" /> : <Play size={13} />}{t(load.busy ? 'studio.sandbox.loading' : 'studio.sandbox.load')}</button>
              : null)}
            {addon && !addonInst ? null
              : ib === 'done' ? <button type="button" data-action="sandbox-iso-open-mine" onClick={() => void api.openInstalled(pluginId)}><SquareArrowOutUpRight size={13} />{t('sandbox.inst.open')}</button>
              : ib === 'blocked' ? <button type="button" data-action="sandbox-iso-plugin-settings" onClick={() => void api.openInstalled(pluginId, true)}><Settings size={13} />{t('sandbox.inst.openSettings')}</button>
                : <button type="button" data-action="sandbox-iso-install" disabled={busy !== null} onClick={() => void act('install')}>{spin('install', ib === 'update' ? <RefreshCw size={13} /> : <Download size={13} />)}{t(ib === 'update' ? 'sandbox.inst.update' : 'sandbox.card.install')}</button>}
          </>}
      </div>
      {!!error && <p className="csu-error" role="alert" data-sandbox-error="action">{error}</p>}
      {!!load.error && <p className="csu-error" role="alert" data-sandbox-error="addon-load">{load.error}</p>}
    </section>

    <section className="csu-sandbox-evidence">
      {!!st?.setupError && <div className="csu-sandbox-block" data-sandbox-error="setup">
        <h3>{t('studio.sandbox.setupError')}</h3><pre>{st.setupError}</pre>
      </div>}
      {!!st?.mountErrors.length && <div className="csu-sandbox-block" data-sandbox-error="mount">
        <h3>{t('studio.sandbox.mountErrors')}</h3>
        <ul>{st.mountErrors.map((item, i) => <li key={`${item.view}:${i}`}><AlertCircle size={13} /><code>{item.view}</code><span>{item.message}</span></li>)}</ul>
      </div>}
      <div className="csu-sandbox-block csu-sandbox-logs">
        <h3>{t('studio.sandbox.console')}</h3>
        {!st?.logs.length
          ? <p className="csu-hint">{t('studio.sandbox.noEvidence')}</p>
          : <ol aria-label={t('studio.sandbox.console')}>
            {st.logs.map((item, index) => <li key={index} data-sandbox-log data-level={item.level}><span>{item.level}</span><span>{item.text}</span></li>)}
          </ol>}
      </div>
    </section>

    <div className="csu-sandbox-send">
      <input aria-label={t('studio.sandbox.note')} placeholder={t('studio.sandbox.note')} maxLength={500} value={note} onChange={e => setNote(e.target.value)} />
      <button type="button" className="csu-primary" data-action="sandbox-iso-send" disabled={!mine} onClick={() => onPrompt(isolatedSandboxPrompt(pluginId, note), false)}>{t('studio.sandbox.isoSend')}</button>
    </div>
  </div>
}

function DevLoadSandbox({ root, product, onPrompt, onProductChanged, tiers }: SandboxPanelProps & { tiers: ReactNode }) {
  const { t, locale } = useI18n()
  const devLoad = product?.devLoad === true
  // 清单被写坏(kind 退成 unknown)而授权还在:照样要看得到报错、卸得掉 —— pluginId 取宿主随授权存下的那个。
  // **开启**仍只认真插件项目:devLoad 为 false 时这里只剩 kind === 'plugin' 一条路(主进程也再拒一次)。
  const pluginId = product && (product.kind === 'plugin' || devLoad) ? product.pluginId ?? null : null
  const dev = useDevPluginState(pluginId)
  const views = useRegisteredViews(pluginId)
  const hidden = useHiddenSpacesOf(pluginId)
  const [busy, setBusy] = useState<Busy>(null)
  const [error, setError] = useState('')
  /** 标志位已经写进去了、但那次重载没成功:重试只重跑重载,绝不再写一次标志。 */
  const [reloadPending, setReloadPending] = useState(false)
  const [note, setNote] = useState('')
  const mounted = useRef(true)
  // 加载 / 卸载 / 重载共用一把锁:busy 这个 state 要等下一次渲染才拦得住按钮,同一帧里的第二次点击靠它。
  const inFlight = useRef(false)
  const logList = useRef<HTMLOListElement>(null)
  const stick = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  // 只有原本就贴着底才跟着新输出走;用户往上翻看历史时不许把他拽回去。
  useEffect(() => {
    const element = logList.current
    if (element && stick.current) element.scrollTop = element.scrollHeight
  }, [dev.logs.length])
  const onScroll = useCallback(() => {
    const element = logList.current
    if (element) stick.current = isNearBottom(element.scrollTop, element.scrollHeight, element.clientHeight)
  }, [])

  const bridge = window.tangu
  const canLoad = !!bridge?.productsUpdate && !!product && !!pluginId
  const state: SandboxState = !canLoad ? 'unavailable'
    : dev.blocked ? 'blocked'
      : dev.setupError ? 'failed'
        : dev.loaded && dev.active ? 'active' : 'unloaded'
  // 这个面板可以在项目切走之后还活着(命令面板开的临时面板)。落盘动作回来之后一律先确认还是同一个项目。
  const current = () => mounted.current && normPath(useCodeStudio.getState().activeProject || '') === normPath(root)

  const runReload = async (kind: Busy): Promise<void> => {
    if (!pluginId || inFlight.current) return
    inFlight.current = true
    setBusy(kind); setError('')
    try {
      await reloadDevPlugin(pluginId)
      if (mounted.current) setReloadPending(false)
    } catch (e) {
      if (mounted.current) { setError(String((e as Error).message || e)); setReloadPending(true) }
    } finally { inFlight.current = false; if (mounted.current) setBusy(null) }
  }
  /** 加载 / 卸载 = 先改宿主的标志,再重载插件,最后让上层重新读产物。
   *  重载那半失败也必须回报上层:标志已经落盘了,界面继续显示「未加载」才是真的危险。 */
  const apply = async (next: boolean): Promise<void> => {
    if (!product || !pluginId || !bridge?.productsUpdate || inFlight.current) return
    inFlight.current = true
    setBusy(next ? 'load' : 'unload'); setError(''); setReloadPending(false)
    let flagged = false
    try {
      // 两步(先改标志、再强制重载)和沙箱卡片上拓展的「在 Forsion 中加载」共用一份(sandbox/sandboxInstall.ts setDevLoad)
      const r = await setDevLoad(product.id, pluginId, next)
      flagged = r.flagged
      if (!r.ok && mounted.current) { setError(r.error); setReloadPending(flagged) }
    } finally {
      inFlight.current = false
      if (flagged && current()) onProductChanged()
      if (mounted.current) setBusy(null)
    }
  }

  if (!canLoad) {
    return <div className="csu-panel-body csu-sandbox" data-sandbox-state="unavailable">
      {tiers}<p className="csu-hint" role="status">{t(bridge?.productsUpdate ? 'studio.sandbox.notPlugin' : 'studio.sandbox.unavailable')}</p>
    </div>
  }
  const stateLabel = state === 'active' ? t('studio.sandbox.stateActive')
    : state === 'blocked' ? t('studio.sandbox.stateBlocked')
      : state === 'failed' ? t('studio.sandbox.stateFailed') : t('studio.sandbox.stateUnloaded')
  const stateHint = state === 'active' ? t('studio.sandbox.activeHint')
    : state === 'blocked' ? (dev.blocked === 'dev-fileext' ? t('studio.sandbox.blockedFileext')
      : dev.blocked === 'api' ? t('studio.sandbox.blockedApi')
        : dev.blocked === 'minApp' ? t('studio.sandbox.blockedMinApp')
          : t('studio.sandbox.blockedOther', { reason: dev.blockedReason || dev.blocked || '' }))
      : state === 'failed' ? t('studio.sandbox.failedHint') : t('studio.sandbox.unloadedHint')
  const evidence = {
    pluginId: pluginId, setupError: dev.setupError, mountErrors: dev.mountErrors, logs: dev.logs,
    ...(state === 'active' ? { views, hiddenSpaces: hidden.map(h => hiddenSpaceForAgent(pluginId, h)) } : {}),
  }
  const empty = !dev.setupError && !dev.mountErrors.length && !dev.logs.length

  return <div className="csu-panel-body csu-sandbox" data-sandbox-state={state} data-plugin-id={pluginId}>
    <section className="csu-sandbox-head">
      {tiers}
      <p className="csu-sandbox-status" role="status"><strong data-sandbox-state-label>{stateLabel}</strong><span>{stateHint}</span></p>
      {/* 宿主自己的记录:这次加载注册了哪些视图。「没报错、一个视图都没有」= 注册代码没被执行到,光看控制台看不出来。 */}
      {state === 'active' && <p className="csu-hint" role="status" data-sandbox-views={views.length}>
        {views.length ? t('plugins.registeredViews', { list: views.join(t('common.listSep')) }) : t('plugins.registeredViewsNone')}
      </p>}
      {hidden.map(h => <p key={h.slug} className="csu-hint" role="status" data-sandbox-space-hidden title={h.detail}>
        {t('plugins.spaceHidden.badge')} · {hiddenSpaceName(h, locale)}: {hiddenSpaceReason(t, pluginId, h)}
      </p>)}
      {!devLoad && product?.devLoadStale && <p className="csu-hint" role="status" data-sandbox-stale>{t('studio.sandbox.staleGrant')}</p>}
      {dev.shadowsInstalled && <p className="csu-hint" data-sandbox-shadow>{t('studio.sandbox.shadow')}</p>}
      {/* 不可关闭、不可折叠:这是按下「加载」之前必须读到的那一段。 */}
      <p className="csu-sandbox-trust" data-sandbox-trust><ShieldAlert size={14} aria-hidden="true" /><span>{t('studio.sandbox.trust')}</span></p>
      <div className="csu-sandbox-actions">
        {devLoad
          ? <button type="button" data-action="sandbox-unload" disabled={busy !== null} onClick={() => void apply(false)}>
            {busy === 'unload' ? <Loader2 size={14} className="csx-spin" /> : <Square size={13} />}{t(busy === 'unload' ? 'studio.sandbox.unloading' : 'studio.sandbox.unload')}
          </button>
          : <button type="button" className="csu-primary" data-action="sandbox-load" disabled={busy !== null || state === 'blocked'} onClick={() => void apply(true)}>
            {busy === 'load' ? <Loader2 size={14} className="csx-spin" /> : <Play size={13} />}{t(busy === 'load' ? 'studio.sandbox.loading' : 'studio.sandbox.load')}
          </button>}
        {devLoad && <button type="button" data-action="sandbox-reload" disabled={busy !== null} onClick={() => void runReload('reload')}>
          <RotateCw size={13} className={busy === 'reload' ? 'csx-spin' : ''} />{t(busy === 'reload' ? 'studio.sandbox.reloading' : 'studio.sandbox.reload')}
        </button>}
      </div>
      {!!error && <p className="csu-error" role="alert" data-sandbox-error="action">{error}
        {reloadPending && <button type="button" data-action="sandbox-retry" disabled={busy !== null} onClick={() => void runReload('reload')}>{t('studio.sandbox.retry')}</button>}
      </p>}
      {reloadPending && <p className="csu-hint" data-sandbox-halfdone>{t('studio.sandbox.halfDone')}</p>}
    </section>

    <section className="csu-sandbox-evidence">
      {!!dev.setupError && <div className="csu-sandbox-block" data-sandbox-error="setup">
        <h3>{t('studio.sandbox.setupError')}</h3><pre>{dev.setupError}</pre>
      </div>}
      {dev.mountErrors.length > 0 && <div className="csu-sandbox-block" data-sandbox-error="mount">
        <h3>{t('studio.sandbox.mountErrors')}</h3>
        <ul>{dev.mountErrors.map(item => <li key={`${item.viewId}:${item.at}`}><AlertCircle size={13} /><code>{item.viewId}</code><span>{item.message}</span></li>)}</ul>
      </div>}
      <div className="csu-sandbox-block csu-sandbox-logs">
        <h3>{t('studio.sandbox.console')}</h3>
        {empty
          ? <p className="csu-hint">{t('studio.sandbox.noEvidence')}</p>
          : <ol ref={logList} onScroll={onScroll} aria-label={t('studio.sandbox.console')}>
            {dev.logs.map((item, index) => <li key={`${item.at}:${index}`} data-sandbox-log data-level={item.level}><span>{item.level}</span><span>{item.text}</span></li>)}
          </ol>}
      </div>
    </section>

    <div className="csu-sandbox-send">
      <input aria-label={t('studio.sandbox.note')} placeholder={t('studio.sandbox.note')} maxLength={500} value={note} onChange={e => setNote(e.target.value)} />
      <button type="button" className="csu-primary" data-action="sandbox-send" onClick={() => onPrompt(sandboxPrompt({ ...evidence, note }), false)}>{t('studio.sandbox.send')}</button>
      <button type="button" data-action="sandbox-clear" disabled={!dev.logs.length} onClick={() => clearDevPluginLogs(pluginId)}><Trash2 size={13} />{t('studio.sandbox.clear')}</button>
    </div>
  </div>
}

export default SandboxPanel
