// v4 统一编辑器的块级嵌入层(2026-08-13,用户实报「![[xxx]] 嵌入触发不了」):
// v3 的八类块级嵌入全部住在 BlockHost(React/每块一宿主),unified 一类都没有 —— 本层用
// **装饰 widget + createRoot** 把 v3 组件原样桥进单实例:
//   整段只有一条 `![[…]]` 的段落(db/画板/插件/文件/PDF/跨笔记)、裸 URL 段落(书签卡)、
//   ```forsion-button``` 代码块(按钮块)、```toc``` 代码块(页内目录块)。图片形态**不在本层**(wikilink.ts 行内 widget 已渲染,
//   段落独占时由 CSS 放大成块级观感,见 styles.css)。
// 交互契约(advisor 判别面):节点仍是普通段落/代码块 —— ⠿ 把手/拖拽/删除/撤销全部原生。源码怎么露,分两类:
//  · **文件引用** `![[…]]`(文件 / PDF / 音视频 / 多维表 / 白板 / 插件文件 / 跨笔记;图片不在本层)= Obsidian 的光标逻辑
//    (2026-10-13 用户定「除了图片,其他文件引用的光标逻辑都应该和 obsidian 一样」):光标走到这一行,`![[…]]` 源码露在
//    嵌入体**上方**、嵌入体照常渲染;光标离开就收起。方向键进出这一行见 keyboard.ts 的 arrowEmbedSource。判据 softSourceKind。
//  · 其余(网页嵌入、书签卡、按钮块、文档 Agent 块、交互块)仍是「难源码编辑块」:光标/方向键经过不让位,
//    只有悬停右上角 `</>` 才显式露源码(露的时候整块让位给源码)。
// 规范偏离备案:spec §4 写的是「原子 nodeView」——PM nodeView 按节点类型挂,无法只对
// 「恰好是嵌入的段落」生效;装饰 widget 语义等价(原子 UX)且保住把手/撤销,记入规范修订。
import { Suspense, useEffect, useRef, useState, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { $prose } from '@milkdown/kit/utils'
import { closeHistory } from '@milkdown/kit/prose/history'
import { NodeSelection, Plugin, TextSelection, type Transaction } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view'
import type { EditorView } from '@milkdown/kit/prose/view'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { AddMarkStep, RemoveMarkStep } from '@milkdown/kit/prose/transform'
import { buildBlockString } from '../blocks/markdown/mathLivePreview'
import { embedSourceKey } from '../blocks/markdown/embedSource'
import type { MilkdownPlugin } from '@milkdown/kit/ctx'
import { lazyRetry } from '../../lazyRetry'
import { stripPageBasename } from '@amadeus-shared/compiler/names'
import { toAssetUrl } from '@amadeus-shared/assets'
import { isDrawingPath } from '@amadeus-shared/excalidraw/format'
import { isPlainNoteRef } from '@amadeus-shared/builtinTypes'
import { resolvePageName } from '@amadeus-shared/links'
import { splitNoteEmbed } from '@amadeus-shared/noteEmbed'
import { parseMediaLinkInner, VIDEO_EXT_RE, mediaLabel, embedWidthOf, withEmbedWidth, embedUrlOf, wikiSafeUrl, embedHeightOf, withEmbedSize, type MediaLoc } from '@amadeus-shared/pdfLink'
import type { EmbedResolved } from '@amadeus-shared/ipc'
import type { DbFile } from '@amadeus-shared/db/schema'
import { getBlockType } from '../blocks/registry'
import { DatabaseEmbed } from '../blocks/database/DatabaseEmbed'
import { DrawingCard } from '../blocks/excalidraw/DrawingCard'
import { BookmarkCard } from '../components/BookmarkCard'
import { MediaPlayer } from '../components/MediaPlayer'
import { WebEmbed } from '../components/WebEmbed'
import { ButtonBlock } from '../blocks/button/ButtonBlock'
import { TocBlock, type TocDocSource } from '../blocks/toc/TocBlock'
import { TOC_LANG } from '@amadeus-shared/tocBlock'
import { DocumentAgentBlock } from '../blocks/documentAgent/DocumentAgentBlock'
import { parseDocAgentSpec, serializeDocAgentSpec, type DocAgentSpec, type DocumentAgentKind } from '../blocks/documentAgent/format'
import { readTangu } from '../plugins/tanguSeam'
import { instructionsOf, pageInstructionContext } from './pageInstructions'
import { unfoldToReveal } from './revealText'
import { isSketchLang } from '../blocks/sketch/format'
import { SketchCards } from '../../components/SketchCard'
import { parseButtonBlock, serializeButtonBlock, type ButtonSpec } from '../blocks/button/format'
import { usePageStore } from '../store/pageStore'
import { useDbStore } from '../store/dbStore'
import { fileReferenceKey } from '../store/fileIdentity'
import { usePluginStore, findEmbedRenderer } from '../plugins/pluginStore'
import { PluginEmbed } from '../blocks/plugin/PluginEmbed'
import { amadeus } from '../api'
import { resolveFileName, isAmbiguousFileRef } from '../lib/vaultFiles'
import { attachResizeHandle } from '../lib/imageResize'
import { attachOpenButton, attachSourceButton } from '../blocks/markdown/sourceToggle'
import { editorFocused } from '../blocks/markdown/editorFocus'
import { getAttachmentPrefs } from '../lib/attachments'
import { canOpenAttachment } from '../lib/hostCaps'
import { HostLocaleProvider, registerMessages, subscribeLocale, translate } from '../../i18n'

registerMessages({
  'uembed.openBrowser': { zh: '在浏览器中打开', en: 'Open in browser' },
  'uembed.startAt': { zh: '起播时刻', en: 'Start time' },
  'uembed.badAnchor': { zh: '锚点无效 · 从 0 秒起播', en: 'Invalid anchor · playing from 0:00' },
  'uembed.badAnchorTip': {
    zh: '只认 #t=95 / #t=01:35 / #t=1:02:30（MM 与 SS 须两位）',
    en: 'Only #t=95 / #t=01:35 / #t=1:02:30 are recognized (MM and SS must be two digits)',
  },
  'uembed.collapse': { zh: '收起', en: 'Collapse' },
  'uembed.expand': { zh: '展开', en: 'Expand' },
  'uembed.loadingPdf': { zh: '加载 PDF…', en: 'Loading PDF…' },
  'uembed.crossNote': { zh: '跨笔记嵌入（只读）', en: 'Cross-note embed (read-only)' },
  'uembed.badge': { zh: '↪ 嵌入', en: '↪ Embed' },
  'uembed.editAtSource': { zh: '去源头编辑', en: 'Edit at the source' },
  'uembed.resolving': { zh: '解析中…', en: 'Resolving…' },
  'uembed.embedMissing': { zh: '嵌入丢失：', en: 'Embed missing: ' },
  'uembed.create': { zh: '创建', en: 'Create' },
  'uembed.createTip': { zh: '新建笔记「{name}」', en: 'Create the note “{name}”' },
})

/**
 * ⚠️ 本层的组件挂在 `createRoot` 建的**独立 React 树**上(装饰 widget,见下方 buildDecos),
 * LocaleProvider 的 context 跨不过 root 边界 —— 在这里调 `useI18n()` 会命中它的「无 Provider」
 * 降级分支,**恒返回中文**,英文界面下静默失效。所以走模块级 `translate()`(读的是 Provider
 * 同步维护的 `_locale` 快照)+ `subscribeLocale` 订阅,切语言时把这棵独立树重渲一遍。
 */
function useT(): (key: string, vars?: Record<string, unknown>) => string {
  const [, bump] = useState(0)
  useEffect(() => subscribeLocale(() => bump((n) => n + 1)), [])
  return translate
}

const PdfEmbedViewer = lazyRetry(() => import('../pdf/PdfAnnotator').then((m) => ({ default: m.PdfAnnotator })))
const noop = (): void => {}

export type EmbedDisplayState = EmbedResolved | null | 'loading'
export type EmbedIdentity = { wire: string; pagePath: string }

export function embedIdentityChanged(previous: EmbedIdentity | null, next: EmbedIdentity): boolean {
  return previous?.wire !== next.wire || previous?.pagePath !== next.pagePath
}

/** Keep the displayed embed instance when a background refresh returns the same payload. */
export function updateEmbedDisplayState(previous: EmbedDisplayState, next: EmbedResolved | null): EmbedDisplayState {
  if (previous === 'loading') return next
  if (previous === null && next === null) return previous
  if (previous && next && previous.owner === next.owner && previous.type === next.type && previous.content === next.content) {
    return previous
  }
  return next
}

// 判定常量与 BlockHost 同源同序(优先级链:image→db→draw→plugin→file→跨笔记;image 归 wikilink 层)。
const EMBED_RE = /^!\[\[([^\]\n]+)\]\]$/
const IMG_EXT_RE = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i
const FILE_EXT_RE = /\.[a-z0-9]{1,8}$/i
const DB_EXT_RE = /\.db$/i
const PDF_EXT_RE = /\.pdf$/i
// VIDEO_EXT_RE / AUDIO_EXT_RE 已搬进 @amadeus-shared/pdfLink(isMediaPath)——三份分类链共用一份,
// 免得再漂。⚠️ 那份刻意不含 mkv|avi,理由见该文件注释。
const URL_RE = /^https?:\/\/\S+$/i

export type EmbedKind =
  | { k: 'db'; name: string; view: string | null }
  /** h = 末段 `|宽x高` 里的高(px,白板卡片;见 @amadeus-shared/pdfLink embedHeightOf)。宽恒跟栏宽,不读。 */
  /** fixed:段里除了这条 `![[…]]` 还有别的节点(行内图片)或带格式(marks)—— 改高要整段换文本,这种段不给把手。 */
  | { k: 'draw'; target: string; h?: number; fixed?: true }
  | { k: 'plugin'; target: string }
  /** loc = `#t=` 媒体时刻;badAnchor = 有 `#` 但解不开(照样渲播放器 + 提示,绝不「嵌入丢失」)。
   *  w = 末段 `|宽度`(px),与图片同款口径。 */
  | { k: 'file'; name: string; fileKind: 'pdf' | 'video' | 'audio' | 'other'; loc?: MediaLoc | null; badAnchor?: boolean; w?: number }
  | { k: 'note'; target: string }
  | { k: 'bookmark'; url: string }
  /** `![[https://…]]` 独占一段 = 网页嵌入(冻结封面 → 唤醒 webview);裸 URL 仍是 bookmark。 */
  | { k: 'web'; url: string; w?: number }
  | { k: 'button'; src: string }
  | { k: 'document-agent'; type: DocumentAgentKind; src: string; activeInstructions?: boolean }
  /** ```forsion-intelligent-ui-html(旧名 forsion-sketch)交互块:HTML 交给对话 sketch 卡同一沙箱(blocks/sketch/format.ts)。 */
  | { k: 'sketch'; src: string }
  /** ```toc 页内目录块(选项见 @amadeus-shared/tocBlock):列本页标题,跟着别处的标题变(订阅文档,不靠本块重渲染)。 */
  | { k: 'toc'; src: string }

/** 段里只有纯文本、没有 marks(没有行内图片等别的节点,别名也没带格式),且整段 trim 后正好是一条 `![[…]]`。
 *  textContent 看不见行内图片节点、也看不见 marks:按它整段换文本会删掉图片、抹掉格式。 */
export function isPlainEmbedText(node: ProseNode): boolean {
  let plain = node.childCount > 0
  node.forEach((c) => { if (!c.isText || c.marks.length) plain = false })
  return plain && EMBED_RE.test(node.textContent.trim())
}

/** 段落/代码块 → 嵌入类别(不是嵌入 → null)。图片形态刻意返回 null(wikilink 行内层负责)。 */
export function classifyEmbed(node: ProseNode): EmbedKind | null {
  if (node.type.name === 'code_block') {
    const type = ({ 'forsion-instructions': 'instructions', 'forsion-task': 'task', 'forsion-prompt': 'prompt' } as Record<string, DocumentAgentKind>)[node.attrs.language]
    if (type && (type === 'instructions' || parseDocAgentSpec(node.textContent))) return { k: 'document-agent', type, src: node.textContent }
    // 空的交互块不认领:源码还露着,才写得进去(和按钮块坏 JSON 回落同理)。
    if (isSketchLang(node.attrs.language)) return node.textContent.trim() ? { k: 'sketch', src: node.textContent } : null
    // 目录块任何内文都有效(不认识的行忽略、没写范围按 H1–H3),所以恒认领 —— 空块也渲染成目录。
    if (node.attrs.language === TOC_LANG) return { k: 'toc', src: node.textContent }
    if (node.attrs.language !== 'forsion-button') return null
    // JSON 写坏了 = 不归按钮(R-13):回落成普通代码块,源码原样露出、照常可改(button/format.ts 的契约)。
    // 此前照样认领,渲染期解析失败只给一个空 <span/> —— 整块高 0、源码被藏、`</>` 浮不出来,只剩撤销能救。
    if (!parseButtonBlock(buttonFence(node.textContent))) return null
    return { k: 'button', src: node.textContent }
  }
  if (node.type.name !== 'paragraph') return null
  const text = node.textContent.trim()
  const m = EMBED_RE.exec(text)
  if (!m) {
    return URL_RE.test(text) ? { k: 'bookmark', url: text } : null
  }
  const target = m[1]
  const [rawPath, extra] = target.split('|')
  const t = rawPath.trim()
  if (IMG_EXT_RE.test(t)) return null // 图片:wikilink 行内 widget 已渲染(远程图片外链同理)
  // 网页嵌入 `![[https://…]]` —— 必须排在图片之后(`![[https://…/a.png]]` 仍是图片),
  // 且排在下面一切文件判定之前(URL 里的 `.com`/`.html` 会被 FILE_EXT_RE 当成后缀)。
  // ⚠️ 吃**整条 target**:URL 里的 `|` 是合法字符,只能剥末段宽度,不能 split('|')[0]。
  const webUrl = embedUrlOf(target)
  if (webUrl) return { k: 'web', url: webUrl, w: embedWidthOf(target) }
  if (!t.includes('#') && DB_EXT_RE.test(t)) return { k: 'db', name: t, view: extra?.trim() || null }
  if (!t.includes('#') && isDrawingPath(t)) {
    const h = embedHeightOf(target)
    const draw: Extract<EmbedKind, { k: 'draw' }> = h ? { k: 'draw', target: t, h } : { k: 'draw', target: t }
    if (!isPlainEmbedText(node)) draw.fixed = true
    return draw
  }
  const renderers = usePluginStore.getState().embedRenderers
  if (findEmbedRenderer(renderers, target.trim())) return { k: 'plugin', target: target.trim() }
  // 第二问的 base:无 `#` 时是整条,有 `#` 时**只对媒体锚点**剥出 base —— 否则插件永远认领不了
  // 带时刻的 `![[a.mp4#t=95]]`(能力对等原则)。`![[C# 日记.md]]` 这种文件名含 `#` 的仍拿不到 base,
  // 维持原样(那正是 `!t.includes('#')` 这道闸当初要防的)。
  const pluginBase = t.includes('#') ? parseMediaLinkInner(t)?.target ?? null : t
  if (pluginBase && findEmbedRenderer(renderers, pluginBase)) return { k: 'plugin', target: pluginBase }
  // 裸 `.md` = 笔记:必须先于文件卡判定,否则 `![[某笔记.md]]` 渲染成「📄 打开 ↗」的文件卡
  //(点了还去调系统默认程序)—— 2026-08-20 用户实报「md 笔记无法渲染」。复合后缀 `.x.md`
  // 仍归上面的插件/画板分支,插件缺席时才落到文件卡(它有自己的「在 Forsion 里打开」)。
  if (isPlainNoteRef(t)) return { k: 'note', target }
  // 音视频(带或不带 `#t=` 时刻锚)。**这是对 `!t.includes('#')` 闸的精确开孔**:只对音视频后缀、
  // 只让 `t=` 形态解出 loc —— 块锚点(`![[笔记#块]]`)与文件名含 `#` 的形态一律走不到这里。
  // 锚点解不开(`#t=1:35` / `#page=3`)时 loc=null + badAnchor,照样渲播放器从 0 秒起播并提示,
  // 绝不掉到下面的 note 兜底变成「嵌入丢失」——那是静默失败的另一种形态。
  const media = parseMediaLinkInner(t)
  if (media) {
    return {
      k: 'file',
      name: media.target,
      fileKind: VIDEO_EXT_RE.test(media.target) ? 'video' : 'audio',
      loc: media.loc,
      badAnchor: t.includes('#') && !media.loc,
      w: embedWidthOf(target),
    }
  }
  if (!t.includes('#') && FILE_EXT_RE.test(t)) {
    return { k: 'file', name: t, fileKind: PDF_EXT_RE.test(t) ? 'pdf' : 'other', w: embedWidthOf(target) }
  }
  return { k: 'note', target }
}

/** 刚插进来的块级嵌入(`/目录` 这类整块型)把光标留在了它**藏着的源码**里:接着打的字要么进源码(落盘却看不见),
 *  要么被方向键 / 输入层推进下一块的开头(并进下面那个标题)。挪到紧随其后的空段落里 —— 没有就补一个(Notion 插完目录块同样另起一行)。
 *  光标不在难源码嵌入块里 = 什么都不做。 */
export function caretBelowEmbed(view: EditorView): void {
  const { $from } = view.state.selection
  if ($from.depth < 1 || !$from.parent.isTextblock || !classifyEmbed($from.parent) || isSoftSourceEmbed($from.parent)) return
  const after = $from.after()
  const next = view.state.doc.nodeAt(after)
  const para = view.state.schema.nodes.paragraph
  const tr = view.state.tr
  if (!(next?.type === para && next.content.size === 0)) {
    if (!para || !$from.node(-1).canReplaceWith($from.index(-1) + 1, $from.index(-1) + 1, para)) return
    tr.insert(after, para.create())
  }
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView())
}

/** 源码按 Obsidian 的光标逻辑显隐的类别:`![[…]]` 形态的文件引用。要收窄 / 放宽只改这一张表。 */
const SOFT_SOURCE: ReadonlySet<EmbedKind['k']> = new Set(['file', 'db', 'draw', 'plugin', 'note'])
const softSourceKind = (kind: EmbedKind | null): boolean => !!kind && SOFT_SOURCE.has(kind.k)
/** 这个节点是不是「光标走进来就露源码」的文件引用嵌入段(keyboard.ts 的方向键按它分流)。 */
export function isSoftSourceEmbed(node: ProseNode | null | undefined): boolean {
  return !!node && node.type.name === 'paragraph' && softSourceKind(classifyEmbed(node))
}

/**
 * 右上角「打开」键要开的目标(交给 openWikiLink);不挂这颗键 → null。
 * 给文件引用与网页嵌入;书签卡本身就是链接,按钮 / 文档 Agent / 交互块没有可开的目标。
 *  · 媒体用剥掉 `#t=` 的 base:带时刻锚交给 openWikiLink 会先问本页播放器 —— 被嵌入体自己认领,只就地 seek 不打开;
 *  · 笔记 / 插件剥掉 `|别名`;宿主打不开附件时,普通文件不出这颗键(同 FileEmbed 的 G2-13 口径,不出点了没反应的键)。
 */
export function openTargetOf(kind: EmbedKind): string | null {
  switch (kind.k) {
    case 'file':
      if (kind.fileKind === 'other' && !/\.[a-z0-9]+\.md$/i.test(kind.name) && !canOpenAttachment()) return null
      return kind.name
    case 'db': return kind.name
    case 'draw': return kind.target
    case 'plugin':
    case 'note': return kind.target.split('|')[0].trim() || null
    case 'web': return kind.url // openWikiLink 认 http(s) → 系统浏览器
    default: return null
  }
}

// ── 桥接组件(只吃字符串 + 回调,不读 activePage —— unified 数据安全禁令)────────────────

function FileEmbed({ name, fileKind, pagePath, loc, badAnchor, insertAfter, onOpen }: {
  name: string
  /** 卡片整张点击 = 右上角「打开」同一个动作(11-07 用户定:只留右上角那颗,卡里不再写「打开 ↗」)。 */
  onOpen?: (newTab: boolean) => void
  fileKind: 'pdf' | 'video' | 'audio' | 'other'
  pagePath: string
  loc?: MediaLoc | null
  badAnchor?: boolean
  /** 截帧要在本块之后插入「图片 + 回源锚点」两段。 */
  insertAfter?: (md: string) => void
}): ReactElement {
  const t = useT()
  const files = usePageStore((s) => s.files)
  const [open, setOpen] = useState(true)
  const pdfVaultPath = fileKind === 'pdf' ? resolveFileName(name, files, pagePath) : null
  if (fileKind === 'other') {
    const sub = /\.[a-z0-9]+\.md$/i.test(name) // 插件文件类型:应用内开,不经系统程序
    // 宿主打不开附件(移动本地库,评审 G2-13):只是一张名片,不是一颗点了没反应的按钮。
    if (!onOpen || (!sub && !canOpenAttachment())) {
      return (
        <div className="embed-file">
          <span className="embed-file-ic" aria-hidden>📄</span>
          <span className="embed-file-name">{name}</span>
        </div>
      )
    }
    return (
      <button className="embed-file" onClick={(e) => onOpen(e.metaKey || e.ctrlKey)} title={t('srctoggle.open')}>
        <span className="embed-file-ic" aria-hidden>📄</span>
        <span className="embed-file-name">{name}</span>
      </button>
    )
  }
  // ⚠️ name 到这里**已经是剥掉 subpath 的 base**(classifyEmbed 保证)。别把带 `#t=` 的 target
  // 直接怼进 toAssetUrl —— `#` 会被编成路径的一部分,当场 404。
  const url = toAssetUrl(name)
  return (
    <div className="embed-media">
      <div className="embed-media-head">
        <span className="embed-file-ic" aria-hidden>{fileKind === 'pdf' ? '📕' : fileKind === 'video' ? '🎬' : '🎵'}</span>
        <span className="embed-file-name">{name}</span>
        {loc && <span className="embed-media-at" title={t('uembed.startAt')}>@{mediaLabel(loc.at)}{loc.to ? `–${mediaLabel(loc.to)}` : ''}</span>}
        {badAnchor && (
          <span className="embed-media-warn" title={t('uembed.badAnchorTip')}>{t('uembed.badAnchor')}</span>
        )}
        <button className="embed-media-btn" onClick={() => setOpen((o) => !o)}>{open ? t('uembed.collapse') : t('uembed.expand')}</button>
        {/* 「打开」只在右上角(11-07 用户定),标题行不再放第二颗。 */}
      </div>
      {open && fileKind === 'pdf' && (
        pdfVaultPath ? (
          <div className="embed-pdf embed-pdf-live">
            <Suspense fallback={<div className="embed-pdf-loading">{t('uembed.loadingPdf')}</div>}>
              <PdfEmbedViewer pdfPath={pdfVaultPath} embed />
            </Suspense>
          </div>
        ) : (
          // webhost-ok: 固定已知嵌入(Chromium 内置 PDF 阅读器),无 sandbox 属性 → 不削能力
          <iframe className="embed-pdf" src={url} title={name} />
        )
      )}
      {open && (fileKind === 'video' || fileKind === 'audio') && (
        <MediaPlayer kind={fileKind} url={url} name={name} pagePath={pagePath} loc={loc ?? null} insertAfter={insertAfter} />
      )}
    </div>
  )
}

export function CrossNoteEmbed({ target, pagePath, readOnly }: { target: string; pagePath: string; readOnly: boolean }): ReactElement {
  const t = useT()
  const openWikiLink = usePageStore((s) => s.openWikiLink)
  const loadPage = usePageStore((s) => s.loadPage)
  const pages = usePageStore((s) => s.pages)
  const linkVersion = usePageStore((s) => s.linkGraphVersion)
  const [embed, setEmbed] = useState<EmbedDisplayState>('loading')
  const identityRef = useRef<EmbedIdentity | null>(null)
  const requestRef = useRef(0)
  // 评审 L-15:`|别名 / |宽度` 在这里就剥掉(不止靠各宿主的解析器 —— 没跟上的后端也不再对 `![[笔记|300]]`
  // 报「嵌入丢失」);sourcePath = 本篇,被嵌笔记按它就近解析、`![[#标题]]` 的空笔记名也指它。
  const { note, subpath } = splitNoteEmbed(target)
  const wire = subpath ? `${note}#${subpath}` : note
  useEffect(() => {
    const identity = { wire, pagePath }
    const identityChanged = embedIdentityChanged(identityRef.current, identity)
    identityRef.current = identity
    const requestId = ++requestRef.current
    let alive = true
    if (identityChanged) setEmbed('loading')
    // IPC 面可选调用:web/harness 环境没有 resolveEmbed 时按「未解析」降级,不炸组件。
    Promise.resolve(wire ? amadeus.resolveEmbed?.(wire, pagePath) ?? null : null)
      .then((r) => {
        if (alive && requestRef.current === requestId) setEmbed((previous) => updateEmbedDisplayState(previous, r))
      })
      .catch(() => {
        if (alive && requestRef.current === requestId) setEmbed((previous) => updateEmbedDisplayState(previous, null))
      })
    return () => { alive = false }
  }, [wire, pagePath, linkVersion])
  // 丢失壳的「创建」(Obsidian 同款):只在**笔记本身不存在**时给 —— 笔记在、只是标题 / 块锚找不到,新建笔记帮不上忙;
  // 只读宿主(分享页)不给。走 openWikiLink 的全套闸(已有文件 / 画板 / 插件文件类型绝不被覆盖成空笔记),
  // 它落到「询问创建」时直接确认(用户点的就是「创建」,不再问第二遍),新笔记落在本篇的 .fd 下,嵌入随即就近解析到它。
  const creatable = !readOnly && embed === null && !!note && !resolvePageName(note, pages, pagePath)
  const create = (): void => {
    const st = usePageStore.getState()
    st.openWikiLink(note, pagePath)
    if (usePageStore.getState().pendingWikiCreate?.name === note) void usePageStore.getState().confirmWikiCreate()
  }
  const et = embed && embed !== 'loading' ? getBlockType(embed.type) : undefined
  const EmbedEditor = et?.Editor
  return (
    <div className="embed-body">
      <div className="embed-head">
        <span className="embed-badge" title={t('uembed.crossNote')}>{t('uembed.badge')}</span>
        {embed && embed !== 'loading' && (
          <button className="embed-src" onClick={() => void loadPage(embed.owner)} title={t('uembed.editAtSource')}>
            {stripPageBasename(embed.owner)} ↗
          </button>
        )}
      </div>
      {embed === 'loading' ? (
        <div className="embed-loading">{t('uembed.resolving')}</div>
      ) : embed && EmbedEditor ? (
        <EmbedEditor
          blockId="uembed"
          content={embed.content}
          pagePath={embed.owner}
          readOnly
          onChange={noop}
          onInsertAfter={noop}
          onDeleteEmpty={noop}
          onMergePrev={noop}
          onArrowOut={noop}
          onMoveDir={noop}
          focusPlace={null}
          onFocused={noop}
          requestSelfFocus={noop}
          onOpenWiki={(name, o) => openWikiLink(name, embed.owner, o)}
          getPageNames={() => pages}
        />
      ) : (
        <div className="embed-missing">
          {t('uembed.embedMissing')}<code>{target}</code>
          {creatable && (
            <button type="button" className="embed-media-btn embed-create" title={t('uembed.createTip', { name: note })} onClick={create}>
              {t('uembed.create')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function EmbedBody({ kind, placement, pagePath, replaceText, insertAfter, startTask, onOpen, toc, readOnly = false, resizeDraw }: {
  kind: EmbedKind
  placement: string
  pagePath: string
  /** 白板卡片拖完把手:把 `|宽x高` 写回本块源码(单事务)。 */
  resizeDraw?: (width: number, height: number) => boolean
  /** 目录块读文档 / 订阅变化 / 跳转那一面(只有 toc 用)。 */
  toc: TocDocSource
  /** 与右上角「打开」键同一个动作(文件卡整张点击用);缺 = 这类嵌入不给打开。 */
  onOpen?: (newTab: boolean) => void
  startTask: (spec: DocAgentSpec, mode: 'task' | 'prompt') => Promise<{ sessionId?: string }>
  /** 组件要求改写源文本(书签改 URL / db 换视图 / 按钮改配置)→ 单事务替换节点内文。 */
  replaceText: (next: string) => void
  /** 在本块之后插入若干段(截帧的「图片 + 回源锚点」)。 */
  insertAfter: (md: string) => void
  /** 只读宿主(公开分享页):嵌入体只展示 —— 多维表/画板进各自的只读态,一切改写源文本的回调都不接。 */
  readOnly?: boolean
}): ReactElement {
  // 只读时源文本一律不改:回调本体是 PM 事务,PM 在 editable=false 下照样接受 dispatch,不在这里挡就会改内存 doc。
  const rewrite = readOnly ? () => {} : replaceText
  switch (kind.k) {
    case 'document-agent':
      return <DocumentAgentBlock kind={kind.type} src={kind.src} pagePath={pagePath} readOnly={readOnly}
        activeInstructions={kind.activeInstructions} onChange={rewrite} onStart={startTask}
        onOpen={(id) => readTangu()?.openDocumentTask?.(id)} />
    case 'db':
      return (
        <DatabaseEmbed
          target={kind.name}
          placement={placement}
          pagePath={pagePath}
          initialView={kind.view ?? undefined}
          readOnly={readOnly}
          onViewChange={(v) => rewrite(v ? `![[${kind.name}|${v}]]` : `![[${kind.name}]]`)}
        />
      )
    case 'draw':
      // 预览卡 + 原地编辑(卡片视图方案 A):打开 = 右上「打开」同一个动作;只读页不出「编辑」、也不改尺寸。
      return <DrawingCard target={kind.target} pagePath={pagePath} readOnly={readOnly} height={kind.h} onOpen={onOpen} onResize={readOnly || kind.fixed ? undefined : resizeDraw} />
    case 'plugin':
      return <PluginEmbed target={kind.target} pagePath={pagePath} />
    case 'file':
      return (
        <FileEmbed
          name={kind.name} fileKind={kind.fileKind} pagePath={pagePath} onOpen={onOpen}
          loc={kind.loc} badAnchor={kind.badAnchor} insertAfter={readOnly ? () => {} : insertAfter}
        />
      )
    case 'note':
      return <CrossNoteEmbed target={kind.target} pagePath={pagePath} readOnly={readOnly} />
    case 'bookmark':
      // 卡片 ⇄ 内嵌互转就是同一行文本的两种字面,可逆无损(Notion / AFFiNE 的三态互转同款)。
      // 只读语境按 BookmarkCard 的契约**不传**回调(传 noop = 铅笔照给、改完静默丢,见其 props 注)。
      return readOnly
        ? <BookmarkCard url={kind.url} />
        : <BookmarkCard url={kind.url} onChangeUrl={(next) => replaceText(next)} onEmbed={() => replaceText(`![[${wikiSafeUrl(kind.url)}]]`)} />
    case 'web':
      return <WebEmbed url={kind.url} toCard={() => rewrite(kind.url)} />
    case 'button': {
      const spec = parseButtonBlock(buttonFence(kind.src))
      if (!spec) return <span /> // 不可达:classifyEmbed 已把坏 JSON 交回普通代码块
      return <ButtonBlock spec={spec} readOnly={readOnly} onChange={(next: ButtonSpec) => rewrite(codeBody(serializeButtonBlock(next)))} />
    }
    case 'sketch':
      return <SketchCards items={[{ callId: 'note-sketch', html: kind.src }]} />
    case 'toc':
      // 只读页照样列、照样能点跳转(跳转不改文档)。
      return <TocBlock src={kind.src} source={toc} />
  }
}

/** code_block 内文 → parseButtonBlock 认的整个围栏(分类与渲染共用一份拼法)。 */
function buttonFence(body: string): string {
  return '```forsion-button\n' + body + '\n```'
}

/** serializeButtonBlock 给的是整个 fence;code_block 内文替换只要 body。 */
function codeBody(fence: string): string {
  const m = /^```forsion-button[ \t]*\r?\n([\s\S]*?)\r?\n?```$/.exec(fence.trim())
  return m ? m[1] : fence
}

// ── 装饰层本体 ────────────────────────────────────────────────────────────────────────
interface WidgetEntry {
  root: Root
  dom: HTMLElement
  text: string
  render: (kind: EmbedKind) => void
  /** 此刻握着 dom 的 PM widget 视图数(toDOM +1 / destroy −1)。同 key 的嵌入挪了位置(上方删段、
   *  移块、外部换序)时 PM 会**新建**一个 widget 视图 —— toDOM 从这里取回同一个 dom —— 再销毁旧的;
   *  旧的 destroy 若无条件 unmount,新视图手里就是一个 React 根已卸的空壳(高 0,打字也不自愈,P-02)。
   *  所以 root 的寿命跟内容身份(dkey)走,归零才卸。 */
  refs: number
}

// 数据库视图名是配置,不是组件身份。把 |视图名 放进 key 会让每次切视图卸载整张表,
// 连搜索、焦点、滚动和弹层一起丢掉。同路径的多个嵌入仍用出现序号区分各自的局部状态。
// 白板卡片同理:`|宽x高` 是尺寸,拖把手改高 = 改这段文本;按全文当身份就是换 key 重挂,编辑态当场被踢掉。
const widgetIdentity = (kind: EmbedKind, text: string): string =>
  kind.k === 'db' ? `db:${kind.name}` : kind.k === 'draw' ? `draw:${kind.target}` : kind.k === 'document-agent'
    ? `document-agent:${kind.type}:${kind.type === 'instructions' ? '' : parseDocAgentSpec(kind.src)?.id}` : `${kind.k}:${text}`

interface EmbedMatch { node: ProseNode; pos: number; inline: boolean }

/** Embed-only soft lines get individual widgets, without splitting paragraphs or
 * changing the user's persisted Markdown. Positions retain the paragraph convention. */
export function embedMatches(node: ProseNode, pos: number): EmbedMatch[] {
  if (classifyEmbed(node)) return [{ node, pos, inline: false }]
  if (node.type.name !== 'paragraph') return []
  const source = buildBlockString(node)
  if (!source.includes('\n') || !source.includes('![[')) return []
  const matches: EmbedMatch[] = []
  let offset = 0
  for (const line of source.split('\n')) {
    const bang = node.nodeAt(offset + Math.max(0, line.indexOf('!')))
    if (EMBED_RE.test(line.trim()) && !bang?.marks.some((m) => m.type.name === 'amadeusEscaped')) {
      const part = node.type.create(node.attrs, node.content.cut(offset, offset + line.length))
      if (part.textContent === line && classifyEmbed(part)) matches.push({ node: part, pos: pos + offset, inline: true })
    }
    offset += line.length + 1
  }
  return matches
}

function embedAt(doc: ProseNode, pos: number): EmbedMatch | null {
  const $from = doc.resolve(Math.min(pos + 1, doc.content.size))
  return $from.depth ? embedMatches($from.parent, $from.before()).find((m) => m.pos === pos) ?? null : null
}

interface EmbedLayerState {
  decos: DecorationSet
  sourcePos: number | null
  /** 正在键入的「整段一个 URL」段落(I-13):光标还在里面时不交给书签卡,离开(或失焦)才落成卡片。 */
  pendingPos: number | null
  /** 光标所在的那条文件引用嵌入段(源码正露在嵌入体上方);不在任何一条里 = null。 */
  revealPos: number | null
}

/** 这次事务的全部改动都落在 [from, to](新文档坐标)之内 —— 即「就地键入」,不是回灌 / 整块替换 / 插入新段。 */
function changedOnlyWithin(tr: Transaction, from: number, to: number): boolean {
  let ok = true
  tr.mapping.maps.forEach((map, i) => {
    const rest = tr.mapping.slice(i + 1)
    map.forEach((_os, _oe, ns, ne) => {
      if (rest.map(ns, -1) < from || rest.map(ne, 1) > to) ok = false
    })
  })
  return ok
}

/** 这次事务动没动到嵌入(长笔记打字快路径):每一步改动都落在单个文本块里、且这个块改前改后都不是嵌入 → 没动到。
 *  这时整篇重建装饰得到的是同一份结果(嵌入的类别、全文、同文序号、所在层级都没变),沿用旧装饰 map 过去即可;
 *  拿不准的(跨块、拆段 / 合段、包进列表、改到嵌入段自己)一律算动到了,照旧整篇重建。只加标记的步骤没有改动区间,不改全文。 */
export function embedsUntouched(tr: Transaction): boolean {
  let ok = true
  tr.steps.forEach((step, i) => {
    if (!ok) return
    const before = tr.docs[i]
    const after = tr.docs[i + 1] ?? tr.doc
    let ranges = 0
    step.getMap().forEach((oldFrom, oldTo, newFrom, newTo) => {
      ranges++
      if (ok && !(inPlainTextblock(before, oldFrom, oldTo) && inPlainTextblock(after, newFrom, newTo))) ok = false
    })
    // 不挪位置的步骤 StepMap 是空的:加 / 去标记不影响认嵌入(只看文本),改节点属性(代码块语言)会,整篇重建
    if (!ranges && (!(step instanceof AddMarkStep || step instanceof RemoveMarkStep) ||
      ['code', 'inlineCode', 'amadeusEscaped'].includes(step.mark.type.name))) ok = false
  })
  return ok
}
function inPlainTextblock(doc: ProseNode, from: number, to: number): boolean {
  const $from = doc.resolve(from)
  return $from.parent.isTextblock && $from.depth > 0 && $from.sameParent(doc.resolve(to)) && !embedMatches($from.parent, $from.before()).length
}

const DB_DRAG = 'application/x-amadeus-embed-drag'
const DB_DRAG_SCOPE = '.amx-db-kanban, .amx-db'

export function createEmbedLayer(opts: {
  path: string
  readOnly?: boolean
  flush?: () => Promise<void>
  alive?: () => boolean
  /** 右上角「打开」键的落点(newTab = ⌘/Ctrl+点击)。宿主传本面板 store 的 openWikiLink,与点双链同一口径;缺省走活动面板。 */
  open?: (target: string, o?: { newTab?: boolean }) => void
  /** 跳转落点闪一下(目录块点条目后;宿主传 flashCiteTip,与大纲 / 引用跳转同一片覆盖层)。 */
  flash?: (rect: DOMRect) => void
}): MilkdownPlugin[] {
  const plugin = $prose(() => {
    const key = embedSourceKey
    const roots = new Map<string, WidgetEntry>() // key → 活 widget(同 key 复用,PM 不重建 DOM)
    let dbDrag: {
      widget: string; source: Element; scope: Element; id: string
      ref: string; db: DbFile; cancel: () => void
    } | null = null

    const stopDbDrag = (event: Event, widget: string, kind: Extract<EmbedKind, { k: 'db' }>): boolean => {
      if ((event.type !== 'mousedown' && event.type !== 'dragstart') || !(event.target instanceof Element)) return false
      const source = event.target.closest('[draggable="true"]')
      if (!source?.matches('.amx-db-card, .amx-db-rowdrag, .amx-db-thbtn, .amx-db-group-option')) return false
      // PM 在 dragstart 解除按下时的鼠标监听，两件事要一起留给表内控件。
      if (event.type === 'mousedown') return (event as MouseEvent).button === 0
      // 来源卸载后 dragend 可能到不了窗口，画布不能把这次起拖记为正文拖动。
      event.stopPropagation()
      const data = (event as DragEvent).dataTransfer
      const id = data?.getData('text/plain')
      // 笔记视图的行 ID 是文件路径。原生拖动只带标记，不能把路径交给窗口外的接收方。
      data?.clearData()
      const scope = source.closest(DB_DRAG_SCOPE)
      const target = kind.view && amadeus.hostCaps?.dbViewRefs ? `${kind.name}|${kind.view}` : kind.name
      const ref = fileReferenceKey(opts.path, target)
      const db = useDbStore.getState().entries[ref]?.data
      if (!data || !id || !scope || !db) {
        event.preventDefault()
        return true
      }
      data.setData(DB_DRAG, '1')
      dbDrag?.cancel()
      const controller = new AbortController()
      const { signal } = controller
      const cancel = (): void => {
        controller.abort()
        dbDrag = null
      }
      dbDrag = { widget, source, scope, id, ref, db, cancel }
      source.addEventListener('dragend', cancel, { signal })
      window.addEventListener('blur', cancel, { signal })
      window.addEventListener('dragstart', cancel, { signal, capture: true })
      return true
    }

    // 块层先于编辑器捕获 drop。即使失焦或来源已卸载，也不能让它按当前选区搬走正文。
    const onDbDrop = (drop: DragEvent): void => {
      if (!drop.dataTransfer?.types.includes(DB_DRAG) || drop.dataTransfer.types.includes('Files')) return
      drop.preventDefault()
      drop.stopPropagation()
      if (!dbDrag) return
      const { widget, source, scope, id, ref, db } = dbDrag
      dbDrag.cancel()
      // 同路径重载可以复用卡片 DOM 和行 ID，但新表可能把这个 ID 当成笔记路径。
      const embed = roots.get(widget)?.dom
      if (!embed || useDbStore.getState().entries[ref]?.data !== db) return
      const view = viewRef
      const target = drop.target
      if (!view || !view.dom.contains(source) || !(target instanceof Element) || target.closest(DB_DRAG_SCOPE) !== scope) return
      if (source.matches('.amx-db-card') && target.closest('.amx-db-lane')?.parentElement !== scope) return

      const sel = view.state.selection
      if (sel instanceof NodeSelection || (sel instanceof TextSelection && !sel.$from.sameParent(sel.$to))) {
        const caret = TextSelection.findFrom(sel.$head, 1, true) ?? TextSelection.findFrom(sel.$head, -1, true)
        if (!caret) return
        view.dispatch(view.state.tr.setSelection(caret))
      }
      // 原生 drop 的数据只读。仅在来源组件内按原坐标交付标识，禁止默认的正文插入。
      const dataTransfer = new DataTransfer()
      dataTransfer.setData('text/plain', id)
      const local = new DragEvent('drop', {
        bubbles: true, cancelable: true, dataTransfer, clientX: drop.clientX, clientY: drop.clientY,
      })
      local.preventDefault()
      // 表格的 React 根在嵌入外壳内。交给它之后，不能再让画布把标识当成外部文本。
      const keepLocal = (e: DragEvent): void => { if (e === local) e.stopPropagation() }
      embed.addEventListener('drop', keepLocal)
      try { target.dispatchEvent(local) } finally { embed.removeEventListener('drop', keepLocal) }
    }

    // Async tasks follow the original node, never a later copy with the same persisted ID.
    const taskSources = new Set<{ from: number; to: number; deleted: boolean }>()
    // 目录块订阅「文档变了」:装饰快路径下 widget 不重渲染(别处标题改了,本块文字没变),它得自己知道。
    // 和 roots 同寿命:插件视图原地重配(拆了又建)时订阅不断。
    const docListeners = new Set<() => void>()
    const tocSource: TocDocSource = {
      doc: () => viewRef?.state.doc ?? null,
      subscribe: (fn) => {
        docListeners.add(fn)
        return () => { docListeners.delete(fn) }
      },
      // 标题在折起的小节 / 列表子项里:先逐层展开(纯会话装饰,不改文档),不然取到的是 0 尺寸的节点、点了没反应。
      // pos + 1:标题本身是隐藏区的第一块时,它的前位恰好等于区间起点,isHiddenAt 只认区间内部。
      nodeDom: (pos) => {
        const v = viewRef
        if (!v) return null
        unfoldToReveal(v, pos + 1)
        return v.nodeDOM(pos)
      },
      flash: (rect) => opts.flash?.(rect),
    }

    // 插件后注册的嵌入渲染器只在下一次整篇重建时生效;快路径看到表换了就不走捷径。
    let builtWith = usePluginStore.getState().embedRenderers
    const buildDecos = (doc: ProseNode, selFrom: number, selTo: number, sourcePos: number | null, pendingPos: number | null = null, revealPos: number | null = null): DecorationSet => {
      builtWith = usePluginStore.getState().embedRenderers
      const decos: Decoration[] = []
      const seen = new Map<string, number>() // 同文嵌入按出现序号区分身份(Codex 终审 P1:同 key 共享 DOM 会互相拆台)
      const visit = (node: ProseNode, pos: number, inline = false): void => {
        const kind = classifyEmbed(node)
        if (!kind) return
        if (kind.k === 'document-agent') kind.activeInstructions = doc.resolve(pos).depth === 0
        const baseKey = widgetIdentity(kind, node.textContent)
        const nth = seen.get(baseKey) ?? 0
        seen.set(baseKey, nth + 1)
        // 文件引用(soft):嵌入体恒渲染,光标在这一行时只是不藏源码(见下);`</>` 对它等于把光标送进源码。
        // 其余:只有 `</>` 写下的显式 sourcePos 才让位;方向键/普通点击即使把选区落进隐藏文本,
        // 也继续呈现附件整体(难源码编辑块契约)。
        const soft = softSourceKind(kind)
        if (!soft && sourcePos === pos && selTo > pos && selFrom < pos + node.nodeSize) return
        // 正在键入的裸 URL 段(I-13):还没写完(`https://f` 就已经匹配 URL_RE),此刻变卡 = 源码被藏、光标被弹走。
        if (pendingPos === pos) return
        const dkey = `${baseKey}#${nth}`
        const entry = roots.get(dkey)
        // 白板段只改了 marks / 行内节点时 textContent 不变:把 fixed 也算进去,把手跟着出现 / 消失。
        const renderedText = kind.k === 'document-agent' ? `${kind.activeInstructions}:${node.textContent}`
          : kind.k === 'draw' && kind.fixed ? `fixed:${node.textContent}` : node.textContent
        if (entry && entry.text !== renderedText) {
          entry.text = renderedText
          entry.render(kind) // 包括撤销/外部回灌:更新 initialView,保留 React 组件身份。
        }
        const revealed = soft && revealPos === pos
        decos.push(Decoration.inline(pos + 1, pos + node.nodeSize - 1,
          { class: revealed ? 'unified-embed-line-src' : 'wikilink-src-hidden' }, { embedSource: true, revealed, attachment: kind.k !== 'note' }))
        // 本段已归块级嵌入 → 给段落打标,行内双链层渲出来的那条链接由 CSS 收掉(2026-08-22 实报:
        // 嵌入体底下多挂一条下划线的笔记名)。inline 装饰只藏得住**文本**,藏不住 wikilink.ts 的
        // widget —— 而那层不能一刀切跳过整段:嵌入体内的只读 MarkdownBlock 没装本层,那里的
        // `![[x]]` 正是靠行内双链渲的。所以判据留在这里,由「本层确实接手了」这件事本身表达。
        if (!inline) decos.push(Decoration.node(pos, pos + node.nodeSize, { class: `unified-embed-host${soft ? ' unified-embed-soft' : ''}${revealed ? ' unified-embed-src' : ''}` }))
        decos.push(
          Decoration.widget(
            // 文件引用的嵌入体挂在**段尾**:源码露出来时自然排在它上方(Obsidian 的摆法),显隐之间 widget 不换位置、
            // DOM 不动(挪 DOM 会让正在播的视频停掉、iframe 重载)。其余类别照旧挂段首。
            soft ? pos + node.nodeSize - 1 : pos + 1,
            (view) => {
              const cached = roots.get(dkey)
              if (cached) {
                // 同一内容身份换了个 widget 视图(嵌入被挪位 / PM 重建父节点):交回同一棵,记一笔持有。
                cached.refs++
                return cached.dom
              }
              const dom = document.createElement('div')
              dom.className = kind.k === 'draw' ? 'unified-embed unified-embed--draw' : 'unified-embed'
              dom.contentEditable = 'false'
              // 同文嵌入按出现序号定位(与 dkey 同口径):第二个附件的源码钮不许改到第一个。
              const findNth = (v: EditorView): { at: number; size: number; node: ProseNode; inline: boolean } | null => {
                let i = 0
                let hit: { at: number; size: number; node: ProseNode; inline: boolean } | null = null
                v.state.doc.descendants((n, p) => {
                  if (hit) return false
                  // 定位与组件 key 共用判据,切 DB 视图后闭包仍能定位原来的嵌入;
                  // 非数据库照旧按类别 + 全文区分,避免同文代码块与段落互相误认。
                  for (const match of embedMatches(n, p)) {
                    const candidate = classifyEmbed(match.node)
                    if (candidate && widgetIdentity(candidate, match.node.textContent) === baseKey) {
                      if (i === nth) {
                        hit = { at: match.pos, size: match.node.nodeSize, node: match.node, inline: match.inline }
                        return false
                      }
                      i++
                    }
                  }
                  return true
                })
                return hit
              }
              // 外壳空白处 = 选中整块;真正的附件控件继续拿自己的点击。源码不再绑双击,
              // 唯一入口是下面悬停出现的 `</>`。
              dom.addEventListener('mousedown', (e) => {
                if (e.button !== 0) return
                const target = e.target as HTMLElement
                if (target !== dom && target.parentElement !== dom) return
                if (target.closest('.amx-src-btn, .amx-img-resize, button, a, input, textarea, select, iframe, webview, video, audio, [contenteditable="true"]')) return
                const v = viewRef
                if (!v) return
                const hit = findNth(v)
                if (!hit) return
                e.preventDefault()
                e.stopPropagation()
                v.dispatch(v.state.tr.setSelection(hit.inline
                  ? TextSelection.create(v.state.doc, hit.at + 1, hit.at + hit.size - 1)
                  : NodeSelection.create(v.state.doc, hit.at)))
                v.focus()
              })
              const replaceText = (next: string): void => {
                const v = viewRef // 闭包必须抓活引用:init 期建的 widget 那会儿还没有 view
                if (!v) return
                const hit = findNth(v) // 同文嵌入按出现序号回写,不许写错对象
                if (!hit) return
                v.dispatch(v.state.tr.insertText(next, hit.at + 1, hit.at + hit.size - 1))
              }
              // 宽度 `![[…|560]]`:像图片一样拖右缘把手改宽,高度交给各自的 aspect-ratio / 内容高。
              // 只给网页与媒体/PDF —— db/画板/插件/跨笔记各有自己的尺寸语义,而 `|` 段在那些形态上
              // 另有含义(视图名 / 别名)。
              const resizable = kind.k === 'web' || (kind.k === 'file' && kind.fileKind !== 'other')
              const w = kind.k === 'web' || kind.k === 'file' ? kind.w : undefined
              if (w) dom.style.width = `${w}px`
              // ⚠️ React 的 createRoot 在首次提交时会清空容器 —— 把手若是 dom 的子节点会被一起抹掉。
              // 所以可缩放时多套一层:React 只管里层,把手留在外层(它也正是被量宽度的那个元素)。
              const host = document.createElement('div')
              host.className = 'unified-embed-body'
              dom.appendChild(host)
              if (resizable) {
                const inner = EMBED_RE.exec(node.textContent.trim())?.[1]
                if (inner !== undefined) {
                  // ponytail: 落盘即改块内文本 → dkey 变 → widget 重挂,拖完播放中的视频/网页会重载一次。
                  // 要免掉就得把宽度挪出正文(节点 attrs),那是另一套落盘格式,不值。
                  attachResizeHandle(dom, dom, (width) => replaceText(`![[${withEmbedWidth(inner, width)}]]`))
                }
              }
              /** 白板卡片改高:按此刻的源码(闭包里的 node 已过期)换掉末段尺寸,写成 `|宽x高`。没变就不写。
               *  整段换文本只在纯文本段上做(isPlainEmbedText):段里有行内图片 / 别名带格式时不写,返回 false(卡片弹回原高)。
               *  每次改高单独一步撤销(closeHistory):两次松手落在 500ms 内也不并成一步。 */
              const resizeDraw = (width: number, height: number): boolean => {
                const v = viewRef
                const hit = v ? findNth(v) : null
                if (!v || !hit || !isPlainEmbedText(hit.node)) return false
                const text = hit.node.textContent.trim()
                const inner = EMBED_RE.exec(text)?.[1]
                if (inner === undefined) return false
                const next = `![[${withEmbedSize(inner, width, height)}]]`
                if (next !== text) v.dispatch(closeHistory(v.state.tr.insertText(next, hit.at + 1, hit.at + hit.size - 1)))
                return true
              }
              /** 「打开」:右上角键、文件卡整张、右键菜单共用。目标点击时现算(源码被改过,闭包里的 kind 已过期)。 */
              const openNow = (newTab: boolean): void => {
                const v = viewRef
                const hit = v ? findNth(v) : null
                const node = hit?.node
                const now = node ? classifyEmbed(node) : kind
                const target = now ? openTargetOf(now) : null
                if (!target) return
                const o = newTab ? { newTab: true } : undefined
                if (opts.open) opts.open(target, o)
                else usePageStore.getState().openWikiLink(target, opts.path, o)
              }
              /** 显式露源码(`</>` 与右键菜单的「编辑链接」)。 */
              const revealSrc = (): void => {
                const v = viewRef
                if (!v) return
                const hit = findNth(v)
                if (!hit) return
                const tr = v.state.tr.setSelection(TextSelection.near(v.state.doc.resolve(hit.at + 1)))
                tr.setMeta(key, { sourcePos: hit.at })
                v.dispatch(tr)
                v.focus()
              }
              const root = createRoot(host)
              // 独立根跨不过 LocaleProvider:子组件(书签卡/媒体/网页/按钮/多维表/画板/跨笔记编辑器)全走 useI18n,
              // 不包就恒回落中文(评审 R-15)。HostLocaleProvider 只订 currentLocale,切语言整棵树跟着重渲。
              const render = (nextKind: EmbedKind): void => root.render(
                <HostLocaleProvider>
                <EmbedBody
                  kind={nextKind}
                  placement={dkey}
                  pagePath={opts.path}
                  onOpen={openTargetOf(nextKind) !== null ? openNow : undefined}
                  readOnly={!!opts.readOnly}
                  insertAfter={(md) => {
                    // 本层的语法(`![[x]]` / `[[x#t=95|01:35]]`)都是**段落里的纯文本**,所以插入
                    // 不需要 markdown parser —— 直接建段落节点,序列化回磁盘就是原样那几行。
                    const v = viewRef
                    if (!v) return
                    const hit = findNth(v)
                    if (!hit) return
                    if (hit.inline) {
                      v.dispatch(v.state.tr.insertText(`\n${md}`, hit.at + hit.size - 1))
                      return
                    }
                    const para = v.state.schema.nodes.paragraph
                    if (!para) return
                    const blocks = md.split(/\n{2,}/).map((line) => para.create(null, line ? v.state.schema.text(line) : null))
                    v.dispatch(v.state.tr.insert(hit.at + hit.size, blocks))
                  }}
                  startTask={async (spec, mode) => {
                    const probe = readTangu()
                    const originalRoot = usePageStore.getState().vaultRoot
                    const originalView = viewRef
                    const hit = originalView && findNth(originalView)
                    if (!hit) throw new Error(translate('documentTask.sourceGone'))
                    const source = { from: hit.at, to: hit.at + hit.size, deleted: false }
                    taskSources.add(source)
                    try {
                    const current = (): DocAgentSpec | null => {
                      if (source.deleted || opts.readOnly || !viewRef || viewRef !== originalView || opts.alive?.() === false || usePageStore.getState().vaultRoot !== originalRoot) return null
                      const n = viewRef.state.doc.nodeAt(source.from)
                      if (!n || source.from + n.nodeSize !== source.to) return null
                      const kind = classifyEmbed(n)
                      if (kind?.k !== 'document-agent' || kind.type !== mode) return null
                      const value = n ? parseDocAgentSpec(n.textContent) : null
                      return value?.id === spec.id && value.prompt === spec.prompt && value.agent === spec.agent ? value : null
                    }
                    if (!current() || !opts.flush) throw new Error(translate('documentTask.sourceGone'))
                    await opts.flush()
                    if (!current() || !viewRef) throw new Error(translate('documentTask.sourceGone'))
                    const instructions = pageInstructionContext(instructionsOf(viewRef.state.doc), opts.path)
                    const prompt = `${spec.prompt.trim()}\n\nSource note: ${JSON.stringify(opts.path)}. Read the source note before editing it.\n${instructions}`
                    if (mode === 'prompt') {
                      const result = await probe?.startChat?.({ agent: spec.agent, prompt, send: false,
                        ...(probe?.hostExecution?.() && originalRoot ? { cwd: originalRoot } : {}), alive: () => !!current() })
                      if (!result?.ok) throw new Error(result?.error || translate('docagent.unavailable'))
                      return {}
                    }
                    const linked = current()?.sessionId
                    if (linked) return { sessionId: linked }
                    if (!originalRoot || !probe?.submitDocumentTask) throw new Error(translate('docagent.unavailable'))
                    const result = await probe.submitDocumentTask({
                      key: `${originalRoot}\n${opts.path}\n${spec.id}`, agent: spec.agent, prompt, vaultRoot: originalRoot,
                      alive: () => !!current(),
                      onCreated: async (sessionId) => {
                        const value = current()
                        if (!value || (value.sessionId && value.sessionId !== sessionId)) throw new Error(translate('documentTask.sourceGone'))
                        const v = viewRef!
                        v.dispatch(v.state.tr.insertText(serializeDocAgentSpec({ ...value, sessionId }), source.from + 1, source.to - 1))
                        await opts.flush!()
                        if (current()?.sessionId !== sessionId) throw new Error(translate('documentTask.sourceGone'))
                      },
                    })
                    if (!result.ok) throw new Error(result.error || translate('docagent.startFailed'))
                    return { sessionId: result.sessionId }
                    } finally { taskSources.delete(source) }
                  }}
                  replaceText={replaceText}
                  resizeDraw={resizeDraw}
                  toc={tocSource}
                />
                </HostLocaleProvider>,
              )
              render(kind)
              attachSourceButton(dom, view, revealSrc)
              dom.querySelector('.amx-src-btn')?.classList.add('amx-src-btn--block')
              // 「打开」键:文件引用(soft 那五类)+ 网页嵌入(系统浏览器)。白板卡片自己右上有「在白板中打开」,不再挂第二套。
              if (openTargetOf(kind) !== null && kind.k !== 'draw') {
                attachOpenButton(dom, view, openNow, true, kind.k === 'web' ? translate('uembed.openBrowser') : undefined)
              }
              // 右键 = 这份文件 / 这个网页的菜单(同右键一条双链,amadeusLinkMenu 接);块菜单仍走 ⠿ 把手。
              // 只认这一块自己的外壳、卡片、标题行、网页卡、右上角键:PDF 阅读区 / 视频 / 多维表格子 / 插件 / 嵌入笔记正文里
              // 各有各的右键;里层自己弹了菜单(多维表视图标签等 preventDefault 过)也不抢。
              dom.addEventListener('contextmenu', (e) => {
                if (e.defaultPrevented) return
                const t = e.target as HTMLElement
                // 嵌入笔记里还有一个编辑器(它的图片键、它自己的嵌入):那是里面那份的事,不归外层这一块
                const pm = t.closest('.ProseMirror')
                if (pm && pm !== viewRef?.dom) return
                const btn = t.closest('.amx-src-btn')
                const area = t.closest('.embed-file, .embed-media-head, .embed-head, .amx-db-head, .amx-web, .amx-bm-video, .amx-drawcard-shield')
                const zone = t === dom || t.parentElement === dom || btn?.parentElement === dom || (!!area && area.closest('.unified-embed') === dom)
                if (!zone) return
                const v = viewRef
                const hit = v ? findNth(v) : null
                const node = hit?.node
                const now = node ? classifyEmbed(node) : kind
                const inner = now ? openTargetOf(now) : null
                if (!inner) return
                const edit = v?.editable ? revealSrc : undefined
                const taken = !dom.dispatchEvent(new CustomEvent('amadeus:wikilink-menu', {
                  // attachment:非笔记嵌入(附件 / 多维表 / 画板 / 插件文件 / 网页)—— 丢了也不给「创建笔记」
                  bubbles: true, cancelable: true, detail: {
                    inner, x: e.clientX, y: e.clientY, edit, embed: true, attachment: now?.k !== 'note',
                    mediaLocation: now?.k === 'file' ? now.loc : undefined,
                  },
                }))
                if (!taken) return // 没挂菜单宿主:照旧交给块层(块菜单)
                e.preventDefault()
                e.stopPropagation()
              })
              roots.set(dkey, { root, dom, text: renderedText, render, refs: 1 })
              return dom
            },
            {
              key: dkey,
              side: soft ? 1 : -1,
              ignoreSelection: true,
              // ⚠️ 嵌入体里的输入控件(多维表公式框/单元格/搜索、插件表单、嵌入笔记的第二个编辑器)按键
              // **必须止步于此**:widget 装饰默认不拦事件,PM 的 eventBelongsToView 一路走到 view.dom,
              // 于是 baseKeymap 的 Backspace 拿**外层**选区跑 joinBackward —— 段落被合并、选区落进本节点,
              // 外层 PM 仍会收到按键并误做 joinBackward;hard-source 状态不会因此自动露源码,
              // 但文档结构一样会被错误合并,所以仍必须把控件事件止在 widget 内。
              // (2026-09-01 用户实报「公式框里按删除键,整张多维表变源码」。这洞比 2.8 那批列型早,
              //  只是公式框是第一个让人连按删除键的地方。Enter 没事只因各控件自己 preventDefault 了,
              //  普通字母没事只因它压根没进 keymap —— 都不是防线。)
              stopEvent: (e: Event) => {
                if (/^(key|composition|beforeinput|input|paste|cut|copy)/.test(e.type)) return true
                return kind.k === 'db' && stopDbDrag(e, dkey, kind)
              },
              destroy: () => {
                const entry = roots.get(dkey)
                if (!entry) return
                entry.refs--
                if (entry.refs > 0) return // 新位置上的 widget 视图还握着这棵(P-02)
                // 归零也先别急着删:同一次更新里 PM 可能「先拆旧、后建新」,新视图的 toDOM 要能取回
                // 同一棵。PM 渲染周期内本来也不许同步 unmount —— 推到微任务再复核一遍。
                queueMicrotask(() => {
                  if (entry.refs > 0 || roots.get(dkey) !== entry) return
                  if (dbDrag?.widget === dkey) dbDrag.cancel()
                  roots.delete(dkey)
                  entry.root.unmount()
                })
              },
            },
          ),
        )
      }
      // 整棵树都走一遍,不再逐种容器特判:分栏 cell 与**画布卡片**里的嵌入同样照渲染
      // (2026-08-22 用户实报「画布上卡里的 ![[…]] 只剩一个 ! 加个链接」—— 旧版只扫顶层 +
      // amadeusColumnRow,卡内那份根本拿不到 widget,退化成 wikilink 行内层的兜底)。
      // ⚠️ 枚举口径必须与 findNth 的 doc.descendants 逐字一致:两边错位 = 点第 n 个嵌入的 `</>`
      // 会把光标送进第 m 个的源码。
      doc.descendants((node, pos) => {
        for (const match of embedMatches(node, pos)) visit(match.node, match.pos, match.inline)
        return true
      })
      return DecorationSet.create(doc, decos)
    }

    let viewRef: EditorView | null = null
    return new Plugin<EmbedLayerState>({
      key,
      view: (v) => {
        viewRef = v
        document.addEventListener('drop', onDbDrop, true)
        return {
          update: (view, prev) => {
            if (view.state.doc !== prev.doc) for (const fn of docListeners) fn()
          },
          destroy: () => {
            document.removeEventListener('drop', onDbDrop, true)
            dbDrag?.cancel()
            for (const source of taskSources) source.deleted = true
            viewRef = null
            // 插件表原地重配(评审 G1-06:插件扩展启停)时 PM 会拆掉**全部**插件视图再同步建回来,而嵌入 widget 的 DOM
            // 原样留在文档里(装饰没变,PM 复用它们)—— 此刻无条件卸 React 根,每个嵌入都成了空壳。推到微任务再看:
            // 同一个插件实例已经建回了视图 = 只是重配,根照旧用;没人接手 = 编辑器真拆了,再卸。
            queueMicrotask(() => {
              if (viewRef) return
              for (const [, e] of roots) e.root.unmount()
              roots.clear()
            })
          },
        }
      },
      state: {
        init: (_, state) => ({ decos: buildDecos(state.doc, state.selection.from, state.selection.to, null), sourcePos: null, pendingPos: null, revealPos: null }),
        apply: (tr, old, _oldState, newState) => {
          for (const source of taskSources) {
            for (const map of tr.mapping.maps) {
              if (source.deleted) break
              const from = map.mapResult(source.from, 1)
              const to = map.mapResult(source.to, -1)
              if (from.deleted || to.deleted || from.pos >= to.pos) source.deleted = true
              source.from = from.pos
              source.to = to.pos
            }
          }
          const meta = tr.getMeta(key) as { sourcePos?: number; commit?: boolean } | undefined
          let sourcePos = old.sourcePos
          if (sourcePos != null && tr.docChanged) sourcePos = tr.mapping.map(sourcePos)
          if (meta && typeof meta.sourcePos === 'number') sourcePos = meta.sourcePos
          else if (sourcePos != null && tr.selectionSet) {
            const node = embedAt(newState.doc, sourcePos)?.node
            if (!node || newState.selection.to <= sourcePos || newState.selection.from >= sourcePos + node.nodeSize) sourcePos = null
          }
          // 键入中的裸 URL 段(I-13):就地键入(改动全落在光标所在段内,粘贴 / 拖放除外)把一段变成「整段一个 URL」
          // → 记下,光标离开该段 / 失焦(commit)才交给书签卡。回灌、整块替换、插入新段的改动范围不在单段内,不进这里;
          // 粘贴走 uiEvent=paste(「粘贴为」菜单要的正是当场成卡)。
          let pendingPos = old.pendingPos
          if (pendingPos != null && tr.docChanged) pendingPos = tr.mapping.map(pendingPos, -1)
          if (meta?.commit) pendingPos = null
          else if (tr.docChanged && newState.selection.empty && !/^(paste|drop)$/.test(String(tr.getMeta('uiEvent') ?? ''))) {
            const $h = newState.selection.$head
            const at = $h.depth > 0 ? $h.before() : -1
            if (at >= 0 && $h.parent.type.name === 'paragraph' && classifyEmbed($h.parent)?.k === 'bookmark' &&
                changedOnlyWithin(tr, at + 1, at + $h.parent.nodeSize - 1)) pendingPos = at
          }
          if (pendingPos != null) {
            const node = newState.doc.nodeAt(pendingPos)
            const { from, to } = newState.selection
            if (!node || node.type.name !== 'paragraph' || to < pendingPos + 1 || from > pendingPos + node.nodeSize - 1) pendingPos = null
          }
          // 文件引用的源码行:光标(文字选区两端)都在这条嵌入段里、且编辑器有焦点 → 露。已经露着的失焦也不收 ——
          // 点嵌入体里的控件(PDF 翻页、播放键)会让编辑器失焦,那一下收起源码 = 嵌入体上跳一行,按下和抬起落在两个元素上、点击落空。
          let revealPos: number | null = null
          const sel = newState.selection
          if (sel instanceof TextSelection && sel.$from.depth > 0 && sel.$from.sameParent(sel.$to)) {
            const match = embedMatches(sel.$from.parent, sel.$from.before()).find((m) =>
              isSoftSourceEmbed(m.node) && sel.from >= m.pos + 1 && sel.to <= m.pos + m.node.nodeSize - 1)
            const at = match?.pos ?? null
            const was = old.revealPos == null ? null : tr.docChanged ? tr.mapping.map(old.revealPos) : old.revealPos
            if (at != null && (editorFocused(newState) || was === at)) revealPos = at
          }
          if (!tr.docChanged && !tr.selectionSet && !meta && pendingPos === old.pendingPos && revealPos === old.revealPos) return { sourcePos, pendingPos, revealPos, decos: old.decos.map(tr.mapping, tr.doc) }
          // 长笔记快路径:在普通段落里打字、只挪光标,嵌入和三处位置标记都没变 → 整篇重建(doc.descendants 全树 + 每段取全文跑正则)
          // 得到的是同一份装饰,沿用旧的。露着源码(sourcePos)时选区会决定藏不藏,不走捷径。
          const mapped = (pos: number | null, assoc = 1): number | null => (pos == null ? null : tr.mapping.map(pos, assoc))
          if (!meta && sourcePos == null && old.sourcePos == null && pendingPos === mapped(old.pendingPos, -1) && revealPos === mapped(old.revealPos) &&
              builtWith === usePluginStore.getState().embedRenderers && embedsUntouched(tr)) {
            return { sourcePos, pendingPos, revealPos, decos: old.decos.map(tr.mapping, tr.doc) }
          }
          return {
            sourcePos,
            pendingPos,
            revealPos,
            decos: buildDecos(newState.doc, newState.selection.from, newState.selection.to, sourcePos, pendingPos, revealPos),
          }
        },
      },
      props: {
        decorations(state) {
          return key.getState(state)?.decos ?? null
        },
        // 键入中的裸 URL 段在失焦时落成书签卡(点到编辑器外 = 写完了)。
        handleDOMEvents: {
          blur: (view) => {
            if (key.getState(view.state)?.pendingPos != null) view.dispatch(view.state.tr.setMeta(key, { commit: true }))
            return false
          },
        },
      },
    })
  })
  return [plugin].flat()
}
