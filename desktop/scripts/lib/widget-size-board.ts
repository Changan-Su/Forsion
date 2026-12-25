// widget-size.check 的夹具:一块仪表盘,两张插件列表卡(引用键 = 组件 + 空参数)。用真 widgetBoard 写,和应用里「添加组件」写出的同一种原文。
// 用法:npx vite-node scripts/lib/widget-size-board.ts <输出文件> <插件 id> <卡 id>...
import { writeFileSync } from 'node:fs'
import { addWidgetToBoard } from '../../shared/amadeus/widgetBoard'
import { componentKey } from '../../shared/amadeus/componentRef'

const [out, plugin, ...cards] = process.argv.slice(2)
let text: string | null = null
for (const card of cards) {
  const id = componentKey(plugin, card, {})
  if (!id) throw new Error('bad key ' + card)
  const r = addWidgetToBoard(text, 'Dashboards/尺寸.dashboard.md', '尺寸', { id })
  if (!r.ok) throw new Error(r.error)
  text = r.text
}
writeFileSync(out, text ?? '')
