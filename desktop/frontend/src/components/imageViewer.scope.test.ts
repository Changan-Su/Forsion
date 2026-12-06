/**
 * 看图器的样式只作用在它自己的根里。
 *
 * 插件视图和宿主在同一个文档里:宿主写一条全局的短类名规则,插件里同名的元素就跟着变。
 * 以前看图器的根叫 `.iv { position: fixed; inset: 0; z-index: 10000 }`,闪卡评分按钮里的 `.iv` 小字
 * 被拉成全屏透明层,鼠标点哪个评分都落在最后一个上(真 Electron 回归:check:addons 的 T3 / T3b)。
 * 这里钉住:两份样式里每条选择器要么就是根 `.forsion-image-viewer`(带状态类),要么挂在
 * `:where(.forsion-image-viewer)` 下(不加特异性);@keyframes 也带前缀。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = 'forsion-image-viewer'
const FILES = ['imageViewer.css', 'imageMarkup.css']

function selectors(css: string): string[] {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')
  return [...body.matchAll(/([^{}]+)\{[^{}]*\}/g)]
    .flatMap((m) => m[1].replace(/@media[^{]*$/, '').split(','))
    .map((s) => s.trim().replace(/\s+/g, ' '))
    .filter((s) => s && !s.startsWith('@'))
}

describe('看图器样式收在自己的根里', () => {
  for (const file of FILES) {
    const css = readFileSync(join(__dirname, file), 'utf8')
    const all = selectors(css)

    it(`${file}:扫得到规则(防止解析失效后空转)`, () => {
      expect(all.length).toBeGreaterThan(20)
    })

    it(`${file}:每条选择器都挂在 .${ROOT} 下`, () => {
      const scoped = (s: string) => s.includes(`:where(.${ROOT})`) || new RegExp(`(^|\\s)\\.${ROOT}(?![\\w-])`).test(s)
      expect(all.filter((s) => !scoped(s))).toEqual([])
    })

    it(`${file}:没有全局的短根类 .iv,动画名带前缀`, () => {
      expect(all.filter((s) => /(^|[^\w-])\.iv(?![\w-])/.test(s))).toEqual([])
      for (const m of css.matchAll(/@keyframes\s+([\w-]+)/g)) expect(m[1].startsWith(`${ROOT}-`)).toBe(true)
      for (const m of css.matchAll(/animation(?:-name)?:\s*([\w-]+)/g)) if (m[1] !== 'none') expect(m[1].startsWith(`${ROOT}-`)).toBe(true)
    })
  }
})
