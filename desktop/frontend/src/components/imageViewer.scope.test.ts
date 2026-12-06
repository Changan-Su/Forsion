/**
 * 看图器的样式只作用在它自己的根里。
 *
 * 插件视图和宿主在同一个文档里:宿主写一条全局的短类名规则,插件里同名的元素就跟着变。
 * 以前看图器的根叫 `.iv { position: fixed; inset: 0; z-index: 10000 }`,闪卡评分按钮里的 `.iv` 小字
 * 被拉成全屏透明层,鼠标点评分没反应或落在最后一个上(真 Electron 回归:check:addons 的 T3 / T3b)。
 * 这里钉住:两份样式里每条选择器要么就是根 `.forsion-image-viewer`(带状态类),要么挂在
 * `:where(.forsion-image-viewer)` 下(不加特异性),而且挂上之后不再用 `+` / `~` 跳到根外的兄弟;
 * @keyframes 和 animation 里的动画名也带前缀。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = 'forsion-image-viewer'
const FILES = ['imageViewer.css', 'imageMarkup.css']

/** 只在括号外按逗号拆(`:is(.a, .b)` 不拆开)。 */
function splitTop(list: string): string[] {
  const out: string[] = []
  let depth = 0, cur = ''
  for (const ch of list) {
    if (ch === '(') depth++
    else if (ch === ')') depth--
    if (ch === ',' && depth === 0) { out.push(cur); cur = '' } else cur += ch
  }
  return [...out, cur]
}

function selectors(css: string): string[] {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')
  return [...body.matchAll(/([^{}]+)\{[^{}]*\}/g)]
    .flatMap((m) => splitTop(m[1]))
    .map((s) => s.trim().replace(/\s+/g, ' '))
    .filter((s) => s && !s.startsWith('@'))
}

/** 根之前只许是 `:root.dark` 这类文档级前缀(后代组合);根之后不许出现兄弟组合 `+` / `~`(括号里的不算)。 */
function scoped(s: string): boolean {
  const at = s.search(new RegExp(`(:where\\(\\.${ROOT}\\)|\\.${ROOT}(?![\\w-]))`))
  if (at < 0) return false
  if (at > 0 && s[at - 1] !== ' ') return false
  const after = s.slice(at).replace(/\([^()]*\)/g, '()')
  return !/[+~]/.test(after)
}

const KEYWORDS = new Set(['none', 'ease', 'ease-in', 'ease-out', 'ease-in-out', 'linear', 'step-start', 'step-end', 'infinite',
  'normal', 'reverse', 'alternate', 'alternate-reverse', 'forwards', 'backwards', 'both', 'running', 'paused', 'initial', 'inherit', 'unset'])
/** animation / animation-name 里的动画名:去掉函数调用(var() / cubic-bezier() / steps()),剩下不是关键字、不是数值的词。 */
function animationNames(css: string): string[] {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/animation(?:-name)?\s*:\s*([^;}]+)/g)]
    .flatMap((m) => m[1].replace(/[\w-]+\((?:[^()]|\([^()]*\))*\)/g, ' ').split(/[\s,]+/))
    .filter((w) => /^[a-z_-][\w-]*$/i.test(w) && !KEYWORDS.has(w.toLowerCase()))
}

describe('看图器样式收在自己的根里', () => {
  it('判定规则本身:根外兄弟、根前非文档级前缀都算没收住;括号里的逗号不拆', () => {
    expect(scoped(`:where(.${ROOT}) .iv-btn`)).toBe(true)
    expect(scoped(`:root.dark :where(.${ROOT}) .iv-img`)).toBe(true)
    expect(scoped(`.${ROOT}.is-compact .iv-bar`)).toBe(true)
    expect(scoped(`:where(.${ROOT}) .imk-note:not(.a + .b)`)).toBe(true)
    expect(scoped(`.${ROOT} + .plugin-button`)).toBe(false)
    expect(scoped(`:where(.${ROOT}) ~ .x`)).toBe(false)
    expect(scoped(`.x.${ROOT}`)).toBe(false)
    expect(scoped('.iv-btn')).toBe(false)
    expect(selectors(`:where(.${ROOT}) :is(.iv-btn, .iv-act) { color: red }`)).toEqual([`:where(.${ROOT}) :is(.iv-btn, .iv-act)`])
    expect(animationNames('a { animation: 220ms ease-out x-fade; } b { animation: y-fade var(--d, .1s) var(--e), iv-fade 1s }')).toEqual(['x-fade', 'y-fade', 'iv-fade'])
  })

  for (const file of FILES) {
    const css = readFileSync(join(__dirname, file), 'utf8')
    const all = selectors(css)

    it(`${file}:扫得到规则(防止解析失效后空转)`, () => {
      expect(all.length).toBeGreaterThan(20)
      expect(animationNames(css).length).toBeGreaterThan(0)
    })

    it(`${file}:每条选择器都收在 .${ROOT} 里`, () => {
      expect(all.filter((s) => !scoped(s))).toEqual([])
    })

    it(`${file}:没有全局的短根类 .iv,动画名带前缀`, () => {
      expect(all.filter((s) => /(^|[^\w-])\.iv(?![\w-])/.test(s))).toEqual([])
      for (const m of css.matchAll(/@keyframes\s+([\w-]+)/g)) expect(m[1].startsWith(`${ROOT}-`)).toBe(true)
      expect(animationNames(css).filter((n) => !n.startsWith(`${ROOT}-`))).toEqual([])
    })
  }
})
