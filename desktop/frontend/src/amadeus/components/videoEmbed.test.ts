// @vitest-environment happy-dom
/** 2026-08-29 用户实报「粘贴视频链接直接就 embed 了」后的分流契约,**真挂组件**验:
 *    裸 URL(BookmarkCard) → 永远是卡片,视频也不例外(以前这里直接出 iframe 播放器)
 *    嵌入形态(WebEmbed)  → YouTube / B 站走 iframe 播放器,其余走 webview/冻结卡
 *  纯函数测不出这条:分类结果(bookmark / web)本来就没变,变的全在渲染分支。
 *  ponytail: createElement 不用 JSX,免为两个用例把 vitest include 扩到 .tsx。 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as React from 'react'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { useBlockSelection } from '../store/blockSelection'
import { usePageStore } from '../store/pageStore'
import { BlockHost, BlockSurfaceContext } from './BlockHost'
import { BookmarkCard, VideoIframe, genCover } from './BookmarkCard'
import { WebEmbed } from './WebEmbed'

vi.mock('../api', () => ({ amadeus: {} }))
vi.mock('../../builtins/browserView', () => ({ Webview: () => null }))
vi.mock('../plugins/pluginStore', () => ({ usePluginStore: () => [] }))
vi.mock('../blocks/database/DatabaseEmbed', () => ({ DatabaseEmbed: () => null }))
vi.mock('../blocks/excalidraw/ExcalidrawEmbed', () => ({ ExcalidrawEmbed: () => null }))
const g = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean; React: typeof React }
g.IS_REACT_ACT_ENVIRONMENT = true
g.React = React

const YT = 'https://www.youtube.com/watch?v=abc12345'
const BILI = 'https://www.bilibili.com/video/BV1xx411c7mD'
const noop = (): void => {}

let root: Root | null = null
let container: HTMLElement | null = null
const host = (): HTMLElement => container!

/** ⚠️ 容器**刻意不挂进 document**:happy-dom 的 <iframe> 一 connect 就真去 fetch 那个 src
 *  (测试跑起来会打 youtube/b 站的网)。断言读的是 src 属性,不需要它真加载。 */
async function mount(el: React.ReactElement): Promise<void> {
  container = document.createElement('div')
  await act(async () => {
    root = createRoot(container!)
    root.render(el)
  })
}
beforeEach(() => { container = null })
afterEach(async () => { await act(async () => root?.unmount()); root = null; container = null })

describe('裸 URL = 书签卡', () => {
  it('YouTube 裸链不出 iframe', async () => {
    await mount(createElement(BookmarkCard, { url: YT, onChangeUrl: noop }))
    expect(host().querySelector('iframe')).toBeNull()
    expect(host().querySelector('.amx-bm')).not.toBeNull()
  })
  it('B 站裸链不出 iframe', async () => {
    await mount(createElement(BookmarkCard, { url: BILI, onChangeUrl: noop }))
    expect(host().querySelector('iframe')).toBeNull()
  })
  it('视频卡给「▶ 内嵌」按钮(以前 yt 被排除在外,降级后没这个按钮就回不去播放器了)', async () => {
    await mount(createElement(BookmarkCard, { url: YT, onChangeUrl: noop, onEmbed: noop }))
    const btns = [...host().querySelectorAll('.amx-bm-tool')].map((b) => b.textContent)
    expect(btns).toContain('▶')
  })
  it('og 抓不到时 YouTube 仍有确定性缩略图(否则视频链接变成一行光秃秃的字)', async () => {
    await mount(createElement(BookmarkCard, { url: YT, onChangeUrl: noop }))
    expect(host().querySelector<HTMLImageElement>('.amx-bm-thumb img')?.src)
      .toContain('i.ytimg.com/vi/abc12345/')
  })
})

describe('嵌入形态 = 播放器', () => {
  it('WebEmbed 把 YouTube 分流给 iframe 播放器', async () => {
    await mount(createElement(WebEmbed, { url: YT, toCard: noop }))
    expect(host().querySelector('iframe')?.getAttribute('src')).toContain('youtube-nocookie.com/embed/abc12345')
  })
  it('WebEmbed 把 B 站分流给 iframe 播放器', async () => {
    await mount(createElement(WebEmbed, { url: BILI, toCard: noop }))
    expect(host().querySelector('iframe')?.getAttribute('src')).toContain('player.bilibili.com/player.html?bvid=BV1xx411c7mD')
  })
  it('⚠️ 普通网页绝不走 iframe(webhost 铁律:任意第三方网页只能 webview)', async () => {
    await mount(createElement(WebEmbed, { url: 'https://example.com/a', toCard: noop }))
    expect(host().querySelector('iframe')).toBeNull()
  })
  it('起播时刻带进播放器 URL', async () => {
    await mount(createElement(VideoIframe, { url: `${YT}&t=90` }))
    expect(host().querySelector('iframe')?.getAttribute('src')).toContain('start=90')
  })
})

describe('网页嵌入块菜单', () => {
  const block = { id: 'web', type: 'markdown', content: '![[https://example.com/]]' }
  const menu = () => document.querySelector('.ctx-menu:not([data-lcl-exit])')
  const rightClick = () => act(async () => {
    host().querySelector('.amx-web')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
  })
  const clickHandle = () => act(async () => host().querySelector<HTMLButtonElement>('.drag-handle')!.click())

  beforeEach(({ onTestFinished }) => {
    const { blocks, loadNonce, deleteBlock, splitToColumn } = usePageStore.getState()
    const selection = useBlockSelection.getState()
    onTestFinished(() => {
      usePageStore.setState({ blocks, loadNonce, deleteBlock, splitToColumn })
      useBlockSelection.setState(selection)
    })
    usePageStore.setState({
      blocks: { [block.id]: block },
      deleteBlock: vi.fn(async () => {}),
      splitToColumn: vi.fn(),
    })
  })

  it('右键和点击把手都能打开块菜单', async () => {
    await mount(createElement(BlockHost, { blockId: block.id }))
    expect(menu()).toBeNull()
    await rightClick()
    expect.soft(menu()?.querySelectorAll('button').length, '右键打开块菜单').toBe(2)
    await act(async () => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })) })
    expect(menu()).toBeNull()
    await clickHandle()
    expect.soft(menu()?.querySelectorAll('button').length, '点击把手打开块菜单').toBe(2)
  })

  it('交互时右键只开块菜单，退出交互后右键交给卡片', async () => {
    const card = (readOnly: boolean) => createElement('div', null, createElement(BlockHost, { blockId: block.id, readOnly }))
    await mount(card(false))
    const cardMenu = vi.fn((e: Event) => e.preventDefault())
    host().firstElementChild!.addEventListener('contextmenu', cardMenu)
    await rightClick()
    expect(menu()?.querySelector('button.danger')).toBeTruthy()
    expect(cardMenu).not.toHaveBeenCalled()
    await act(async () => root!.render(card(true)))
    await rightClick()
    expect(menu()).toBeNull()
    expect(cardMenu).toHaveBeenCalledOnce()
  })

  it('网格锁定布局时关闭菜单，右键和把手都不能重新打开', async () => {
    const card = (locked: boolean) => createElement(BlockHost, { blockId: block.id, webEmbedMenuLocked: locked })
    await mount(card(false))
    await rightClick()
    expect(menu()).not.toBeNull()
    await act(async () => root!.render(card(true)))
    expect(menu()).toBeNull()
    await rightClick()
    expect(menu()).toBeNull()
    await clickHandle()
    expect(menu()).toBeNull()
    await act(async () => root!.render(card(false)))
    expect(menu()).toBeNull()
    await rightClick()
    expect(menu()).not.toBeNull()
  })

  it('插件接管结构时右键和把手都不挂载空菜单', async () => {
    await mount(createElement(BlockSurfaceContext.Provider, { value: { insertAfter: noop } },
      createElement(BlockHost, { blockId: block.id })))
    await rightClick()
    expect(menu()).toBeNull()
    await clickHandle()
    expect(menu()).toBeNull()
  })

  it('整页重载后关闭菜单，即使块 ID 和内容相同', async () => {
    await mount(createElement(BlockHost, { blockId: block.id }))
    await clickHandle()
    expect(menu()).not.toBeNull()
    await act(async () => usePageStore.setState({ loadNonce: {}, blocks: { [block.id]: { ...block } } }))
    expect(menu()).toBeNull()
  })

  it.each(['deleteBlock', 'splitToColumn'] as const)('重载与重新渲染之间不能对同 ID 新块执行 %s', async (action) => {
    await mount(createElement(BlockHost, { blockId: block.id }))
    const run = usePageStore.getState()[action]
    const button = () => menu()!.querySelector<HTMLButtonElement>(action === 'deleteBlock' ? 'button.danger' : 'button:not(.danger)')!
    await rightClick()
    const old = button()
    await act(async () => {
      usePageStore.setState({ loadNonce: {}, blocks: { [block.id]: { ...block, content: '![[https://example.com/new]]' } } })
      expect(old.isConnected).toBe(true)
      old.click()
    })
    expect(run).not.toHaveBeenCalled()
    await clickHandle()
    await act(async () => button().click())
    expect(run).toHaveBeenCalledOnce()
    expect(menu()).toBeNull()
  })
})

describe('封面位永远在(2026-08-29 用户实报「书签卡没有封面」)', () => {
  it('抓不到元数据也有生成封面 + 首字母', async () => {
    await mount(createElement(BookmarkCard, { url: 'https://news.ycombinator.com/' }))
    const gen = host().querySelector<HTMLElement>('.amx-bm-thumb-gen')
    expect(gen).not.toBeNull()
    expect(gen!.style.backgroundImage).toContain('linear-gradient')
    expect(host().querySelector('.amx-bm-gen-letter')?.textContent).toBe('N')
  })
  it('⚠️ 封面图加载失败 → 换生成封面,**不许把封面位藏掉**(原先 onError 是 display:none)', async () => {
    await mount(createElement(BookmarkCard, { url: YT }))
    const img = host().querySelector<HTMLImageElement>('.amx-bm-thumb img')
    expect(img).not.toBeNull()
    await act(async () => { img!.dispatchEvent(new Event('error')) })
    expect(host().querySelector('.amx-bm-thumb-gen')).not.toBeNull()
    expect(host().querySelector('.amx-bm-thumb')).not.toBeNull()
  })
  it('genCover 同域恒定、不同域不同,首字母取主机名', () => {
    expect(genCover('https://a.test/x')).toEqual(genCover('https://a.test/y?z=1'))
    expect(genCover('https://www.zhihu.com/q/1').letter).toBe('Z')
    expect(genCover('https://a.test/x').c1).not.toBe(genCover('https://b.test/x').c1)
  })
})

/** 播放器要被宿主页面的 CSP frame-src 放行才看得见:缺了不报错,播放器位置只剩浏览器的「内容已拦截」。
 *  桌面早就放了这两个源,网页那份漏了(网页端笔记和插件里的视频都被拦)。插件(青鸟)按同一张白名单嵌同两家播放器。
 *  手机 App 有意不放:框进来的外站页面在老内核上碰得到原生桥(mobile/index.html 头注;mobile 的 e2e:csp 实测拦截)。 */
describe('宿主 CSP 放行播放器(桌面 / 网页放,手机 App 不放)', () => {
  const DESKTOP = '../../../index.html'
  const WEB = '../../../../../web/index.html'
  const MOBILE = '../../../../../mobile/index.html'
  const frameSrc = (rel: string): string[] => {
    // 先去掉注释:被注释掉的旧 meta 不能顶替真的那条
    const html = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/<!--[\s\S]*?-->/g, '')
    const csp = /<meta[^>]*http-equiv="Content-Security-Policy"[^>]*content="([^"]*)"/i.exec(html)?.[1]
    expect(csp, rel).toBeTruthy()
    const dir = csp!.split(';').map((d) => d.trim().split(/\s+/)).find((d) => d[0] === 'frame-src')
    expect(dir, `${rel} frame-src`).toBeTruthy()
    return dir!.slice(1)
  }
  it('播放器组件产出的两个源,桌面与网页都放行', async () => {
    const origins: string[] = []
    for (const url of [YT, BILI]) {
      await mount(createElement(VideoIframe, { url }))
      origins.push(new URL(host().querySelector('iframe')!.getAttribute('src')!).origin)
      await act(async () => root?.unmount()); root = null
    }
    expect(origins).toEqual(['https://www.youtube-nocookie.com', 'https://player.bilibili.com'])
    for (const rel of [DESKTOP, WEB]) for (const o of origins) expect(frameSrc(rel), rel).toContain(o)
  })
  // 整组相等:通配、裸 https: / http:、整站 www.bilibili.com、data: / blob: 之类的放宽都会让这里变红。
  // 改白名单 = 改这里,并在 index.html 的注释里写清为什么。
  it('网页的 frame-src 就是这几项(B 站手机版播放器只写到 /blackboard/webplayer/ 这个路径)', () => {
    expect(frameSrc(WEB)).toEqual([
      "'self'", 'https://www.youtube-nocookie.com', 'https://player.bilibili.com',
      'https://www.bilibili.com/blackboard/webplayer/', 'https://open.weixin.qq.com', 'https://api.forsion.net',
    ])
  })
  it('桌面的 frame-src 就是这几项', () => {
    expect(frameSrc(DESKTOP)).toEqual([
      "'self'", 'amadeus-asset:', 'https://www.youtube-nocookie.com', 'https://player.bilibili.com',
      'http://127.0.0.1:*', 'http://localhost:*', 'http://*.localhost:*', 'https://open.weixin.qq.com', 'https://api.forsion.net',
    ])
  })
  it('手机 App 的 frame-src 仍只有本页(要放得先换掉原生桥的暴露面,不是在这里加域名)', () => {
    expect(frameSrc(MOBILE)).toEqual(["'self'"])
  })
})

it('requires activation before loading a direct stream and can release it without a webview', async () => {
  const { installMediaLayer } = await import('../../media/browser')
  const dispose = installMediaLayer()
  const fetchMedia = vi.fn((_req: Request) => new Promise<Response>(() => {}))
  vi.stubGlobal('fetch', fetchMedia)
  try {
    await mount(createElement(WebEmbed, { url: 'https://media.example.org/video.mp4', toCard: noop }))
    expect(host().querySelector('video')).toBeNull()
    expect(fetchMedia).not.toHaveBeenCalled()
    const toggle = host().querySelector('button')!
    await act(async () => toggle.click())
    const video = host().querySelector('video')!
    const pause = vi.spyOn(video, 'pause')
    const request = fetchMedia.mock.calls[0][0]
    expect(request.url).toBe('https://media.example.org/video.mp4')
    expect(request.redirect).toBe('error')
    expect(request.signal.aborted).toBe(false)
    await act(async () => toggle.click())
    expect(host().querySelector('video')).toBeNull()
    expect(pause).toHaveBeenCalled()
    expect(request.signal.aborted).toBe(true)
  } finally { vi.unstubAllGlobals(); dispose() }
})
