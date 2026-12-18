// @vitest-environment happy-dom
// #1085:手机 App 不跑 HTML 卡,看历史时给出卡里能读的文字。钉:正文与内置部件的数据都读得出来、控件和脚本不进文字、
// 解析过程不执行脚本也不碰页面、超长截断、什么都读不出时给空串(界面回落到原来那句说明)。
import { describe, expect, it } from 'vitest'
import { sketchReadableText } from './sketchReadable'

describe('sketchReadableText', () => {
  it('reads headings, paragraphs, list items and table cells, one block per line', () => {
    const text = sketchReadableText('<h3>Plan</h3><p>Leave at <b>8:00</b>.</p><ul><li>Passport</li><li>Adapter</li></ul><table><tr><td>Day 1</td><td>Asakusa</td></tr></table>')
    expect(text).toBe('Plan\nLeave at 8:00.\nPassport\nAdapter\nDay 1 · Asakusa')
  })

  it('turns the built-in parts into readable lines from their data', () => {
    const json = (tag: string, data: unknown, attrs = '') => `<${tag}${attrs}><script type="application/json">${JSON.stringify(data)}</script></${tag}>`
    const text = sketchReadableText([
      json('fs-chart', { title: 'Sales', unit: 'k', data: [{ label: 'Q1', value: 12 }, { label: 'Q2', value: 15.5 }], caption: 'Source: report' }, ' type="bar"'),
      json('fs-compare', { options: [{ label: 'A', summary: 'Light', points: ['1.2 kg', 'Cheap'] }] }),
      json('fs-flow', { steps: [{ label: 'Draft', detail: 'Write it' }, { label: 'Check budget', branches: [{ label: 'Over limit', detail: 'Stop service' }, { label: 'Within limit' }] }] }),
      json('fs-choice', { question: 'Which one?', options: [{ label: 'Red' }, { label: 'Blue' }] }),
      json('fs-checklist', { items: [{ label: 'Book hotel', detail: 'Near station' }] }),
    ].join(''))
    expect(text.split('\n')).toEqual([
      'Sales', '• Q1: 12 k', '• Q2: 15.5 k', 'Source: report',
      '• A — Light — 1.2 kg — Cheap',
      '• Draft — Write it', '• Check budget', '↳ Over limit — Stop service', '↳ Within limit',
      'Which one?', '• Red', '• Blue',
      '• Book hotel — Near station',
    ])
  })

  it('reads a layered diagram column by column: layers under each column, notes at the bottom', () => {
    const data = {
      title: 'Two ways to extend',
      columns: [
        { label: 'B Extension packs', badge: 'Pick', layers: [{ row: [{ label: 'Ext 1' }, { label: 'Ext 2', tone: 'strong' }] }, { label: 'Hook table', detail: 'Merged at use' }, { label: 'Original plugin', tone: 'strong' }], notes: ['One mismatch stops one pack'] },
        { label: 'A Fork', layers: [{ label: 'Copied files', items: ['Change 1', { label: 'Change 2', tone: 'warn' }], detail: 'Mixed with upstream' }] },
      ],
      caption: 'Pick B',
    }
    const text = sketchReadableText(`<fs-layers><script type="application/json">${JSON.stringify(data)}</script></fs-layers>`)
    expect(text.split('\n')).toEqual([
      'Two ways to extend',
      '• B Extension packs（Pick）', '↳ Ext 1 / Ext 2', '↳ Hook table — Merged at use', '↳ Original plugin', 'One mismatch stops one pack',
      '• A Fork', '↳ Copied files — Mixed with upstream — Change 1 — Change 2',
      'Pick B',
    ])
  })

  it('leaves out scripts, styles and controls, and runs nothing', () => {
    ;(globalThis as any).__sketchRan = false
    const text = sketchReadableText('<style>p{color:red}</style><p>Result: 42</p><button>Reset</button><label>Rate <input type="range" value="3"></label><select><option>One</option></select><script>globalThis.__sketchRan = true; document.title = "x"</script><img src="https://example.com/x.png" onerror="globalThis.__sketchRan = true">')
    expect(text).toBe('Result: 42\nRate')
    expect((globalThis as any).__sketchRan).toBe(false)
    expect(document.body.innerHTML).toBe('')
  })

  it('drops meta, link and base before parsing, so nothing in the card can touch the host page policy', () => {
    const before = document.head.innerHTML
    expect(sketchReadableText('<meta name="referrer" content="unsafe-url"><link rel="stylesheet" href="https://example.com/a.css"><base href="https://evil.example/"><p>Kept</p>')).toBe('Kept')
    expect(document.head.innerHTML).toBe(before)
  })

  it('caps long cards and returns nothing for empty or unreadable input', () => {
    const long = sketchReadableText(`<p>${'a'.repeat(5000)}</p>`, 100)
    expect(long).toHaveLength(100)
    expect(long.endsWith('…')).toBe(true)
    expect(sketchReadableText('')).toBe('')
    expect(sketchReadableText('<script>1</script><button>Go</button>')).toBe('')
    expect(sketchReadableText('<fs-chart><script type="application/json">{broken</script></fs-chart>')).toBe('')
  })
})
