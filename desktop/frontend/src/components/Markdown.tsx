/**
 * Markdown 渲染(react-markdown + GFM + highlight.js;代码块带复制按钮)。
 * 高亮配色在 base.css 用主题 token 写(.hljs-*),不引第三方主题 CSS。
 */
import React, { useContext, useEffect, useMemo, useState } from 'react'
import type { PluggableList } from 'unified'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import { remarkCachedParse } from './markdownParse'
import { common, createLowlight } from 'lowlight'
import { toJsxRuntime } from 'hast-util-to-jsx-runtime'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import { rehypeCachedKatex } from './rehypeCachedKatex'
import 'katex/dist/katex.min.css'
import { Copy, Check, Play, ImageOff } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
import { isShellLang, runInTerminal, stripPrompt, type RunResult } from '../builtins/runCommand'
import { parseFileHref, remarkWiki, resolveAgainst } from './wikiChat'
import { usePageStore } from '../amadeus/store/pageStore'
import { chatFileIndex, pathWithLabel, remarkFileRefs, type ChatFileSource, type ChatFileIndex } from './chatFileRefs'
import { ChatFileContext } from './ChatFileReference'
import { ChatWebLink, ChatWikiLink } from './ChatWikiLink'
import { ChatLinkWithCard } from './ChatLinkCard'
import { citeEntryOf, type CiteBinding } from '../../../../tangu-agent/src/contracts/citeSources'
import { ChatEmbed, type EmbedCtx } from './ChatEmbed'
import { whenNear } from '../lib/nearViewport'
import { installCopyTex } from './selectionBar/selectionMarkdown'
import { markdownSnapshot, remarkHeadingAnchors, type MarkdownSnapshot } from './streamingMarkdown'
import { citeTarget, remarkModeProse, type ModeTerm } from './modeProse'
import { ProseBlock, ProseMsgContext } from './ModeProseBlocks'

/** 网页链接的悬停预览卡(ChatLinkCard)。⚠️ 缺省关、只由聊天回答开:本组件还给市场 README / 收件箱 / 更新日志渲第三方文本,
 *  那里的链接不该一悬停就让引擎去问 GitHub。 */
// Every surface that renders chat Markdown also gets clean ⌘C over formulas (D24).
if (typeof document !== 'undefined') installCopyTex()

const LinkCardContext = React.createContext(false)
/** 这条回答的来源编号(编号表 + 悬停联动口,契约 citeSources.CiteBinding):指向这一轮搜索 / 读过的网页的链接补编号、出来源卡。只有聊天回答给。 */
const CiteContext = React.createContext<CiteBinding | null>(null)

/** 代码块细表头(语言 + 复制,走查续六 6.2 A)。⚠️ 缺省关、只由聊天回答开:别处的代码块各有自己的底色,表头的样式只写在 .t2-content 里。 */
const CodeHeadContext = React.createContext(false)
const StreamingContext = React.createContext(false)

registerMessages({
  'code.copy': { zh: '复制', en: 'Copy' },
  'code.copied': { zh: '已复制', en: 'Copied' },
  'code.plainText': { zh: '文本', en: 'Text' },
  'md.imageBroken': { zh: '图片无法显示 · {alt}', en: 'Image unavailable · {alt}' },
  'md.copyTex': { zh: '复制 LaTeX', en: 'Copy LaTeX' },
})
/** 表头上的语言名:常见几种写全称,其余照 fence 原样。 */
const LANG_NAMES: Record<string, string> = {
  ts: 'TypeScript', typescript: 'TypeScript', tsx: 'TSX', js: 'JavaScript', javascript: 'JavaScript', jsx: 'JSX',
  py: 'Python', python: 'Python', sh: 'Shell', bash: 'Shell', zsh: 'Shell', shell: 'Shell', json: 'JSON',
  html: 'HTML', css: 'CSS', md: 'Markdown', markdown: 'Markdown', yaml: 'YAML', yml: 'YAML', sql: 'SQL',
}

// [[双链]] 经 remarkWiki 变成 #wiki= 链接,在这里拦下渲染;http(s) 走网页引用条(Desk 内置浏览器
// + 链接文字当引语定位;聊天回答里另带悬停预览卡);其余(mailto/相对/锚点)维持默认 <a>。
const textOf = (n: React.ReactNode): string => typeof n === 'string' || typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(textOf).join('') : React.isValidElement(n) ? textOf((n.props as { children?: React.ReactNode }).children) : ''

const WikiAnchor = ({ href, children, node: _node, ...rest }: any) => {
  const cards = useContext(LinkCardContext)
  const cites = useContext(CiteContext)
  const run = useContext(RunContext)
  const files = useContext(ChatFileContext)
  const cwd = files?.source.cwd ?? run?.cwd
  if (typeof href === 'string' && href.startsWith('#wiki=')) {
    try { return <ChatWikiLink inner={decodeURIComponent(href.slice(6))} /> } catch { return <span>{children}</span> }
  }
  if (typeof href === 'string' && /^https?:\/\//i.test(href)) {
    const entry = cards ? citeEntryOf(cites?.index, href) : undefined
    return cards
      ? <ChatLinkWithCard href={href} {...rest} cite={entry && cites ? { entry, binding: cites } : undefined}>{children}</ChatLinkWithCard>
      : <ChatWebLink href={href} {...rest}>{children}</ChatWebLink>
  }
  // 指向文件的普通链接(`src/a.ts:42`)→ 走 [[路径#L行]] 那条文件引用:按会话工作目录拼绝对路径,点开跳到那一行(D25)。
  // 没有工作目录的地方(插件说明、更新说明……)只认绝对路径:相对路径拿去库里找,会打开一篇同名的无关笔记
  const file = typeof href === 'string' ? parseFileHref(href, files?.localChat) : null
  if (file && (cwd || /^\/|^[A-Za-z]:[\\/]/.test(file.path))) {
    const path = cwd ? resolveAgainst(cwd, file.path) : file.path
    const anchor = file.page ? '#page=' + file.page : file.line ? `#L${file.line}${file.end ? `-L${file.end}` : ''}` : ''
    const label = textOf(children)
    // 链接文字就是地址本身(模型常这么写)时不当别名,引用条照「文件名:行号」显示
    const target = path.includes('#') ? href : path + anchor
    return <ChatWikiLink inner={label && label !== href ? pathWithLabel(target, label) : target} />
  }
  // 没转成引用条的照缺省清洗(urlTransform 为文件链接放行过,这里收回去)
  return <a href={typeof href === 'string' ? defaultUrlTransform(href) : href} {...rest}>{children}</a>
}

/** react-markdown 缺省会把 `a.ts:42`、`file://`、`C:\…` 当未知协议清空;只对认得出的文件链接放行,其余照缺省。 */
const urlTransform = (url: string, key: string): string => defaultUrlTransform(url) || (key === 'href' && parseFileHref(url, true) ? url : '')

/** 代码块「运行」的回传口:聊天消息给 onRun(把结果作为用户消息发回会话);别处(工作区文件预览等)不给 = 只跑不回传。 */
const RunContext = React.createContext<{ onRun?: (r: RunResult) => void; cwd?: string; allowRun: boolean } | undefined>(undefined)

/** 嵌入段(remarkWiki 挂的 data-embeds)的开关。⚠️ 缺省关、只由聊天的助手消息开:本组件还给市场 / 更新日志 /
 *  收件箱等十几处渲远端或第三方文本,那里的 `![[/Users/x/.ssh/id_rsa]]` 绝不能触发读盘。 */
const EmbedContext = React.createContext<EmbedCtx | undefined>(undefined)

const Para = ({ node, children, 'data-embeds': _embeds, ...rest }: any) => {
  const ctx = useContext(EmbedContext)
  const raw = node?.properties?.dataEmbeds
  if (!ctx || typeof raw !== 'string') return <p {...rest}>{children}</p>
  const { inners, tail } = JSON.parse(raw) as { inners: string[]; tail: string }
  return (
    <div className="t2-embeds">
      {inners.map((inner, i) => <ChatEmbed key={`${i}:${inner}`} inner={inner} ctx={ctx} />)}
      {tail && <span className="t2-embeds-tail">{tail}</span>}
    </div>
  )
}

/** fence 语言来自 <code> 上的 `language-xxx` 类(remark-rehype 照 info string 写的;不猜语言)。 */
function fenceLang(node: unknown): string | undefined {
  const code = (node as { children?: Array<{ tagName?: string; properties?: { className?: unknown } }> } | undefined)
    ?.children?.find((n) => n.tagName === 'code')
  const cls = code?.properties?.className
  const list = Array.isArray(cls) ? cls.map(String) : String(cls ?? '').split(/\s+/)
  return list.find((c) => c.startsWith('language-'))?.slice(9)
}

const lowlight = createLowlight(common)
type HastText = { type: 'text'; value: string }
type HastNode = { type: string; tagName?: string; value?: string; children?: HastNode[] }
const hastText = (n: HastNode | undefined): string => n?.type === 'text' ? (n as HastText).value : (n?.children ?? []).map(hastText).join('')

/** 语法高亮等到代码块离视口一屏以内才做(长会话一打开不用把每个代码块都高亮一遍,高亮出的几十个 span 也晚点进 DOM)。
 *  高亮前是同字体同行高的原文,高亮只换颜色、不改排版,所以不会跳;做过一次就不撤。认不得的语言 / 没写语言照旧不高亮。 */
function useHighlighted(preRef: React.RefObject<HTMLPreElement | null>, node: unknown): React.ReactNode | null {
  const streaming = useContext(StreamingContext)
  const [near, setNear] = useState(false)
  useEffect(() => {
    const el = preRef.current
    if (near || !el) return
    return whenNear(el, () => setNear(true))
  }, [near, preRef])
  const lang = fenceLang(node)
  const text = !streaming && near && lang && lowlight.registered(lang) ? hastText((node as HastNode | undefined)?.children?.find((n) => n.tagName === 'code')) : null
  return useMemo(() => (text == null || !lang ? null
    : <code className={`hljs language-${lang}`}>{toJsxRuntime(lowlight.highlight(lang, text) as never, { Fragment, jsx, jsxs })}</code>), [lang, text])
}

const CodeBlock: React.FC<React.HTMLAttributes<HTMLPreElement> & { node?: unknown }> = ({ children, node, ...props }) => {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const preRef = React.useRef<HTMLPreElement>(null)
  const highlighted = useHighlighted(preRef, node)
  const runCtx = useContext(RunContext)
  const lang = fenceLang(node)
  // Run 键靠 window.tangu.pty 门控:web/移动端没有 PTY,自然不露。
  const runnable = runCtx?.allowRun !== false && isShellLang(lang) && !!window.tangu?.pty
  // 表头只给「有语言或超过 3 行」且不止两行的块;一两行的命令仍是角上的图标键(pre 右边留出位置,不压字)。
  const lines = hastText((node as HastNode | undefined)?.children?.find((n) => n.tagName === 'code')).replace(/\n$/, '').split('\n').length
  const head = useContext(CodeHeadContext) && lines > 2 && (!!lang || lines > 3)
  const copy = () => {
    const text = preRef.current?.innerText ?? ''
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  const run = () => {
    const cmd = stripPrompt(preRef.current?.innerText ?? '')
    if (cmd) runInTerminal(cmd, { cwd: runCtx?.cwd, onExit: runCtx?.onRun })
  }
  if (head) {
    return (
      <div className="code-box" data-code-head="">
        <div className="code-head">
          <span className="code-head-lang">{lang ? LANG_NAMES[lang.toLowerCase()] ?? lang : t('code.plainText')}</span>
          <span className="code-head-acts">
            {runnable && <button type="button" className="code-head-btn" onClick={run} title={t('terminal.runTitle')} aria-label={t('terminal.runTitle')} data-testid="code-run"><Play size={13} /></button>}
            <button type="button" className="code-head-btn" onClick={copy} title={t('common.copyCode')}>
              {copied ? <Check size={13} /> : <Copy size={13} />}{t(copied ? 'code.copied' : 'code.copy')}
            </button>
          </span>
        </div>
        <pre ref={preRef} {...props}>{highlighted ?? children}</pre>
      </div>
    )
  }
  return (
    <div className="code-box" data-run={runnable || undefined} style={{ position: 'relative' }}>
      <pre ref={preRef} {...props}>{highlighted ?? children}</pre>
      {runnable && (
        <button
          className="icon-btn"
          onClick={run}
          title={t('terminal.runTitle')}
          data-testid="code-run"
          style={{ position: 'absolute', top: 6, right: 34, width: 24, height: 24 }}
        >
          <Play size={13} />
        </button>
      )}
      <button
        className="icon-btn"
        onClick={copy}
        title={t('common.copyCode')}
        style={{ position: 'absolute', top: 6, right: 6, width: 24, height: 24 }}
      >
        {copied ? <Check size={13} /> : <Copy size={13} />}
      </button>
    </div>
  )
}

/** 图片打不开:换成一块说明(走查续六 6.7),不留浏览器的破图标。alt 是用户内容,不翻;点它试着用系统浏览器开原地址。 */
const MdImage = ({ node: _node, src, alt, ...rest }: any) => {
  const { t } = useI18n()
  const [broken, setBroken] = useState(false)
  useEffect(() => setBroken(false), [src])
  if (!broken) return <img src={src} alt={alt} {...rest} onError={() => setBroken(true)} />
  const open = typeof src === 'string' && /^https?:\/\//i.test(src)
    // 外面包着链接(README 徽章之类)时只开图片地址这一下,别再冒泡给外层链接
    ? (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); void (window.tangu?.openExternal?.(src) ?? window.open(src, '_blank', 'noopener')) }
    : undefined
  return (
    <button type="button" className="md-img-broken" title={typeof src === 'string' ? src : undefined} onClick={open} disabled={!open}>
      <ImageOff size={18} /><span>{t('md.imageBroken', { alt: alt || '' })}</span>
    </button>
  )
}

/** 块公式包一层 `div.md-math`,把 KaTeX 留在 `<annotation>` 里的 LaTeX 源码挂到 data-tex 上(复制键用,不从屏幕上的字拼)。
 *  排在 rehype-katex 之后;段落里的 `$$x$$` 是行内公式(没有 katex-display),不包。 */
const texOf = (n: any): string => n?.tagName === 'annotation'
  ? (n.children || []).map((c: any) => c.value ?? '').join('')
  : (n?.children || []).reduce((acc: string, c: any) => acc || texOf(c), '')
const rehypeMathBox = () => (tree: any) => {
  const walk = (n: any): void => {
    if (!n.children) return
    n.children = n.children.map((c: any) => {
      if (c.type === 'element' && c.tagName === 'span' && n.tagName !== 'p' && c.properties?.className?.includes?.('katex-display')) {
        return { type: 'element', tagName: 'div', properties: { className: ['md-math'], dataTex: texOf(c) }, children: [c] }
      }
      walk(c)
      return c
    })
  }
  walk(tree)
}

/** 块公式右上角的复制键(同代码块角上那颗,常驻);复制纯 LaTeX,不带 `$$`。 */
const MathBox = ({ node: _node, className, children, ...rest }: any) => {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  if (className !== 'md-math') return <div className={className} {...rest}>{children}</div>
  const tex: string = rest['data-tex'] ?? ''
  const copy = () => {
    navigator.clipboard.writeText(tex).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <div className="md-math" style={{ position: 'relative', paddingInline: 32 }}>
      {children}
      {tex && (
        <button className="icon-btn" onClick={copy} title={t('md.copyTex')} aria-label={t('md.copyTex')} style={{ position: 'absolute', top: 2, right: 6, width: 24, height: 24 }}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
      )}
    </div>
  )
}

/** 手机上宽表格在自己的框里横向滑(chat2.css 末尾):一行放得下的格子不折行,放不下的照常折 ——
 *  CSS 数不了字,这里把后一种标出来(约 13 个汉字宽:汉字算 1,其余算半个多一点)。别处没有样式认这个标记。 */
const cellEm = (n: any): number => n?.type === 'text'
  ? [...String(n.value)].reduce((w, c) => w + (c > '\u2e7f' ? 1 : 0.55), 0)
  : (n?.children || []).reduce((w: number, c: any) => w + cellEm(c), 0)
const tableCell = (Tag: 'td' | 'th') => ({ node, ...rest }: any) => <Tag data-long={cellEm(node) > 13 || undefined} {...rest} />
const Td = tableCell('td')
const Th = tableCell('th')

/**
 * anchorPrefix:传入时给 h1/h2/h3 渲染稳定 id(`${anchorPrefix}-${第n个标题}`)+ data-toc-level,
 * 供右侧「目录」扫描跳转。不传则零影响(记忆/日志面板等普通渲染)。
 */
type MarkdownProps = {
  content: string
  anchorPrefix?: string
  /** Only assistant replies opt in to file discovery and hover previews. */
  fileRefs?: ChatFileSource
  /** Shell command result callback and session working directory. */
  run?: { onRun?: (r: RunResult) => void; cwd?: string }
  /** Read-only documents can hide execution while keeping code copy. */
  allowRun?: boolean
  /** Opt-in local embeds; never enabled for third-party README content. */
  embeds?: EmbedCtx
  linkCards?: boolean
  /** 来源编号(只在 linkCards 开着时生效):聊天回答传编号表 + 悬停联动口。 */
  cites?: CiteBinding | null
  codeHead?: boolean
  /** Preserve single line breaks (Amadeus notes). */
  breaks?: boolean
  /** Live chat: cache stable blocks and defer highlighting of the growing tail. */
  streaming?: boolean
  /** 插件模式点名的宿主通用排版(steps / hint / cite / terms);不给 = 围栏原样当代码块。 */
  prose?: ReadonlySet<string>
  /** prose 含 terms 时的词表(调用方缓存好再传,引用稳定)。 */
  terms?: readonly ModeTerm[] | null
  /** 这段属于哪条消息:折叠提示的展开状态按它记。 */
  proseKey?: string
  /** 同一条消息分几段渲染时,这一段的块位置从哪儿起算(各段错开,块序号不撞)。 */
  proseBase?: number
}
const CiteOpen = ({ file, page, label }: { file: string; page?: number; label: string }) => {
  const run = useContext(RunContext)
  const cwd = useContext(ChatFileContext)?.source.cwd ?? run?.cwd
  const vault = usePageStore((s) => s.vaultRoot)
  const abs = citeTarget(file, cwd, [cwd, vault])
  if (!abs) return null
  return <div className="mode-cite-foot"><ChatWikiLink inner={`${abs}${page ? `#page=${page}` : ''}|${label}`} /></div>
}
const ProseOrMath = (p: any) => (p['data-prose'] ? <ProseBlock props={p} Open={CiteOpen} /> : <MathBox {...p} />)
const MD_COMPONENTS = { pre: CodeBlock, a: WikiAnchor, p: Para, td: Td, th: Th, img: MdImage, div: ProseOrMath }

/** Native cards share the reading grammar, formulas and file-link handling with chat.
 * Extra transforms run after wiki parsing, so computed strings stay inert text.
 * No embeds, images, raw HTML, link-preview fetching or executable code. */
export function ReadOnlyMarkdown({ content, transforms = [], allowWebLink }: {
  content: string; transforms?: PluggableList; allowWebLink: (href: string) => boolean
}): React.JSX.Element {
  const parentRun = useContext(RunContext)
  return <RunContext.Provider value={{ cwd: parentRun?.cwd, allowRun: false }}>
    <EmbedContext.Provider value={undefined}><LinkCardContext.Provider value={false}>
      <ReactMarkdown remarkPlugins={[remarkCachedParse, remarkWiki, ...transforms]}
        rehypePlugins={[rehypeCachedKatex, rehypeMathBox]} skipHtml disallowedElements={['img', 'input']}
        urlTransform={urlTransform} components={{ ...MD_COMPONENTS,
          a: ({ href, children, ...rest }) => {
            const local = href?.startsWith('#wiki=') || (href && parseFileHref(href))
            return href && (local || allowWebLink(href))
              ? <WikiAnchor href={href} {...rest}>{children}</WikiAnchor> : <span>{children}</span>
          },
        }}>{content}</ReactMarkdown>
    </LinkCardContext.Provider></EmbedContext.Provider>
  </RunContext.Provider>
}

/** Memoized parser/render boundary: stable blocks keep their React tree and DOM while the
 * trailing Markdown changes. Reference-style links/footnotes use the full-document path. */
const MarkdownPart = React.memo(({ files, content, anchorPrefix, headingStart = 0, breaks, streaming = false, prose, terms, offset = 0 }: Pick<MarkdownProps, 'content' | 'anchorPrefix' | 'breaks' | 'streaming' | 'prose' | 'terms'> & { headingStart?: number; files?: ChatFileIndex; offset?: number }) => (
  <StreamingContext.Provider value={streaming}>
    <ReactMarkdown
      remarkPlugins={[remarkCachedParse, remarkWiki,
        ...(files?.localChat ? [() => remarkFileRefs(files)] : []),
        ...(breaks ? [remarkSoftBreaks] : []), [remarkHeadingAnchors, { prefix: anchorPrefix, start: headingStart }],
        ...(prose?.size ? [() => remarkModeProse({ prose, terms, base: offset })] : [])]}
      rehypePlugins={[rehypeCachedKatex, rehypeMathBox]}
      components={MD_COMPONENTS}
      urlTransform={urlTransform}
    >{content}</ReactMarkdown>
  </StreamingContext.Provider>
))

export const Markdown: React.FC<MarkdownProps> = React.memo(
  ({ content, anchorPrefix, run, fileRefs, allowRun = true, embeds, linkCards = false, cites = null, codeHead = false, breaks = false, streaming = false, prose, terms, proseKey, proseBase = 0 }) => {
    const previous = React.useRef<MarkdownSnapshot | undefined>(undefined)
    // \( \[ 由解析器直接认(remarkLlmMath),不再先用正则改写源文。
    // A file reference attached directly to the closing fence would swallow the rest of the reply.
    const normalized = prose?.has('cite') && content.includes('```cite ')
      ? content.replace(/^([ \t]{0,3}```)(?=\[\[[^\]\r\n]+\]\])/gm, '$1\n\n')
      : content
    const snapshot = useMemo(() => {
      if (!streaming && !previous.current) return undefined // history/README: parse once as before
      const next = markdownSnapshot(normalized, streaming ? previous.current : undefined)
      previous.current = next // completion reparses the whole source; unchanged block keys preserve DOM
      return next
    }, [normalized, streaming])
    const vault = usePageStore(s => fileRefs ? s.vaultRoot : null)
    const files = useMemo(() => fileRefs && chatFileIndex(fileRefs, vault), [fileRefs, vault])
    const runValue = useMemo(() => ({ ...run, allowRun }), [run, allowRun])
    return (
      <RunContext.Provider value={runValue}>
        <EmbedContext.Provider value={embeds}>
          <LinkCardContext.Provider value={linkCards}>
           <CiteContext.Provider value={cites}>
            <ChatFileContext.Provider value={files}><CodeHeadContext.Provider value={codeHead}><ProseMsgContext.Provider value={proseKey ?? null}>
              {snapshot && !snapshot.whole ? snapshot.chunks.map((part, i) => (
                <React.Fragment key={part.offset}>
                  {i > 0 && '\n'}
                  <MarkdownPart files={files} content={part.content} anchorPrefix={anchorPrefix} headingStart={part.headingStart} breaks={breaks}
                    streaming={streaming && i >= snapshot.chunks.length - 2} prose={prose} terms={terms} offset={proseBase + part.offset} />
                </React.Fragment>
              )) : <MarkdownPart files={files} content={normalized} anchorPrefix={anchorPrefix} breaks={breaks} streaming={streaming} prose={prose} terms={terms} offset={proseBase} />}
            </ProseMsgContext.Provider></CodeHeadContext.Provider></ChatFileContext.Provider>
           </CiteContext.Provider>
          </LinkCardContext.Provider>
        </EmbedContext.Provider>
      </RunContext.Provider>
    )
  },
)

/** 段内单个换行就是换行(Amadeus 笔记的写法,见 blocks/markdown/softBreak.ts);标准 Markdown 把它当空格。只动文本节点,代码不受影响。 */
function remarkSoftBreaks() {
  const walk = (node: { type: string; value?: string; children?: any[] }): void => {
    if (!node.children) return
    node.children = node.children.flatMap((c) => {
      if (c.type !== 'text' || !c.value.includes('\n')) { walk(c); return [c] }
      return c.value.split(/\r?\n/).flatMap((value: string, i: number) => (i ? [{ type: 'break' }, { type: 'text', value }] : [{ type: 'text', value }]))
    })
  }
  return walk
}

/** 代码块与 run 上下文也给 Intelligent UI 的 markdown 用(IntelligentUi.tsx RichText),免得那边再写一份。 */
export { CodeBlock, RunContext }
