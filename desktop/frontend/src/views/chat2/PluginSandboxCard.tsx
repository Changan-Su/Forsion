/**
 * 对话里的沙箱卡(任务卡一族):plugin_sandbox start / reset 成功后替掉那一行工具调用。
 * 历史形状来自工具结果末尾嵌的 <sandbox-status>;桌面上再订主进程的实时状态(同一个插件还在跑就用实时的)。
 * 手机 / 网页没有沙箱控制面:只读结果,提示到电脑上打开。插件说的话(名字、报错、视图名)一律当纯文本渲染。
 */
import { useEffect, useState } from 'react'
import { AppWindow, CircleAlert, CircleCheck, Download, FlaskConical, Loader2, PackageCheck, Play, Power, RefreshCw, RotateCcw, Settings, SquareArrowOutUpRight, TriangleAlert } from 'lucide-react'
import type { ToolEvent } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { registerMessages, useI18n } from '../../i18n'
import { extractSandboxStatus, type SandboxInstalled, type SandboxStatus } from '../../../../../tangu-agent/src/contracts/pluginSandbox'
import { addonFacts, addonInstallable, addonNotCreationText, installButton, installErrorText, installedFact, isAddonBaseMissingError, statusAddons, useAddonLoad } from '../../sandbox/sandboxInstall'
import './pluginSandboxCard.css'

registerMessages({
  'sandbox.card.title': { zh: '沙箱：{name} {version}', en: 'Sandbox: {name} {version}' },
  'sandbox.card.isolated': { zh: '隔离数据 · 未登录', en: 'Isolated data · signed out' },
  'sandbox.card.starting': { zh: '启动中', en: 'Starting' },
  'sandbox.card.running': { zh: '运行中', en: 'Running' },
  'sandbox.card.failed': { zh: '启动失败', en: 'Failed to load' },
  'sandbox.card.blocked': { zh: '被宿主拦下', en: 'Blocked by the host' },
  'sandbox.card.stopped': { zh: '已停止', en: 'Stopped' },
  'sandbox.card.views': { zh: '加载正常，注册了视图 {list}', en: 'Loaded; registered views {list}' },
  'sandbox.card.noViews': { zh: '加载没报错，但一个视图也没注册', en: 'Loaded without an error, but registered no views' },
  'sandbox.card.hidden': { zh: 'Space {slug} 没有显示', en: 'Space {slug} is hidden' },
  'sandbox.card.console': { zh: '控制台 {errors} 条错误、{warns} 条警告', en: 'Console: {errors} errors, {warns} warnings' },
  'sandbox.card.about': {
    zh: '这份 Forsion 是独立的：自己的空智库、未登录，不碰你的笔记。可以打开窗口亲手试，有问题点窗口里的「报告问题」。',
    en: 'This Forsion is separate: its own empty vault, signed out, and it never touches your notes. Open the window to try it yourself; use Report a problem there if something is off.',
  },
  'sandbox.card.elsewhere': { zh: '沙箱跑在你的电脑上。要上手试，请到电脑上打开沙箱窗口。', en: 'The sandbox runs on your computer. To try it yourself, open the sandbox window there.' },
  'sandbox.card.open': { zh: '打开沙箱窗口', en: 'Open sandbox window' },
  'sandbox.card.reset': { zh: '重置数据', en: 'Reset data' },
  'sandbox.card.install': { zh: '安装到我的 Forsion', en: 'Install in my Forsion' },
  'sandbox.card.restart': { zh: '重新启动', en: 'Start again' },
})

/** 沙箱控制面的实时状态(形状跟着全局 window.tangu 的声明走,不为一个类型跨 tangu-boundary 引宿主的 types.ts)。 */
type LiveSandbox = Awaited<ReturnType<NonNullable<NonNullable<Window['tangu']>['pluginSandbox']>['state']>>

export const isSandboxCardTool = (ev: ToolEvent): boolean =>
  ev.name === 'plugin_sandbox' && ev.done && !ev.isError && !!extractSandboxStatus(ev.result)

/** 用户那份桌面 Forsion 的沙箱实时状态(其余端 = null)。
 * ponytail: Coding Studio 的 SandboxPanel 里有同样的一份 —— 卡片在 Tangu 界面这边,共用一份就得跨 tangu-boundary 加依赖,十行不值得。 */
function useLiveSandbox(): LiveSandbox | null {
  const api = window.tangu?.pluginSandbox
  const [live, setLive] = useState<LiveSandbox | null>(null)
  useEffect(() => {
    if (!api) return
    let alive = true
    void api.state().then((s) => { if (alive) setLive(s) }, () => {})
    const off = api.onChanged((s) => setLive(s))
    return () => { alive = false; off() }
  }, [api])
  return live
}

/** 沙箱停了以后,这份插件目录装没装进用户那份(主进程比对;没在跑的沙箱没有实时状态可读)。live 变了(装完 / 停了)重问一次。 */
function useInstalledOf(dir: string, ask: boolean, live: LiveSandbox | null): SandboxInstalled | null | undefined {
  const api = window.tangu?.pluginSandbox
  const [v, setV] = useState<SandboxInstalled | null | undefined>(undefined)
  // 只在「跑没跑 / 装没装」变了时重问:状态广播很勤(切窗口都发),每张历史卡都去比一遍目录太费
  const key = `${live?.running ?? ''}|${live?.pluginId ?? ''}|${JSON.stringify(live?.installed ?? null)}`
  useEffect(() => {
    if (!ask || !api?.installedOf || !dir) return
    let alive = true
    void api.installedOf(dir).then((r) => { if (alive) setV(r) }, () => {})
    return () => { alive = false }
  }, [api, dir, ask, key])
  return ask ? v : undefined
}

export function PluginSandboxCard({ event }: { event: ToolEvent }) {
  const { t } = useI18n()
  const api = window.tangu?.pluginSandbox
  const live = useLiveSandbox()
  const [busy, setBusy] = useState<'reset' | 'install' | 'start' | 'stop' | null>(null)
  const [note, setNote] = useState('')
  const saved = extractSandboxStatus(event.result)
  const mine = !!saved && !!live?.running && live.pluginId === saved.pluginId && live.dir === saved.dir
  // 装没装:在跑的那份看实时状态;停了的问主进程;手机 / 网页只有工具结果里存的那份
  const asked = useInstalledOf(saved?.dir ?? '', !!api && !mine, live)
  const st: SandboxStatus | null = (mine && live?.status) || saved
  const state = api && live && !mine ? 'stopped' : st?.state
  // 被测的是拓展(12-06):不给「安装到我的 Forsion」、也不看装没装 —— 装进 plugins/ 的拓展不算本机做的,读原插件的数据会被拒
  // (12-18 起带工具 / 技能、开关开着的例外,见 addonInst);
  // 只对此刻在跑的这一个沙箱(mine)问一次「是不是造物」,是就给「在 Forsion 中加载」(和造物那颗同一条路);历史卡不问
  const addon = st?.addon ?? null
  // 适配拓展(12-09)两个原插件:addons 逐个;老状态没有 addons 回落 addon
  const addons = statusAddons(st)
  // 找不到原插件(适配拓展:任一个):那一行已经说了不会启动和原因,不再给「在 Forsion 中加载」(两个相反的信号),加载这一整块都不摆
  const load = useAddonLoad(saved?.dir ?? '', saved?.pluginId ?? '', !!api && !!addon && addons.every((a) => a.found) && mine && state !== 'stopped', t)
  // 拓展带工具 / 技能、用户那份开着「拓展的工具和技能」(12-18 起):在跑的这一张也给「安装到我的 Forsion」,工具和技能装进去才进 Tangu
  const addonInst = !!addon && mine && addonInstallable(st)
  if (!saved || !st || !state) return null
  const inst = addon && !addonInst ? null : mine ? (live?.installed ?? live?.status?.installed ?? null) : asked !== undefined ? asked : saved.installed
  const done = installButton(inst) === 'done'
  const tag = done ? (state === 'stopped' ? t('sandbox.inst.tag') : t('sandbox.inst.tagOpen'))
    : { starting: t('sandbox.card.starting'), running: t('sandbox.card.running'), failed: t('sandbox.card.failed'), blocked: t('sandbox.card.blocked'), stopped: t('sandbox.card.stopped') }[state]
  const run = async (what: 'reset' | 'install' | 'start' | 'stop') => {
    if (!api || busy) return
    setBusy(what); setNote('')
    try {
      if (what === 'install') {
        // 装好以后卡片自己会从实时状态变成「已安装」,不再记一行只在内存里的字
        setNote(installErrorText(await api.install(), t))
      } else if (what === 'stop') {
        await api.stop()
      } else {
        // 不带主题键:主进程用上次带来的那份(工具调用每次都带)
        const r = what === 'reset' ? await api.reset() : await api.exec('start', { dir: saved.dir }, { reveal: true })
        if (!r.ok && r.error) setNote(r.error)
      }
    } finally { setBusy(null) }
  }
  const facts: Array<{ kind: 'ok' | 'warn' | 'bad'; text: string }> = []
  const instFact = installedFact(inst, st.name, t)
  if (instFact) facts.push(instFact)
  if (st.blocked) facts.push({ kind: 'bad', text: st.blocked })
  // 拓展没找到原插件:子进程写进 setupError 的那句英文是给模型的,卡片下面另说一句人话(addonFacts),这里不重复
  if (st.setupError && !isAddonBaseMissingError(st)) facts.push({ kind: 'bad', text: st.setupError })
  for (const m of st.mountErrors.slice(0, 2)) facts.push({ kind: 'bad', text: `${m.view}: ${m.message}` })
  if (addon) {
    // 拓展没有自己的视图是正常的:视图那一行换成「叠在谁上面」;有自己的视图才照旧列出来
    facts.push(...addonFacts(addons, t))
    if (st.views.length && !st.blocked && !st.setupError && state !== 'starting') facts.push({ kind: 'ok', text: t('sandbox.card.views', { list: st.views.join(', ') }) })
    if (load.loaded && !load.error) facts.push({ kind: 'ok', text: t('sandbox.addon.loaded') })
  } else if (!st.blocked && !st.setupError && state !== 'starting') {
    facts.push(st.views.length ? { kind: 'ok', text: t('sandbox.card.views', { list: st.views.join(', ') }) } : { kind: 'warn', text: t('sandbox.card.noViews') })
  }
  for (const h of st.hiddenSpaces.slice(0, 2)) facts.push({ kind: 'warn', text: t('sandbox.card.hidden', { slug: h.slug }) })
  if (st.errorCount || st.warnCount) facts.push({ kind: st.errorCount ? 'bad' : 'warn', text: t('sandbox.card.console', { errors: st.errorCount, warns: st.warnCount }) })
  const Icon = { ok: CircleCheck, warn: TriangleAlert, bad: CircleAlert }
  const btn = installButton(inst)
  const spin = (w: typeof busy, icon: React.ReactNode) => (busy === w ? <Loader2 size={13} className="spin" /> : icon)
  const openMine = <button type="button" className="primary" onClick={() => void api?.openInstalled(st.pluginId)}><SquareArrowOutUpRight size={13} />{t('sandbox.inst.open')}</button>
  return (
    <div className="t2-tasks" data-sandbox-card={event.id}>
      <div className="t2-taskcard sbx-card">
        <div className="t2-taskcard-head">
          <FlaskConical size={14} />
          <b>{t('sandbox.card.title', { name: st.name, version: st.version })}</b>
          <span className={`t2-taskcard-tag sbx-tag-${state === 'running' ? 'run' : state === 'starting' ? 'run' : state === 'stopped' ? 'off' : 'bad'}`}>{tag}</span>
          <span className="t2-taskcard-expire">{t('sandbox.card.isolated')}</span>
        </div>
        {!!facts.length && (
          <div className="sbx-facts">
            {facts.map((f, i) => { const I = f === instFact && f.kind === 'ok' ? PackageCheck : f === instFact ? RefreshCw : Icon[f.kind]; return <div key={i} className={`sbx-fact ${f.kind}`}><I size={13} /><span>{f.text}</span></div> })}
          </div>
        )}
        <div className="t2-taskcard-tldr">{!api ? t('sandbox.card.elsewhere') : done ? t(state === 'stopped' ? 'sandbox.inst.after.closed' : 'sandbox.inst.after.open') : t('sandbox.card.about')}</div>
        {!!note && <div className="t2-taskcard-note">{note}</div>}
        {api && addon && mine && state !== 'stopped' && !(addonInst && done) && (load.creation === false
          ? <div className="t2-taskcard-note" data-sandbox-addon="not-creation">{addonNotCreationText(t)}</div>
          : load.creation && (!load.loaded || !!load.error) && <div className="t2-taskcard-note" data-sandbox-addon="trust">{t('sandbox.addon.trust')}</div>)}
        {addonInst && !done && state !== 'stopped' && <div className="t2-taskcard-note" data-sandbox-addon="engine">{t('sandbox.addon.engineHint')}</div>}
        {!!load.error && <div className="t2-taskcard-note" data-sandbox-addon="error">{load.error}</div>}
        {api && (
          <div className="t2-taskcard-actions">
            {done && state === 'stopped' ? <>
              {openMine}
              <button type="button" disabled={!!busy} onClick={() => void run('start')}>{spin('start', <Play size={13} />)}{t('sandbox.card.restart')}</button>
            </> : done ? <>
              {openMine}
              <button type="button" onClick={() => void api.show()}><AppWindow size={13} />{t('sandbox.card.open')}</button>
              <button type="button" disabled={!!busy} onClick={() => void run('stop')}>{spin('stop', <Power size={13} />)}{t('sandbox.inst.close')}</button>
            </> : state === 'stopped'
              ? <button type="button" className="primary" disabled={!!busy} onClick={() => void run('start')}>{spin('start', <Play size={13} />)}{t('sandbox.card.restart')}</button>
              : <>
                <button type="button" className="primary" onClick={() => void api.show()}><AppWindow size={13} />{t('sandbox.card.open')}</button>
                <button type="button" disabled={!!busy} onClick={() => void run('reset')}>{spin('reset', <RotateCcw size={13} />)}{t('sandbox.card.reset')}</button>
                {addon && (load.creation && (!load.loaded || !!load.error)
                  ? <button type="button" data-action="sandbox-addon-load" disabled={load.busy} onClick={() => void load.load()}>{load.busy ? <Loader2 size={13} className="spin" /> : <Play size={13} />}{t('studio.sandbox.load')}</button>
                  : null)}
                {addon && !addonInst ? null
                  : btn === 'blocked'
                  ? <button type="button" onClick={() => void api.openInstalled(st.pluginId, true)}><Settings size={13} />{t('sandbox.inst.openSettings')}</button>
                  : <button type="button" disabled={!!busy} onClick={() => void run('install')}>{spin('install', btn === 'update' ? <RefreshCw size={13} /> : <Download size={13} />)}{t(btn === 'update' ? 'sandbox.inst.update' : 'sandbox.card.install')}</button>}
              </>}
          </div>
        )}
      </div>
    </div>
  )
}
