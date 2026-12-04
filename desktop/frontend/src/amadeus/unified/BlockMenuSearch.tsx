// 块菜单顶上那一格搜索(Notion ⌘/,方案 docs/ToBeImproved/块转页面与Notion借鉴方案_2026-12-04 more.html 第 1 条)。
// 打字跨「转换为 / 颜色 / 操作」三组筛,分组名淡字;拼音沿用快速查找那份词典(useNameDictionary + rankNames)。
// 「操作」不另抄一份清单:直接读菜单里此刻画着的那些按钮(搜索时它们被 CSS 藏起,还在 DOM 里),命中项点下去 = 点原按钮,
// 菜单里加了 / 去了哪个动作,这里自动跟上。键盘(↑↓ ↵ Esc、打字落进搜索格)由 UnifiedPage 菜单的捕获期键盘统一接管。
import { useLayoutEffect, useState, type ReactNode } from 'react'
import { Search } from 'lucide-react'
import { registerMessages, useI18n } from '../../i18n'
import { rankNames } from '../lib/nameSearch'
import { useNameDictionary } from '../lib/useNameSearch'

registerMessages({
  'ubm.search.placeholder': { zh: '搜索操作…', en: 'Search actions…' },
  'ubm.search.empty': { zh: '没有匹配的操作', en: 'No matching actions' },
  'ubm.search.turnInto': { zh: '转换为', en: 'Turn into' },
  'ubm.search.color': { zh: '颜色', en: 'Color' },
  'ubm.search.actions': { zh: '操作', en: 'Actions' },
  'ubm.search.fg': { zh: '{name}色文字', en: '{name} text' },
  'ubm.search.bg': { zh: '{name}色背景', en: '{name} background' },
})

export interface MenuSearchItem {
  key: string
  label: string
  icon: ReactNode
  aliases?: readonly string[]
  /** 行尾淡字(快捷键)。 */
  hint?: string | null
  run: () => void
}

interface OpItem extends MenuSearchItem { svg: string }

/** 读菜单里「操作」那几颗按钮:不含转换为那一行、颜色那一行(它们各有自己的组)、置灰的。 */
function scanOps(menu: HTMLElement): OpItem[] {
  const out: OpItem[] = []
  menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]').forEach((btn, i) => {
    if (btn.closest('.ubm-results') || btn.dataset.sub || btn.dataset.act === 'blockColor' || btn.getAttribute('aria-disabled') === 'true') return
    const copy = btn.cloneNode(true) as HTMLElement
    copy.querySelectorAll('.ubm-sub-tail, .ubm-check, svg').forEach((n) => n.remove())
    const label = copy.textContent?.replace(/\s+/g, ' ').trim()
    if (!label) return
    // 图标是 lucide 的静态 SVG(不含用户内容),原样借来
    out.push({ key: `op:${btn.dataset.act ?? i}:${label}`, label, icon: null, svg: btn.querySelector('svg')?.outerHTML ?? '', run: () => btn.click() })
  })
  return out
}

export function BlockMenuSearch({ query, onQuery, turnItems, colorItems }: {
  query: string
  onQuery: (q: string) => void
  turnItems: MenuSearchItem[]
  colorItems: MenuSearchItem[]
}): ReactNode {
  const { t } = useI18n()
  const { lookup } = useNameDictionary()
  const [ops, setOps] = useState<OpItem[]>([])
  const q = query.trim()
  // 搜索开始的那一刻读一次菜单里的操作(菜单打开期间按钮集合不变;打字只在这份里筛)
  useLayoutEffect(() => {
    if (!q) return
    const menu = document.querySelector<HTMLElement>('.unified-block-menu')
    if (menu) setOps(scanOps(menu))
  }, [!q]) // eslint-disable-line react-hooks/exhaustive-deps
  const rank = <T extends MenuSearchItem>(items: T[]): T[] => (q ? rankNames(items, q, (it) => it.label, () => undefined, lookup, (it) => it.aliases) : [])
  const groups: Array<{ id: string; label: string; items: Array<MenuSearchItem & { svg?: string }> }> = [
    { id: 'turn', label: t('ubm.search.turnInto'), items: rank(turnItems) },
    { id: 'color', label: t('ubm.search.color'), items: rank(colorItems) },
    { id: 'ops', label: t('ubm.search.actions'), items: rank(ops) },
  ].filter((g) => g.items.length)
  return (
    <>
      <div className="ubm-search">
        <Search size={13} aria-hidden="true" />
        <input type="text" value={query} placeholder={t('ubm.search.placeholder')} aria-label={t('ubm.search.placeholder')}
          spellCheck={false} autoComplete="off" onChange={(e) => onQuery(e.target.value)} />
      </div>
      {q && (
        <div className="ubm-results" role="group">
          {groups.length ? groups.map((g) => (
            <div key={g.id} role="group" aria-label={g.label}>
              <div className="ubm-label">{g.label}</div>
              {g.items.map((it) => (
                <button key={it.key} role="menuitem" tabIndex={-1} onClick={it.run}>
                  {it.svg ? <span className="ubm-ic" dangerouslySetInnerHTML={{ __html: it.svg }} /> : it.icon}
                  {it.label}
                  {it.hint && <span className="ubm-key">{it.hint}</span>}
                </button>
              ))}
            </div>
          )) : <div className="ubm-empty">{t('ubm.search.empty')}</div>}
        </div>
      )}
    </>
  )
}
