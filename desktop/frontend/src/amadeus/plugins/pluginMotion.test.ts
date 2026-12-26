// @vitest-environment happy-dom
// 逐帧的数值在 `npm run check:pluginmotion`(真 base.css、真浏览器);这里钉 CI 里也能跑的几条。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { slideFrom } from './pluginMotion'
import { markPluginSurface } from './pluginSurfaces'

const css = readFileSync(join(__dirname, '../../styles/base.css'), 'utf8')
const el = (html: string): HTMLElement => { document.body.innerHTML = `<div>${html}</div>`; return document.body.firstElementChild as HTMLElement }
const end = (n: Element, animationName: string): void => { n.dispatchEvent(Object.assign(new Event('animationend', { bubbles: true }), { animationName })) }
const playing = (n: Element, ...names: string[]): void => { (n as HTMLElement).getAnimations = () => names.map((animationName) => ({ animationName }) as unknown as Animation) }
afterEach(() => { document.body.innerHTML = ''; delete document.documentElement.dataset.motionFade })

describe('插件表面', () => {
  it('登记时挂 data-plugin-surface,撤销时摘掉;换过主人的不动', () => {
    const v = el(''), off = markPluginSurface(v, 'a')
    expect(v.hasAttribute('data-plugin-surface')).toBe(true)
    const off2 = markPluginSurface(v, 'b'); off()
    expect(v.hasAttribute('data-plugin-surface')).toBe(true)
    off2(); expect(v.hasAttribute('data-plugin-surface')).toBe(false)
  })
  it('放完摘掉 list / shake:列表等最后一行,别的值留着,还在放的不摘', () => {
    const v = el('<ul data-motion="list mine"><li>1</li><li data-motion="shake">2</li></ul>'), ul = v.firstElementChild!, [a, b] = [...ul.children]
    const off = markPluginSurface(v, 'a')
    playing(a); playing(b, 'ui-list-in', 'ui-shake')
    end(a, 'ui-list-in'); expect(ul.getAttribute('data-motion')).toBe('list mine')
    end(b, 'ui-shake'); expect(b.getAttribute('data-motion')).toBe('shake') // 刚重新挂上、又在放
    playing(b)
    end(b, 'ui-list-in'); expect(ul.getAttribute('data-motion')).toBe('mine')
    end(b, 'ui-shake'); expect(b.hasAttribute('data-motion')).toBe(false)
    off()
  })
})

describe('slideFrom', () => {
  it('差值除以界面缩放;减少动态效果、没有旧位置、没挪动时不动', () => {
    const n = el('<b>x</b>').firstElementChild as HTMLElement
    n.getBoundingClientRect = () => ({ left: 110, top: 220, width: 10, height: 10 }) as DOMRect
    Object.defineProperty(n, 'currentCSSZoom', { value: 1.1 })
    const animate = vi.fn((_k: Keyframe[], _o: KeyframeAnimationOptions) => ({ cancel() {} }) as Animation); n.animate = animate as unknown as typeof n.animate
    slideFrom(n, undefined); slideFrom(null, { left: 0, top: 0 }); slideFrom(n, { left: 110, top: 220 })
    document.documentElement.dataset.motionFade = 'on'; slideFrom(n, { left: 0, top: 0 }); delete document.documentElement.dataset.motionFade
    expect(animate).not.toHaveBeenCalled()
    slideFrom(n, { left: 0, top: 0 })
    const [frames, opts] = animate.mock.calls[0]
    const [dx, dy] = String(frames[0].translate).split(' ').map(parseFloat)
    expect(dx).toBeCloseTo(-100); expect(dy).toBeCloseTo(-200)
    expect(opts).toMatchObject({ duration: 250, composite: 'add' })
  })
})

it('base.css 里有手册写的几个 data-motion 值,都是零特异性', () => {
  for (const v of ['enter', 'list', 'shake', 'collapse', 'chevron']) expect(css).toMatch(new RegExp(`^:where\\(\\[data-motion~='${v}'\\]`, 'm'))
  expect(css.match(/^[^\n]*\[data-motion~='(?:list|shake)'\][^\n]*\{/gm)?.filter((l) => !/^\s*:where\(/.test(l))).toEqual([])
})
