// 小组件数据(列表卡 + 数据脸)按账号、按智库算:换号开始、换号 / 退出登录落定、换智库时整份清掉。
// 信号沿用宿主现成的:onAccountWillChange(换号开始)、tangu.onAuthChanged(落定 / 退出)、pageStore 的智库身份。
import { onAccountWillChange } from '../../services/accountTransition'
import { usePageStore } from '../store/pageStore'
import { vaultScopeKey } from '../store/vaultKind'
import { resetWidgetScope } from './pluginWidgets'

let installed = false
export function installWidgetScope(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  onAccountWillChange(resetWidgetScope)
  window.tangu?.onAuthChanged?.(() => resetWidgetScope())
  let vault = vaultScopeKey(usePageStore.getState())
  usePageStore.subscribe((st) => {
    const next = vaultScopeKey(st)
    if (next === vault) return
    vault = next
    resetWidgetScope()
  })
}
