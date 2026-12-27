// widget-data-face.check 的夹具:一块仪表盘,几张插件组件卡,各定一个格子大小。用真 widgetBoard 写,再改 dashboard3 里的宽高。
// 用法:npx vite-node scripts/lib/widget-data-face-board.ts <输出文件> <插件 id> <卡 id>:<宽>x<高>[:<参数 JSON>]...
import { writeFileSync } from 'node:fs'
import { addWidgetToBoard } from '../../shared/amadeus/widgetBoard'
import { componentKey } from '../../shared/amadeus/componentRef'

const [out, plugin, ...cards] = process.argv.slice(2)
let text: string | null = null
const dims: Array<[number, number]> = []
for (const spec of cards) {
  const [card, wh, ...rest] = spec.split(':')
  const params = rest.join(':')
  const id = componentKey(plugin, card, params ? JSON.parse(params) : {})
  if (!id) throw new Error('bad key ' + spec)
  const r = addWidgetToBoard(text, 'Dashboards/数据脸.dashboard.md', '数据脸', { id })
  if (!r.ok) throw new Error(r.error)
  text = r.text
  const [w, h] = wh.split('x').map(Number)
  dims.push([w, h])
}
dims.forEach(([w, h], i) => { text = text!.replace(new RegExp(`("${i + 1}": \\[ ${i}, )\\d+, \\d+( \\])`), `$1${w}, ${h}$2`) })
writeFileSync(out, text ?? '')
