import { useEffect, useState } from 'react'
import { Bot, Globe, LayoutGrid, Palette, Plug, Puzzle, Workflow, Wrench } from 'lucide-react'
import { listMarket } from '../services/marketService'
import type { MarketCard } from '../types'

type MarketType = MarketCard['type']

export function TypeGlyph({ type, size = 20 }: { type: MarketType | 'webapp' | 'connector'; size?: number }) {
  const Icon = type === 'connector' ? Plug : type === 'automation' ? Workflow : type === 'skill' ? Wrench
    : type === 'agent' ? Bot
      : type === 'plugin' || type === 'amadeus-plugin' ? Puzzle
        : type === 'space' ? LayoutGrid
          : type === 'theme' ? Palette
            : Globe
  return <Icon size={size} strokeWidth={1.7} />
}

/** 卡片图标:投稿包里的 icon.png(服务端已校验 PNG/正方形/64~512px)。
 *  没有图标、或图片加载失败(离线/被删)→ 回落到类型字形,绝不留白框。 */
export function ItemIcon({ url, type, size }: { url?: string | null; type: MarketType | 'webapp'; size?: number }) {
  const [readyUrl, setReadyUrl] = useState<string>()
  const [failedUrl, setFailedUrl] = useState<string>()
  const ready = !!url && url === readyUrl
  return <>
    {!ready && <TypeGlyph type={type} size={size} />}
    {url && failedUrl !== url && <img className="mk-icon-img" src={url} alt="" loading="lazy" draggable={false}
      data-ready={ready} onLoad={() => setReadyUrl(url)} onError={() => { setReadyUrl(undefined); setFailedUrl(url) }} />}
  </>
}

const ICONS_TTL = 10 * 60_000
let icons: { at: number; load: Promise<Map<string, string>> } | null = null
/** 商店目录里的图标地址,所有卡片共用一次请求;读失败不缓存,下一张卡再读。 */
function loadIcons(): Promise<Map<string, string>> {
  if (icons && Date.now() - icons.at < ICONS_TTL) return icons.load
  const load = Promise.resolve().then(() => listMarket()).then((cards) => new Map(cards.flatMap((c) => c.iconUrl ? [[c.id, c.iconUrl] as const] : [])))
  const mine = icons = { at: Date.now(), load }
  load.catch(() => { if (icons === mine) icons = null })
  return load
}

/** 对话里的商店卡片用:工具结果会进模型上下文,不带图标地址,由界面按条目 id 查。 */
export function useMarketIcons(wanted: boolean): Map<string, string> | null {
  const [map, setMap] = useState<Map<string, string> | null>(null)
  useEffect(() => {
    if (!wanted) return
    let live = true
    const load = () => { loadIcons().then((m) => { if (live) setMap(m) }).catch(() => {}) }
    load()
    window.addEventListener('focus', load) // 断网时打开的卡,回到窗口再取一次;期限内用的是缓存
    return () => { live = false; window.removeEventListener('focus', load) }
  }, [wanted])
  return map
}
