/**
 * 「个人」和组织的 Unit 在渲染层的那一半,只在主窗里跑:
 *   · 个人那份把自己的外观和语言报给主进程,转给收着的组织 Unit;
 *   · 主进程要这边把窗口交给另一份时(点了那边的通知、关掉了组织的窗口),带上外观去切;
 *   · 组织的 Unit:第一次打开时从商店装好商业版,并把「能用了没有」报给个人那份。
 *
 * 商业版只自动装一次。装过以后用户自己卸了、停用了,都照他的来。
 */
import { BOOT_ACTIVE_SPACE_ID, switchSpace, useSpaceStore } from '@lcl/engine'
import { usePluginStore } from '@amadeus/plugins/pluginStore'
import { businessPlugin, businessSpace, useBusinessPlace } from './businessPlace'
import { currentUnitLook, localUnitName, switchToUnit, useLocalUnits } from './components/localUnits'
import { registerMessages, translate } from './i18n'
import { ipcErrorText } from './ipcError'
import { confirmNeededOf } from './services/marketCollected'
import { installMarket } from './services/marketService'
import { resolveStartupLanding } from './spaces'
import { useApp } from './stores/appStore'
import { notifyApp } from './stores/notificationStore'
import { pluginSpaceOwner, useSpaceProgress } from './stores/spaceProgress'

/** 商店里商业版的条目 id。 */
const BUSINESS_ITEM_ID = 'b2ead7c2-6dbd-4223-9812-e18532407131'
/** 装好过一次。 */
const SET_UP_KEY = 'forsion_org_unit_business'
/** 商业版自己记「上次在哪个组织」的键(插件 src/state.ts):先写好,这一份一打开就是它的组织。 */
const PLUGIN_ORG_KEY = 'forsion-business.org'
/** 告诉过用户个人这边的入口搬走了。 */
const MOVED_TOLD_KEY = 'forsion_business_moved_told'
const RETRY_MS = 10 * 60_000

registerMessages({
  'orgUnit.business.failed': { zh: '没能装好商业版：{error}', en: "Couldn't install Business: {error}" },
  'orgUnit.business.confirm': { zh: '商业版要你确认一下才能安装。', en: 'Business needs your confirmation before it can be installed.' },
  'orgUnit.business.moved': { zh: '商业版现在在「{name}」里用，个人这边的入口收起来了。消息提醒照常。', en: 'Business now lives in {name}, so it no longer appears under Personal. You still get its notifications.' },
  'orgUnit.business.go': { zh: '切过去', en: 'Switch' },
  'orgUnit.business.retry': { zh: '重试', en: 'Try again' },
  'orgUnit.business.review': { zh: '去商店确认', en: 'Review in Store' },
})

const read = (key: string): string | null => { try { return localStorage.getItem(key) } catch { return null } }
const write = (key: string, value: string): void => { try { localStorage.setItem(key, value) } catch { /* 记不住:下次再走一遍,已经装着就什么也不做 */ } }

let installing = false
/** 装的这段时间里换过 Space:人已经去了别处,装好也不带走。 */
let moved: boolean | undefined
async function setUpBusiness(): Promise<void> {
  if (installing || read(SET_UP_KEY)) return
  installing = true
  if (moved === undefined) {
    moved = false
    const off = useSpaceStore.subscribe((s, p) => { if (s.activeSpaceId !== p.activeSpaceId) { off(); moved = true } })
  }
  try {
    await useLocalUnits.getState().refresh()
    const org = useLocalUnits.getState().snapshot?.units.find((u) => u.current)?.org
    if (!org) { setTimeout(() => { void setUpBusiness() }, 30_000); return } // 名册一时读不出自己是哪个组织的:过会儿再看
    if (!read(PLUGIN_ORG_KEY)) write(PLUGIN_ORG_KEY, org.id)
    if (!businessPlugin()) {
      const res = await installMarket(BUSINESS_ITEM_ID)
      const { afterMarketInstall } = await import('./marketPostInstall')
      await afterMarketInstall(res?.type ?? 'amadeus-plugin', res, false, (text, error) => { if (error) notifyApp({ text, level: 'error' }) })
      if (!businessPlugin()) throw new Error('the plugin did not load')
    }
    write(SET_UP_KEY, '1')
    const space = businessSpace()
    // 装好了照启动落点的规矩带过去:设过启动位置的、点名开了别处的不动
    if (space && !moved && resolveStartupLanding(BOOT_ACTIVE_SPACE_ID).id === space) switchSpace(space)
  } catch (e) {
    const review = !!confirmNeededOf(e)
    notifyApp({
      text: review ? translate('orgUnit.business.confirm') : translate('orgUnit.business.failed', { error: ipcErrorText(e) }),
      level: 'error', dedupeKey: 'org-unit-business', sticky: true, inAppOnly: true,
      action: review
        ? { label: translate('orgUnit.business.review'), run: () => useApp.getState().openMarket(undefined, { itemId: BUSINESS_ITEM_ID }) }
        : { label: translate('orgUnit.business.retry'), run: () => { void setUpBusiness() } },
    })
    if (!review) setTimeout(() => { void setUpBusiness() }, RETRY_MS)
  } finally { installing = false }
}

/** 入口第一次收起时说一声;个人这边本来就没装商业版的人不用听。 */
async function tellMoved(): Promise<void> {
  const { state, aside, unitIds } = useBusinessPlace.getState()
  const id = businessPlugin()?.id
  if (state !== 'moved' || !aside || !unitIds.length || !id || !usePluginStore.getState().activeIds.includes(id) || read(MOVED_TOLD_KEY)) return
  await useLocalUnits.getState().refresh()
  const name = localUnitName(unitIds[0])
  if (!name || read(MOVED_TOLD_KEY)) return
  write(MOVED_TOLD_KEY, '1')
  notifyApp({
    text: translate('orgUnit.business.moved', { name }), level: 'info', sticky: true, inAppOnly: true,
    action: { label: translate('orgUnit.business.go'), run: () => { void switchToUnit(unitIds[0], name) } },
  })
}

/** 主窗调一次;pluginsReady = 外置插件第一遍装载落定。 */
export function startOrgUnitDesk(pluginsReady: Promise<unknown>): void {
  const api = window.tangu?.localUnits
  if (!api?.onHandOver) return
  api.onHandOver((to) => {
    void switchToUnit(to, localUnitName(to)).then((error) => {
      if (error) notifyApp({ text: translate('unit.local.openFailed', { name: localUnitName(to), error }), level: 'error', inAppOnly: true })
    })
  })
  if (window.tangu?.orgUnit !== true) {
    // 语言和外观改完总要离开这个窗口,离开时报一次就够;没变的主进程不转
    const report = (): void => { const look = currentUnitLook(); if (look) api.reportLook(look) }
    window.addEventListener('blur', report)
    report()
    void pluginsReady.catch(() => {}).then(() => { void tellMoved(); useBusinessPlace.subscribe((s, p) => { if (s.state !== p.state || s.aside !== p.aside) void tellMoved() }) })
    return
  }
  const report = (): void => {
    const s = usePluginStore.getState()
    const id = businessPlugin(s.plugins)?.id
    api.reportBusiness(!!id && s.activeIds.includes(id) && !s.lastSetupError[id])
  }
  usePluginStore.subscribe((s, p) => { if (s.activeIds !== p.activeIds || s.lastSetupError !== p.lastSetupError) report() })
  // 商业版点在自己入口上的红点和条数,个人那边画在头像和组织那一行上
  const unread = (): void => {
    const id = businessPlugin()?.id
    const dots = Object.entries(useSpaceProgress.getState().dot).filter(([space]) => !!id && pluginSpaceOwner.get(space) === id).map(([, v]) => v)
    api.reportUnread(dots.includes(true) ? true : dots.reduce<number>((n, v) => n + Number(v), 0))
  }
  useSpaceProgress.subscribe((s, p) => { if (s.dot !== p.dot) unread() })
  unread() // 页面重新加载后主进程还记着上一次的条数:先清掉,插件连上会再报;不清的话,这期间在别处读完就一直留着
  void pluginsReady.catch(() => {}).then(() => { report(); return setUpBusiness() })
}
