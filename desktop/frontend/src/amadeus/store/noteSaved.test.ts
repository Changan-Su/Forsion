import { describe, expect, it } from 'vitest'
import { pageStoreFor } from './pageStore'

/** 保存一次，返回链接版本有没有递增；正文版本每次都必须递增。 */
function linksChanged(before: string | null, after: string): boolean {
  const store = pageStoreFor('note-saved')
  const state = store.getState()
  state.noteSaved(before, after)
  expect(store.getState().linkGraphVersion).toBe(state.linkGraphVersion + 1)
  return store.getState().noteLinksVersion !== state.noteLinksVersion
}

const note = (fields: string, body = 'Body') => `---\n${fields}\n---\n${body}`

describe('统一编辑器保存后的正文版本和链接版本', () => {
  it.each([
    ['双链', 'text', 'text [[Work]]'],
    ['含链接的行里的普通字', 'see [[Work]] today', 'see [[Work]] tomorrow'],
    ['重复的链接行少了一行', '[[A]]\n[[A]]', '[[A]]'],
    ['嵌入', '[[A]]', '![[A]]'],
    ['相对路径链接', '[A](./A.md)', '[A](../A.md)'],
    ['引用定义', '[A][x]\n\n[x]: ./A.md', '[A][x]\n\n[x]: ./B.md'],
    ['裸链接', 'www.example.org/a', 'www.example.org/b'],
    ['字符引用', '&#91;&#91;A]]', '&#91;&#91;B]]'],
    ['标签', '#work', '#notes'],
    ['块锚点', 'Body ^one', 'Body ^two'],
    ['标题', '# A', '## A'],
    ['下划线标题的文字', 'Title\n===', 'Work\n==='],
    ['下划线标题的下划线', 'Title\nBody', 'Title\n---\nBody'],
    ['围栏挪到链接之前', '[[A]]\n```\ncode\n```', '```\n[[A]]\ncode\n```'],
    ['波浪线围栏', '~~~\n[[A]]\n~~~', '[[A]]'],
    ['HTML 注释的收尾', '<!--\n[[A]]\n-->', '<!--\n[[A]]\n'],
    ['别名', note('aliases: [One]'), note('aliases: [Two]')],
    ['属性标签', note('tags: [one]'), note('tags: [two]')],
    ['解析不了的属性', note('aliases: ['), note('aliases: [x')],
  ])('%s有变化时递增链接版本', (_, before, after) => {
    expect(linksChanged(before, after)).toBe(true)
    expect(linksChanged(after, before)).toBe(true)
  })

  it.each([
    ['新增一段', '# A\n\n[[Work]] #task', '# A\n\nmore words\n\n[[Work]] #task'],
    ['改一段', 'first\n\n![[A#One]]', 'second\n\n![[A#One]]'],
    ['标题下的正文', '# One\nfirst\n# Two', '# One\nsecond\n# Two'],
    ['有属性区时的正文', note('aliases: [One]', 'first'), note('aliases: [One]', 'second')],
  ])('只有普通正文变化（%s）时不递增链接版本', (_, before, after) => {
    expect(linksChanged(before, after)).toBe(false)
  })

  it('不知道写入前的全文时按变了处理', () => {
    expect(linksChanged(null, 'Body')).toBe(true)
  })

  it('保存以外的通知两个版本都递增', () => {
    const store = pageStoreFor('note-saved')
    const state = store.getState()
    state.bumpLinkGraph()
    expect(store.getState()).toMatchObject({
      linkGraphVersion: state.linkGraphVersion + 1, noteLinksVersion: state.noteLinksVersion + 1,
    })
  })
})
