/**
 * 「个人」和组织的 Unit 在渲染层的那一半,只在主窗里跑:
 *   · 个人那份把自己的外观和语言报给主进程,转给收着的组织 Unit;
 *   · 主进程要这边把窗口交给另一份时(点了那边的通知、关掉了组织的窗口),带上外观去切;
 *   · 组织的 Unit:第一次打开时从商店装好商业版,并把「能用了没有」报给个人那份。
 *
 * 商业版只自动装一次。装过以后用户自己卸了、停用了,都照他的来。
 */
import { switchSpace, useSpaceStore } from '@lcl/engine'
import { usePluginStore } from '@amadeus/plugins/pluginStore'
import { pluginDependencyIndex } from '../../../tangu-agent/src/contracts/pluginAliases'
import { currentUnitLook, localUnitCall, localUnitErrorText, useLocalUnits } from './components/localUnits'
import { resolvePluginSpace } from './components/unitPanelModel'
import { registerMessages, translate } from './i18n'
import { ipcErrorText } from './ipcError'
import { confirmNeededOf } from './services/marketCollected'
import { installMarket } from './services/marketService'
import { useApp } from './stores/appStore'
import { notifyApp } from './stores/notificationStore'
import { pluginSpaceOwner } from './stores/spaceProgress'

/** 商业版的包名。装进来的 id 不一定是它:商店装的是 `market-<条目 id>`,按包名认(pluginDependencyIndex)。 */
export const BUSINESS_PACKAGE_ID = 'forsion-business'
/** 商店里商业版的条目 id。 */
const BUSINESS_ITEM_ID = 'b2ead7c2-6dbd-4223-9812-e18532407131'
/** 装好过一次。 */
const SET_UP_KEY = 'forsion_org_unit_business'
/** 商业版自己记「上次在哪个组织」的键(插件 src/state.ts):先写好,这一份一打开就是它的组织。 */
const PLUGIN_ORG_KEY = 'forsion-business.org'
const RETRY_MS = 10 * 60_000

registerMessages({
  'orgUnit.business.failed': { zh: '没能装好商业版：{error}', en: "Couldn't install Business: {error}" },
  'orgUnit.business.confirm': { zh: '商业版要你确认一下才能安装。', en: 'Business needs your confirmation before it can be installed.' },
  'orgUnit.business.retry': { zh: '重试', en: 'Try again' },
  'orgUnit.business.review': { zh: '去商店确认', en: 'Review in Store' },
})

/** 把整个窗口换成 id 那一份;没换成就留在这里,回说给用户听的原因(null = 换过去了或不用说)。 */
export async function switchToUnit(id: string): Promise<string | null> {
  const r = await localUnitCall((api) => api.switchTo(id, currentUnitLook()))
  return r.ok ? null : localUnitErrorText(r.code, r.message) || null
}
const nameOf = (id: string): string =>
  (id === 'default' ? translate('unit.org.personal') : useLocalUnits.getState().snapshot?.units.find((u) => u.id === id)?.name ?? '')

const read = (key: string): string | null => { try { return localStorage.getItem(key) } catch { return null } }
const write = (key: string, value: string): void => { try { localStorage.setItem(key, value) } catch { /* 记不住:下次再走一遍,已经装着就什么也不做 */ } }

export const businessPlugin = (plugins = usePluginStore.getState().plugins) => pluginDependencyIndex(plugins).get(BUSINESS_PACKAGE_ID)
export const businessSpace = (): string | null =>
  resolvePluginSpace(BUSINESS_PACKAGE_ID, usePluginStore.getState().plugins, useSpaceStore.getState().spaces.map((s) => s.id), (id) => pluginSpaceOwner.get(id))

let installing = false
async function setUpBusiness(): Promise<void> {
  if (installing || read(SET_UP_KEY)) return
  installing = true
  try {
    await useLocalUnits.getState().refresh()
    const org = useLocalUnits.getState().snapshot?.units.find((u) => u.current)?.org
    if (!org) return // 读不出自己是哪个组织的:下次再来
    if (!read(PLUGIN_ORG_KEY)) write(PLUGIN_ORG_KEY, org.id)
    if (!businessPlugin()) {
      const res = await installMarket(BUSINESS_ITEM_ID)
      const { afterMarketInstall } = await import('./marketPostInstall')
      await afterMarketInstall(res?.type ?? 'amadeus-plugin', res, false, (text, error) => { if (error) notifyApp({ text, level: 'error' }) })
      if (!businessPlugin()) throw new Error('the plugin did not load')
    }
    write(SET_UP_KEY, '1')
    const space = businessSpace()
    if (space) switchSpace(space)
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

/** 主窗调一次;pluginsReady = 外置插件第一遍装载落定。 */
export function startOrgUnitDesk(pluginsReady: Promise<unknown>): void {
  const api = window.tangu?.localUnits
  if (!api?.onHandOver) return
  api.onHandOver((to) => {
    void switchToUnit(to).then((error) => {
      if (error) notifyApp({ text: translate('unit.local.openFailed', { name: nameOf(to), error }), level: 'error', inAppOnly: true })
    })
  })
  if (window.tangu?.orgUnit !== true) {
    // 语言和外观改完总要离开这个窗口,离开时报一次就够;没变的主进程不转
    const report = (): void => { const look = currentUnitLook(); if (look) api.reportLook(look) }
    window.addEventListener('blur', report)
    report()
    return
  }
  const report = (): void => {
    const s = usePluginStore.getState()
    const id = businessPlugin(s.plugins)?.id
    api.reportBusiness(!!id && s.activeIds.includes(id) && !s.lastSetupError[id])
  }
  usePluginStore.subscribe((s, p) => { if (s.activeIds !== p.activeIds || s.lastSetupError !== p.lastSetupError) report() })
  void pluginsReady.catch(() => {}).then(() => { report(); return setUpBusiness() })
}
