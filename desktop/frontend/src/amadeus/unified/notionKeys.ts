// 照 Notion 的块键位(方案 docs/ToBeImproved/块转页面与Notion借鉴方案_2026-12-04 more.html 第 2 条):
//  · ⌘⌥0–9 = 正文 / 标题 1–3 / 待办 / 无序 / 有序 / 折叠 / 代码 / 页面(标题 4–6 让出键位,照旧打 `#### `);
//  · ⌘⌥T = 全部折叠 ⇄ 全部展开;⌘⇧U = 回父页(在 `.fd` 子页面里)。
//  · Windows / Linux 上 ⌘⌥ 换成 Ctrl+Shift(同 Notion);旧的 Ctrl+Alt 数字也按新表走 —— 但只认真出数字的那次,
//    AltGr 打出 `{` `[` 之类的字符(德语 / 波兰语键盘的 AltGr+7…)不是快捷键。
// 按 e.code 认键:mac 上按住 Option,e.key 已被改成 ¡ ™ † 之类的字(foldCommands.ts 头注同一条坑)。
// 挂在 handleDOMEvents.keydown:它先于各插件的 handleKeyDown,这样 Milkdown 预设的 Mod-Alt-1…8(标题 1–6、有序、无序)
// 收不到这几下,不会出现「同一个键两套转换」。
import { Plugin } from '@milkdown/kit/prose/state'
import { $prose } from '@milkdown/kit/utils'

export type TurnKey = 'text' | 'h1' | 'h2' | 'h3' | 'task' | 'bullet' | 'ordered' | 'fold' | 'code' | 'page'
/** 下标 = 数字键。 */
export const TURN_KEYS: readonly TurnKey[] = ['text', 'h1', 'h2', 'h3', 'task', 'bullet', 'ordered', 'fold', 'code', 'page']

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iP(hone|[oa]d)/.test(navigator.platform)

/** 「转换为」子菜单行尾的键位提示;不在表里的(引用、标注、卡片、版块)没有键,同 Notion。 */
export function turnKeyHint(kind: string, mac = IS_MAC): string | null {
  const i = TURN_KEYS.indexOf(kind as TurnKey)
  if (i < 0) return null
  return mac ? `⌘⌥${i}` : `Ctrl+Shift+${i}`
}

export type NotionKey = { turn: TurnKey } | { foldAll: true } | { parent: true }

const digitOf = (e: KeyboardEvent): number | null => {
  const m = /^(?:Digit|Numpad)([0-9])$/.exec(e.code)
  return m ? Number(m[1]) : null
}

export function notionKeyOf(e: KeyboardEvent, mac = IS_MAC): NotionKey | null {
  if (e.isComposing) return null
  const d = digitOf(e)
  if (mac) {
    if (e.metaKey && e.altKey && !e.ctrlKey && !e.shiftKey) {
      if (d != null) return { turn: TURN_KEYS[d] }
      if (e.code === 'KeyT') return { foldAll: true }
    }
    if (e.metaKey && e.shiftKey && !e.altKey && !e.ctrlKey && e.code === 'KeyU') return { parent: true }
    return null
  }
  if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
    if (d != null) return { turn: TURN_KEYS[d] }
    if (e.code === 'KeyT') return { foldAll: true }
    if (e.code === 'KeyU') return { parent: true }
  }
  if (e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey && d != null && /^[0-9]$/.test(e.key)) return { turn: TURN_KEYS[d] }
  return null
}

export interface NotionKeyHooks {
  /** 转换选中的块 / 光标所在的块。 */
  turn: (kind: TurnKey) => void
  foldAllToggle: () => void
  /** 回父页;不在子页面里 → false(键放行)。 */
  goParent: () => boolean
}

/** hooks 经 ref 现读(编辑器插件表只建一次)。 */
export function createNotionKeys(hooks: () => NotionKeyHooks | null) {
  return $prose(() => new Plugin({
    props: {
      handleDOMEvents: {
        keydown: (view, e) => {
          const k = notionKeyOf(e)
          if (!k) return false
          const h = hooks()
          if (!h) return false
          if ('parent' in k) {
            if (!h.goParent()) return false
          } else if ('foldAll' in k) {
            h.foldAllToggle()
          } else {
            // 只读 / 阅读态:转换键吞掉但不动(落回 Milkdown 旧键位就成了另一套转换)
            if (view.editable) h.turn(k.turn)
          }
          e.preventDefault()
          return true
        },
      },
    },
  }))
}
