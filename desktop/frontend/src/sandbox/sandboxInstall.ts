/**
 * 插件沙箱「装没装进用户那份 Forsion」的共用文案与判断(11-28 方案 A):对话卡、右栏卡、Coding Studio 面板、沙箱窗口顶条读同一份。
 * 状态真源在主进程(electron/pluginSandbox.ts sandboxInstalledState:逐文件比对 plugins/<id> 与沙箱目录),这里只管怎么说。
 *
 * 12-06 起也管被测的是插件拓展(状态 addon 不为空)时怎么说:拓展不给「安装」(装进 plugins/ 的不算本机做的,读原插件的数据会被拒),
 * 被测文件夹是造物项目就给「在 Forsion 中加载」—— 和造物 Sandbox 面板「我的 Forsion」那一档同一条路(setDevLoad)。
 * 12-18 起(插件拓展第 5 期第 5 步):拓展带工具或技能、用户那份开着「拓展的工具和技能」(状态 addonInstall)时,安装按钮对它放开 ——
 * 工具和技能只认装进插件文件夹的那份;「加载」照旧只管界面那一半。装好后主进程撤下它的开发副本。
 */
import { useEffect, useRef, useState } from 'react'
import type { SandboxAddon, SandboxInstalled } from '../../../../tangu-agent/src/contracts/pluginSandbox'
import { reloadDevPlugin } from '../amadeus/plugins/devSandbox'
import { registerMessages } from '../i18n'
// 「在 Forsion 中加载」用造物那颗按钮的同一个词条(studio.sandbox.load),对话卡可能比造物先挂上,这里先注册
import '../views/coding/studioMessages'

registerMessages({
  'sandbox.inst.tag': { zh: '已安装', en: 'Installed' },
  'sandbox.inst.tagOpen': { zh: '已安装 · 沙箱开着', en: 'Installed · sandbox open' },
  'sandbox.inst.same': { zh: '已装进你的 Forsion：{name} {version}，和沙箱里是同一份', en: 'In your Forsion: {name} {version}, the same files as the sandbox' },
  'sandbox.inst.older': { zh: '你的 Forsion 里装的是旧的一份{version}，沙箱里改过 {n} 个文件', en: 'Your Forsion has an older copy{version}; {n} files changed in the sandbox' },
  'sandbox.inst.store': {
    zh: '你的 Forsion 里已经另装了这个插件{version}（多半来自商店）。要装这份，先在「设置 › 插件」卸载那份',
    en: 'Your Forsion already has this plugin installed separately{version} (usually from the store). To install this copy, uninstall that one in Settings › Plugins first',
  },
  'sandbox.inst.update': { zh: '更新到我的 Forsion', en: 'Update in my Forsion' },
  'sandbox.inst.updateShort': { zh: '更新', en: 'Update' },
  'sandbox.inst.installedShort': { zh: '已安装', en: 'Installed' },
  'sandbox.inst.installedTip': { zh: '你的 Forsion 里装的就是这一份', en: 'Your Forsion has exactly this copy' },
  'sandbox.inst.open': { zh: '在我的 Forsion 打开', en: 'Open in my Forsion' },
  'sandbox.inst.close': { zh: '关闭沙箱', en: 'Close sandbox' },
  'sandbox.inst.openSettings': { zh: '打开插件设置', en: 'Open plugin settings' },
  'sandbox.inst.after.open': { zh: '沙箱还开着，可以接着试；关掉沙箱不影响已经装好的那份。', en: 'The sandbox is still open, so you can keep trying it; closing it does not touch the installed copy.' },
  'sandbox.inst.after.closed': { zh: '沙箱已经关了。要再测，点「重新启动」；插件改过之后这里会出现「更新」。', en: 'The sandbox is closed. Start it again to test more; after you change the plugin, Update shows up here.' },
  'sandbox.inst.err.store': { zh: '没装上：你的 Forsion 里已经另装了这个插件，先在「设置 › 插件」卸载那份再装。', en: 'Not installed: your Forsion already has this plugin installed separately. Uninstall it in Settings › Plugins, then install again.' },
  'sandbox.inst.err.same': { zh: '你的 Forsion 里装的就是这一份，不用再装。', en: 'Your Forsion already has exactly this copy.' },
  'sandbox.inst.err.changed': { zh: '确认的时候沙箱换了插件，没有装。再点一次安装。', en: 'The sandbox switched plugins while you were confirming, so nothing was installed. Try again.' },
  'sandbox.inst.err.noSandbox': { zh: '沙箱已经停了，先重新启动再装。', en: 'The sandbox has stopped. Start it again, then install.' },
  'sandbox.inst.err.other': { zh: '没装上：{error}', en: 'Not installed: {error}' },
  'sandbox.rcpt.doneTitle': { zh: '已装进你的 Forsion', en: 'Installed in your Forsion' },
  'sandbox.rcpt.doneBody': {
    zh: '{name} {version}，和沙箱里这份是同一份。沙箱还开着，可以接着试；改了插件文件，这里会变成「更新」。',
    en: '{name} {version}, the same files as the sandbox. The sandbox stays open so you can keep trying it; when you change the plugin files, this turns into Update.',
  },
  'sandbox.rcpt.doneBodyPlain': {
    zh: '{name} {version} 已经装好。沙箱还开着，可以接着试；改了插件之后再装一次就是更新。',
    en: '{name} {version} is installed. The sandbox stays open so you can keep trying it; install again after you change the plugin to update it.',
  },
  'sandbox.rcpt.reinstall': { zh: '重新安装', en: 'Install again' },
  'sandbox.rcpt.failTitle': { zh: '没装上', en: 'Not installed' },
  'sandbox.rcpt.ok': { zh: '知道了', en: 'Got it' },
  // ── 被测的是插件拓展(12-06)──
  'sandbox.addon.on': { zh: '拓展，叠在 {base}{version} 上', en: 'Add-on on top of {base}{version}' },
  'sandbox.addon.railOn': { zh: '叠在 {base}{version} 上 · 控制台 {errors} 错', en: 'On top of {base}{version} · {errors} console errors' },
  'sandbox.addon.noBase': {
    zh: '没找到原插件 {base}：你的 Forsion 里没装它，拓展没有东西可叠，不会启动',
    en: 'Base plugin {base} not found: it is not installed in your Forsion, so the add-on has nothing to sit on and does not start',
  },
  'sandbox.addon.switchOff': {
    zh: '你的 Forsion 没开「插件拓展」，加载了也不会跑。在「设置 › 插件 › 已安装插件」里打开，再重启 Forsion',
    en: 'Plugin add-ons is off in your Forsion, so the add-on will not run even after loading. Turn it on in Settings › Plugins › Installed plugins, then restart Forsion',
  },
  'sandbox.addon.railSwitchOff': { zh: '没开「插件拓展」：设置 › 插件 › 已安装插件，打开后重启', en: 'Plugin add-ons is off: turn it on in Settings › Plugins › Installed plugins, then restart' },
  'sandbox.addon.notCreation': {
    zh: '拓展不用安装，要从造物项目里加载：在造物里打开它的项目，点「{load}」',
    en: 'Add-ons are not installed; load them from a Creations project: open its project in Creations and choose {load}',
  },
  'sandbox.addon.trust': {
    zh: '加载 = 把这份开发副本放进你正在用的 Forsion：跑在你的真智库上，和已安装插件同权。',
    en: 'Loading puts this development copy into the Forsion you are using: it runs on your real notes with the same rights as installed plugins.',
  },
  'sandbox.addon.loaded': { zh: '已在你的 Forsion 中加载这份开发副本', en: 'This development copy is loaded in your Forsion' },
  'sandbox.addon.loadErr': { zh: '没加载上：{error}', en: 'Not loaded: {error}' },
  'sandbox.addon.engineHint': {
    zh: '这个拓展带着给 Tangu 的工具或技能。「在 Forsion 中加载」只加载界面；要让 Tangu 用上，点「安装到我的 Forsion」，装好后开发副本会撤下。装好的拓展不算本机做的：它的界面那一半读不到原插件另存的数据，要读得由它带的工具去读。',
    en: 'This add-on brings tools or skills for Tangu. Load into Forsion only loads its UI; to let Tangu use them, choose Install in my Forsion, which takes down the development copy. An installed add-on does not count as made on this device: its UI half cannot read the saved data of the plugin it extends; reading that data is left to the tool it brings.',
  },
  // 沙箱窗口的安装回执卡:装的是带工具 / 技能的拓展时多这一行。装上的代价这句的正本在 tangu-agent/src/contracts/addonInstallCopy.ts
  // (字典要能静态取值,这里只能照抄;sandboxAddonUi.test.ts 核对逐字一致)
  'sandbox.rcpt.addonCost': { zh: '装好的拓展不算本机做的：它的界面那一半读不到原插件另存的数据，要读得由它带的工具去读。', en: 'An installed add-on does not count as made on this device: its UI half cannot read the saved data of the plugin it extends; reading that data is left to the tool it brings.' },
  'sandbox.inst.devCopyKept': {
    zh: '装好了，但这个拓展的开发副本没能撤下（加载名单没写成），它会继续遮住装好的这份，工具和技能还用不上。',
    en: 'Installed, but the development copy of this add-on could not be taken down (the list of loaded copies was not updated). It keeps covering the installed copy, so its tools and skills are not available yet.',
  },
  'sandbox.addon.halfDone': { zh: '已标记加载，但这次重载没成功：{error}。再点一次加载重试。', en: 'Marked as loaded, but the reload did not finish: {error}. Choose Load again to retry.' },
})

type T = (key: string, vars?: Record<string, string | number>) => string

/** 版本号前面带个空格塞进句子里(没有版本就整段省掉)。 */
const ver = (v: string): string => (v ? ` ${v}` : '')

/** 卡片上的事实行;none / unknown / 没有 = 不说。 */
export function installedFact(inst: SandboxInstalled | null | undefined, name: string, t: T): { kind: 'ok' | 'warn'; text: string } | null {
  if (!inst) return null
  if (inst.state === 'same') return { kind: 'ok', text: t('sandbox.inst.same', { name, version: inst.version }) }
  if (inst.state === 'older') return { kind: 'warn', text: t('sandbox.inst.older', { version: ver(inst.version), n: inst.changed }) }
  if (inst.state === 'store') return { kind: 'warn', text: t('sandbox.inst.store', { version: ver(inst.version) }) }
  return null
}

/** 安装按钮该怎么摆:hidden = 不给装(另装着一份,换成「打开插件设置」);done = 装的就是这一份。 */
export type InstallButton = 'install' | 'update' | 'done' | 'blocked'
export function installButton(inst: SandboxInstalled | null | undefined): InstallButton {
  if (inst?.state === 'same') return 'done'
  if (inst?.state === 'older') return 'update'
  if (inst?.state === 'store') return 'blocked'
  return 'install'
}

/** 被测拓展带工具 / 技能、用户那份开着「拓展的工具和技能」:安装按钮对它放开(状态 addonInstall,12-18 起;老桌面没有 = 不放开)。 */
export function addonInstallable(st: { addon?: SandboxAddon | null; addons?: SandboxAddon[] | null; addonInstall?: boolean } | null | undefined): boolean {
  return statusAddons(st).length > 0 && st?.addonInstall === true
}

/** 安装之后给人看的话(主进程的英文原文只在 code = error / addon 时带上)。取消 / 成功 = '';拓展装上了但开发副本没撤下 = 那句提醒。 */
export function installErrorText(r: { ok: boolean; code?: string; error?: string; cancelled?: boolean; devCopyKept?: boolean }, t: T): string {
  if (r.ok && r.devCopyKept) return t('sandbox.inst.devCopyKept')
  if (r.ok || r.cancelled) return ''
  if (r.code === 'store') return t('sandbox.inst.err.store')
  if (r.code === 'same') return t('sandbox.inst.err.same')
  if (r.code === 'changed') return t('sandbox.inst.err.changed')
  if (r.code === 'no_sandbox') return t('sandbox.inst.err.noSandbox')
  return r.error ? t('sandbox.inst.err.other', { error: r.error.slice(0, 300) }) : ''
}

// ── 被测的是插件拓展(12-06)──

/** 「拓展要从造物项目里加载」:按钮名插造物那颗按钮的词条(studio.sandbox.load),不另写一份。 */
export const addonNotCreationText = (t: T): string => t('sandbox.addon.notCreation', { load: t('studio.sandbox.load') })

/** 沙箱子进程在「原插件没装」时写进 setupError 的那句(英文,给模型读;sandboxWindow.ts 用它拼)。
 *  卡片对拓展另说一句人话(sandbox.addon.noBase),认出这句就不再原样摆一遍。 */
export const addonBaseMissingText = (base: string): string =>
  `this add-on extends "${base}", but no plugin with that id is installed in the sandbox (the user's own Forsion has none to copy), so it has nothing to sit on and does not start`

/** 状态里被测拓展的全部原插件(12-09 起 addons;老桌面没有 addons → 回落 addon;普通插件 = [])。 */
export function statusAddons(st: { addon?: SandboxAddon | null; addons?: SandboxAddon[] | null } | null | undefined): SandboxAddon[] {
  if (!st) return []
  return st.addons?.length ? st.addons : st.addon ? [st.addon] : []
}

/** 子进程写进 setupError 的就是「某个原插件没拷进来」那句(卡片上另说人话,不再原样摆一遍)。适配拓展缺的可能是第二个(12-09)。 */
export function isAddonBaseMissingError(st: { setupError?: string | null; addon?: SandboxAddon | null; addons?: SandboxAddon[] | null } | null | undefined): boolean {
  return !!st?.setupError && statusAddons(st).some((a) => !a.found && st.setupError === addonBaseMissingText(a.base))
}

/** 拓展在卡片上的事实行:叠在谁上面(没找到原插件 = 坏);用户那份没开「插件拓展」= 警告。拓展没有自己的视图是正常的,不报。
 *  给一个列表(状态的 addons,适配拓展两项;12-09)= 逐个原插件一行,开关的警告只出一次;给单个 = 和以前一样。 */
export function addonFacts(addon: SandboxAddon | readonly SandboxAddon[], t: T): Array<{ kind: 'ok' | 'warn' | 'bad'; text: string }> {
  const list: readonly SandboxAddon[] = Array.isArray(addon) ? addon : [addon as SandboxAddon]
  const out: Array<{ kind: 'ok' | 'warn' | 'bad'; text: string }> = list.map((a) => (a.found
    ? { kind: 'ok' as const, text: t('sandbox.addon.on', { base: a.base, version: ver(a.version) }) }
    : { kind: 'bad' as const, text: t('sandbox.addon.noBase', { base: a.base }) }))
  if (list.some((a) => a.hostSwitch === false)) out.push({ kind: 'warn', text: t('sandbox.addon.switchOff') })
  return out
}

/** 「在 Forsion 中加载 / 卸载」的核心两步(造物 Sandbox 面板「我的 Forsion」那一档和沙箱卡片共用这一份):
 *  先改宿主的 devLoad 授权(products:update,全应用唯一的写口),再强制重载这个开发副本。
 *  flagged = 授权已经落盘:重载那半失败时,界面不能再当它「没加载」(重试只要再重载)。 */
export async function setDevLoad(productId: string, pluginId: string, next: boolean): Promise<{ ok: boolean; flagged: boolean; error: string }> {
  const update = window.tangu?.productsUpdate
  if (!update) return { ok: false, flagged: false, error: 'products bridge unavailable' }
  let flagged = false
  try {
    await update(productId, { devLoad: next })
    flagged = true
    await reloadDevPlugin(pluginId)
    return { ok: true, flagged, error: '' }
  } catch (e) {
    return { ok: false, flagged, error: String((e as Error)?.message || e) }
  }
}

export interface AddonLoad {
  /** 被测文件夹是不是造物项目(按用户那份 Forsion 的登记判);null = 还没问到 / 这一端问不了。 */
  creation: boolean | null
  /** 这份开发副本已经加载进用户那份(造物的 devLoad 授权在)。 */
  loaded: boolean
  busy: boolean
  /** 没加载上 / 只加载了一半的话(给人看);有话时「在 Forsion 中加载」留着当重试。 */
  error: string
  load(): Promise<void>
}

/** 一个目标(插件 id + 目录)上的加载状态。目标一换(卡片换了沙箱 / 停了),上一个目标的状态一概不算 —— 渲染时按 target 对不上就当空的。 */
interface LoadState {
  target: string
  creation: boolean | null
  loaded: boolean
  busy: boolean
  /** 存词条键和原文,渲染时再翻:中途切了界面语言也跟着变。 */
  err: { key: 'sandbox.addon.loadErr' | 'sandbox.addon.halfDone'; detail: string } | null
}
const blank = (target: string): LoadState => ({ target, creation: null, loaded: false, busy: false, err: null })

/** 拓展的「在 Forsion 中加载」。active = 卡片此刻要摆这颗按钮(被测的是拓展、沙箱没停):这时才只读地问一次「是不是造物」,
 *  是造物才取产物看 devLoad(products:ensure 对造物是幂等的读,不是造物的目录它不铸身份)。别处加载 / 卸载了(主进程向每个窗口广播)重问;
 *  加载做完也重问一次,以那时的授权为准(做的工夫里别处卸载了,不拿这次的结果盖回去)。
 *  ponytail: 只加载了一半(授权写上、重载失败)只有点的那张卡知道;另一张卡读到授权在,会说「已加载」—— 两张卡共用一份状态再改。 */
export function useAddonLoad(dir: string, pluginId: string, active: boolean, t: T): AddonLoad {
  const tg = typeof window !== 'undefined' ? window.tangu : undefined
  const target = active && dir && pluginId ? `${pluginId}\n${dir}` : ''
  const [state, setState] = useState<LoadState>(() => blank(''))
  const [nonce, setNonce] = useState(0)
  const targetRef = useRef(target)
  targetRef.current = target
  const cur = state.target === target ? state : blank(target)
  // 只写属于 at 的那份;状态还是上一个目标的、而 at 就是当前目标时换成 at 的。过时目标回来的结果(换走之后才做完的加载)一律丢掉
  const on = (at: string, patch: Partial<LoadState>) => setState((s) => (s.target === at ? { ...s, ...patch } : at === targetRef.current ? { ...blank(at), ...patch } : s))
  useEffect(() => {
    if (!target || !tg?.onDevPluginsChanged) return
    return tg.onDevPluginsChanged((c) => { if (Array.isArray(c?.pluginIds) && c.pluginIds.includes(pluginId)) setNonce((n) => n + 1) })
  }, [target, pluginId, tg])
  useEffect(() => {
    if (!target || !tg?.productsIsCreation) return
    let alive = true
    void (async () => {
      const yes = await tg.productsIsCreation!(dir).catch(() => false)
      const p = yes && tg.productsEnsure ? await tg.productsEnsure(dir).catch(() => null) : null
      if (alive) on(target, { creation: yes, loaded: p?.devLoad === true })
    })()
    return () => { alive = false }
  }, [target, tg, nonce]) // eslint-disable-line react-hooks/exhaustive-deps -- dir 已在 target 里
  const load = async (): Promise<void> => {
    const at = target
    if (!at || cur.busy || cur.creation !== true || !tg?.productsEnsure) return
    on(at, { busy: true, err: null })
    let err: LoadState['err'] = null
    try {
      const p = await tg.productsEnsure(dir)
      if (!p) { on(at, { busy: false, creation: false }); return }
      const r = await setDevLoad(p.id, p.pluginId ?? pluginId, true)
      if (!r.ok) err = { key: r.flagged ? 'sandbox.addon.halfDone' : 'sandbox.addon.loadErr', detail: r.error.slice(0, 300) }
    } catch (e) {
      err = { key: 'sandbox.addon.loadErr', detail: String((e as Error)?.message || e).slice(0, 300) }
    }
    on(at, { busy: false, err })
    if (targetRef.current === at) setNonce((n) => n + 1)
  }
  return { creation: cur.creation, loaded: cur.loaded, busy: cur.busy, error: cur.err ? t(cur.err.key, { error: cur.err.detail }) : '', load }
}
