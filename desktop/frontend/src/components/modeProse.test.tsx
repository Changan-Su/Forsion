// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Markdown } from './Markdown'
import { citeTarget, parseCiteMeta, parseHintMeta } from './modeProse'
import { __resetHints } from './ModeProseBlocks'

vi.mock('../lib/nearViewport', () => ({ whenNear: () => () => {} }))

const ALL: ReadonlySet<string> = new Set(['steps', 'hint', 'cite', 'terms'])
const render = (content: string, extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(React.createElement(Markdown, { content, ...extra }))

const STEPS = '前言\n\n```steps\n1. 先展开\n2. 再相减\n```\n\n结尾'
const HINTS = '```hint 1/2\n看一次项\n```\n\n```hint 2/2\n再看二次项\n```'
const CITE = '```cite file="教材/第3章 误差分析.pdf" page="47"\n第一行\n第二行\n```'

afterEach(() => __resetHints())

describe('modeProse 围栏块', () => {
  it('没点名:三种围栏原样当代码块(和不传 prose 逐字一样)', () => {
    for (const src of [STEPS, HINTS, CITE]) {
      expect(render(src, { prose: new Set() })).toBe(render(src))
      expect(render(src)).toContain('<pre')
      expect(render(src)).not.toContain('data-prose')
    }
    // 只点名了别的:steps 不换
    expect(render(STEPS, { prose: new Set(['hint']) })).toBe(render(STEPS))
  })

  it('steps:有序列表画成编号分步块', () => {
    const html = render(STEPS, { prose: ALL })
    expect(html).toContain('class="mode-steps"')
    expect(html).toMatch(/<ol[^>]*>\s*<li>先展开<\/li>\s*<li>再相减<\/li>\s*<\/ol>/)
    expect(html).not.toContain('<pre')
  })

  it('steps:正文不是有序列表 = 原样代码块', () => {
    const src = '```steps\n- a\n- b\n```'
    expect(render(src, { prose: ALL })).toBe(render(src))
  })

  it('hint:缺省收起只露「提示 N」,第 2 级在第 1 级没点开前点不了;点开后按消息记住', () => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    const root = createRoot(el)
    const mount = () => act(() => root.render(React.createElement(Markdown, { content: HINTS, prose: ALL, proseKey: 'm1' })))
    mount()
    const heads = () => [...el.querySelectorAll<HTMLButtonElement>('.mode-hint-head')]
    expect(heads()).toHaveLength(2)
    expect(el.textContent).not.toContain('看一次项')
    expect(heads()[1].disabled).toBe(true)
    act(() => heads()[0].click())
    expect(el.textContent).toContain('看一次项')
    expect(el.textContent).not.toContain('再看二次项')
    expect(heads()[1].disabled).toBe(false)
    act(() => heads()[1].click())
    expect(el.textContent).toContain('再看二次项')
    // 卸载重挂(滚出去又回来):同一条消息仍展开着
    act(() => root.unmount())
    const root2 = createRoot(el)
    act(() => root2.render(React.createElement(Markdown, { content: HINTS, prose: ALL, proseKey: 'm1' })))
    expect(el.textContent).toContain('再看二次项')
    // 别的消息不串
    act(() => root2.render(React.createElement(Markdown, { content: HINTS, prose: ALL, proseKey: 'm2' })))
    expect(el.textContent).not.toContain('看一次项')
    act(() => root2.unmount())
    el.remove()
    void mount
  })

  it('keeps a trailing file reference outside the citation fence', () => {
    const src = CITE + '[[/work/course/biology.md#L1]]'
    expect(render(src, { prose: ALL })).toContain('class="mode-cite"')
    expect(render(src)).not.toContain('class="mode-cite"')
  })

  it('cite:文件名 + 第 N 页 + 引文;目标在工作目录里才给「打开原文」', () => {
    const html = render(CITE, { prose: ALL })
    expect(html).toContain('class="mode-cite"')
    expect(html).toContain('第3章 误差分析.pdf')
    expect(html).toMatch(/47/)
    expect(html).toContain('第一行')
    expect(html).not.toContain('<pre')
    expect(html).not.toContain('mode-cite-foot') // 没有工作目录:不给打开
    const inCwd = render(CITE, { prose: ALL, run: { cwd: '/work/course' } })
    expect(inCwd).toContain('mode-cite-foot')
  })

  it('citeTarget:只开工作目录 / 笔记库里的本机文件', () => {
    const roots = ['/work/course', '/vault']
    expect(citeTarget('教材/a.pdf', '/work/course', roots)).toBe('/work/course/教材/a.pdf')
    expect(citeTarget('/vault/书/a.pdf', '/work/course', roots)).toBe('/vault/书/a.pdf')
    expect(citeTarget('/etc/passwd.txt', '/work/course', roots)).toBeNull() // 根外的绝对路径
    expect(citeTarget('../secret.pdf', '/work/course', roots)).toBeNull() // 往上跳
    expect(citeTarget('/work/course-other/a.pdf', '/work/course', roots)).toBeNull() // 前缀相同的兄弟目录
    expect(citeTarget('\\\\server\\share\\a.pdf', '/work/course', roots)).toBeNull() // UNC
    expect(citeTarget('//server/share/a.pdf', '/work/course', roots)).toBeNull()
    expect(citeTarget('file:///work/course/a.pdf', '/work/course', roots)).toBeNull()
    expect(citeTarget('a.pdf', null, [null])).toBeNull() // 没有工作目录的相对路径
    expect(citeTarget('C:\\课程\\a.pdf', 'C:\\课程', ['C:\\课程'])).toBe('C:/课程/a.pdf')
  })

  it('cite:协议链接 / 网络共享不当文件 = 原样代码块;非 PDF 不写页码', () => {
    for (const src of ['```cite file="javascript:alert(1)" page="1"\nx\n```', '```cite file="https://evil.example/a.pdf"\nx\n```', '```cite file="//server/share/a.pdf"\nx\n```']) {
      expect(render(src, { prose: ALL })).toBe(render(src))
    }
    const html = render('```cite file="/notes/a.md" page="3"\nx\n```', { prose: ALL })
    expect(html).toContain('mode-cite')
    expect(html).not.toContain('mode-cite-page')
  })

  it('steps:列表外的说明照画,起始号保留;缩进四格的 ``` 不算收口', () => {
    const html = render('```steps\n先看题。\n\n3. 第三步\n4. 第四步\n\n收尾。\n```', { prose: ALL })
    expect(html).toContain('先看题。')
    expect(html).toContain('收尾。')
    expect(html).toContain('counter-reset:mode-step 2')
    const unclosed = '```steps\n1. a\n    ```'
    expect(render(unclosed, { prose: ALL })).not.toContain('mode-steps')
  })

  it('hint:前一级不在这条消息里(上一条给的)= 不锁', () => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    const root = createRoot(el)
    act(() => root.render(React.createElement(Markdown, { content: '```hint 2/2\n再看二次项\n```', prose: ALL, proseKey: 'm3' })))
    const head = el.querySelector<HTMLButtonElement>('.mode-hint-head')!
    expect(head.disabled).toBe(false)
    act(() => head.click())
    expect(el.textContent).toContain('再看二次项')
    act(() => root.unmount())
    el.remove()
  })

  it('属性坏 / 提示级别坏:原样当代码块', () => {
    for (const src of ['```cite page="47"\nx\n```', '```cite file="a.pdf" page="abc"\nx\n```', '```cite file="a.pdf\nx\n```', '```hint\nx\n```', '```hint 3/2\nx\n```']) {
      expect(render(src, { prose: ALL })).toBe(render(src))
    }
    expect(parseCiteMeta('file="a b.pdf" page="3"')).toEqual({ file: 'a b.pdf', page: 3 })
    expect(parseCiteMeta('file=a.pdf')).toEqual({ file: 'a.pdf' })
    expect(parseCiteMeta('page="3"')).toBeNull()
    expect(parseHintMeta('2/3')).toEqual({ level: 2, total: 3 })
    expect(parseHintMeta('x')).toBeNull()
  })

  it('未闭合的围栏(流式还在写)照旧当代码块,闭合后再换', () => {
    const open = '前言\n\n```steps\n1. 先展开\n2. 再'
    expect(render(open, { prose: ALL, streaming: true })).not.toContain('data-prose')
    expect(render(open, { prose: ALL, streaming: true })).not.toContain('mode-steps')
    expect(render(open, { prose: ALL })).toContain('<pre')
    expect(render(open + '相减\n```', { prose: ALL })).toContain('mode-steps')
  })
})

describe('modeProse 术语', () => {
  const terms = [{ term: '截断误差', def: '公式近似丢掉的项' }, { term: 'Taylor', def: 'expansion' }]
  it('正文里的词垫底 + 悬停出 def', () => {
    const html = render('这里讲截断误差和 taylor 展开。', { prose: ALL, terms })
    expect(html).toContain('<span class="mode-term" title="公式近似丢掉的项">截断误差</span>')
    expect(html).toContain('<span class="mode-term" title="expansion">taylor</span>')
  })
  it('拉丁字母的词按词边界(cat 不标进 educate)', () => {
    const html = render('educate the cat', { prose: ALL, terms: [{ term: 'cat' }] })
    expect(html.match(/mode-term/g)).toHaveLength(1)
  })
  it('不进代码、行内代码、链接、标题', () => {
    const src = '# 截断误差\n\n`截断误差` [截断误差](https://example.org)\n\n```\n截断误差\n```'
    expect(render(src, { prose: ALL, terms })).not.toContain('mode-term')
  })
  it('没点名 terms:不标', () => {
    expect(render('截断误差', { prose: new Set(['steps']), terms })).not.toContain('mode-term')
  })
})
