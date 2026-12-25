import { expect, it } from 'vitest'
import { parseMarkdown } from './markdownParse'

function inline(source: string) {
  return parseMarkdown(source).children.flatMap(p => p.type === 'paragraph'
    ? p.children.filter(n => n.type === 'inlineMath').map(n => n.value) : [])
}

it.each(['$5 和 $10', 'Price $5.50 to $10 today', '$1,200、$3,400', '$5-$10'])('keeps prices literal in %s', source => {
  expect(inline(source)).toEqual([])
  expect(parseMarkdown(source).children[0]).toMatchObject({ type: 'paragraph', children: [{ type: 'text', value: source }] })
})

it('does not steal a formula opener after a price', () => {
  expect(inline('从 $5 到 $10，公式 $2x+1$ 和 $5$')).toEqual(['2x+1', '5'])
  expect(inline('Cost $5 and $10. Then $x^2$.')).toEqual(['x^2'])
  expect(inline('$10，公式$x$')).toEqual(['x'])
  expect(inline('Cost $10 and $x^2$')).toEqual(['x^2'])
  expect(inline('$5 + 10 = 15$ 与 $2 x$')).toEqual(['5 + 10 = 15', '2 x'])
})

it('keeps the paragraphs while streaming and promotes only the completed block', () => {
  const partial = '$$\nx + y\n\nnext paragraph'
  expect(parseMarkdown(partial).children.map(n => n.type)).toEqual(['paragraph', 'paragraph'])
  expect(parseMarkdown(partial + '\n$$').children).toMatchObject([{ type: 'math', value: 'x + y\n\nnext paragraph' }])
})

it('leaves code and other delimiters alone', () => {
  const code = '$5 和 $10'
  expect(parseMarkdown('`' + code + '`\n\n~~~\n$$\n' + code + '\n~~~').children).toMatchObject([
    { type: 'paragraph', children: [{ type: 'inlineCode', value: code }] }, { type: 'code', value: '$$\n' + code },
  ])
  expect(inline('\\(x^2\\) and $$x+y$$')).toEqual(['x^2', 'x+y'])
})
