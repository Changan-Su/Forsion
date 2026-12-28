import { describe, expect, it } from 'vitest'
import { createSpeechChunker, isUnspeakableLine, cleanSentence } from './speechChunker'

function feed(text: string, step = 3): string[] {
  const c = createSpeechChunker()
  const got: string[] = []
  let t = 0
  for (let i = 0; i < text.length; i += step) got.push(...c.push(text.slice(i, i + step), (t += 10)))
  got.push(...c.flush())
  return got
}

describe('speechChunker', () => {
  it('按句号 / 问号切,换行也算句末', () => {
    expect(feed('好的。我去看一下日历？\n下午两点有空')).toEqual(['好的。', '我去看一下日历？', '下午两点有空'])
  })

  it('首句:≥ 8 字后碰到逗号就先切,之后的逗号不切', () => {
    expect(feed('下午两点到四点都是空的，我建了一个会，一小时。')).toEqual(['下午两点到四点都是空的，', '我建了一个会，一小时。'])
  })

  it('首句:不足 8 字的逗号不切', () => {
    expect(feed('好，我先看看你的日历。')).toEqual(['好，我先看看你的日历。'])
  })

  it('首句等满 600 ms 还没句号:手里的先交出去', () => {
    const c = createSpeechChunker()
    expect(c.push('我先看一下你下周三', 0)).toEqual([])
    expect(c.tick(599)).toEqual([])
    expect(c.tick(600)).toEqual(['我先看一下你下周三'])
    expect(c.push('的日历。', 700)).toEqual(['的日历。'])

    expect(c.push('然后再约', 800)).toEqual([])
    expect(c.tick(5000)).toEqual([])
    expect(c.flush()).toEqual(['然后再约'])
  })

  it('单句最长 60 字:在逗号处切', () => {
    const long = '这是一段很长很长的话' .repeat(4) + '，' + '后面还有不少内容要说' .repeat(3) + '。'
    const out = feed(long)
    expect(out.every((s) => s.length <= 61)).toBe(true)
    expect(out.join('')).toBe(long)
  })

  it('「3.5」里的点不当句末;英文句点后跟空格才切', () => {
    expect(feed('版本 3.5 已经装好了。Done. Next step', 1)).toEqual(['版本 3.5 已经装好了。', 'Done.', 'Next step'])
  })

  it('跳过代码块,之后的普通段落接着念', () => {
    expect(feed('步骤放在屏幕上了。\n```bash\nnpm run build\n```\n跑完告诉我。')).toEqual(['步骤放在屏幕上了。', '跑完告诉我。'])
  })

  it('跳过表格', () => {
    expect(feed('结果如下。\n| 名称 | 大小 |\n|---|---|\n| a | 1 |\n就这些。')).toEqual(['结果如下。', '就这些。'])
  })

  it('跳过整行的路径 / 网址 / ID', () => {
    expect(feed('文件在这里。\n/var/data/report.md\nhttps://example.com/a/b\n3f1c2a9e-1b2c-4d5e-8f90-123456789abc\n已经存好了。'))
      .toEqual(['文件在这里。', '已经存好了。'])
  })

  it('不超过 6 项的列表念出来;超过 6 项只念引子', () => {
    expect(feed('有三件事：\n- 买菜\n- 做饭\n- 洗碗\n好了。')).toEqual(['有三件事：', '买菜', '做饭', '洗碗', '好了。'])
    const many = '一共七个文件。\n' + [1, 2, 3, 4, 5, 6, 7].map((n) => `- 文件${n}`).join('\n') + '\n要我打开哪个？'
    expect(feed(many)).toEqual(['一共七个文件。', '要我打开哪个？'])
  })

  it('行内的 markdown 记号和网址去掉', () => {
    expect(feed('打开 **设置** 里的 `听写`，详见 https://x.y/z 。')).toEqual(['打开 设置 里的 听写，', '详见。'])
  })

  it('逐字喂和整段喂结果一样', () => {
    const text = '好，我先看你下周三的日历。\n下午两点到四点是空的，我建了一个两点半开始的设计评审，一小时。\n\n- 时间：12-23 14:30–15:30\n- 会议链接 https://meet.example/x2k-9pd\n'
    expect(feed(text, 1)).toEqual(feed(text, text.length))
  })
})

describe('isUnspeakableLine / cleanSentence', () => {
  it('认路径 / 网址 / ID,不误伤普通句子', () => {
    expect(isUnspeakableLine('`~/Documents/a.md`')).toBe(true)
    expect(isUnspeakableLine('src/services/a.ts')).toBe(true)
    expect(isUnspeakableLine('C:\\Data\\reports')).toBe(true)
    expect(isUnspeakableLine('a4f55eca7')).toBe(true)
    expect(isUnspeakableLine('下午两点有空')).toBe(false)
    expect(isUnspeakableLine('and/or')).toBe(false)
  })
  it('只剩标点的不念', () => {
    expect(cleanSentence('——。')).toBe('')
    expect(cleanSentence('**好**。')).toBe('好。')
  })
})

describe('stream boundaries', () => {
  it('首句早切和 token 怎么分批无关', () => {
    const text = '下午两点到四点都是空的，我建了一个会。'
    expect(feed(text, 1)).toEqual(feed(text, text.length))
    expect(feed(text, text.length)).toEqual(['下午两点到四点都是空的，', '我建了一个会。'])
  })
  it('网址里的 ? 和 . 不切,网址不念', () => {
    const text = '在这里看： https://example.com/very/long/path?q=123&x=456 。然后告诉我。'
    for (const step of [1, 3, text.length]) {
      const out = feed(text, step)
      expect(out.join(' ')).not.toMatch(/https|example|q=123/)
      expect(out.at(-1)).toBe('然后告诉我。')
    }
  })
  it('长的相对路径整行不念,逐字喂也不会被 60 字切开念出来', () => {
    const p = 'src/' + 'abc/'.repeat(20) + 'x.ts'
    expect(feed(`看这个文件。\n${p}\n好了。`, 1)).toEqual(['看这个文件。', '好了。'])
  })
  it('代码块要同种、够长的记号才收', () => {
    expect(feed('如下。\n```js\n~~~\nsecret_code();\n```\n完了。')).toEqual(['如下。', '完了。'])
  })
  it('首句逗号早切也守 60 字上限', () => {
    const out = feed('字'.repeat(90) + '，后面。', 200)
    expect(out.every((x) => x.length <= 61)).toBe(true)
  })
  it('数字开头的普通句子不压到行尾', () => {
    const c = createSpeechChunker()
    expect(c.push('2026 年的计划是先做语音。接着', 0)).toEqual(['2026 年的计划是先做语音。'])
  })
})


it('11 drops complete URLs across pauses, size cuts and list boundaries', () => {
  const url = 'https://example.org/reset?token=' + 'private'.repeat(20)
  for (const prefix of ['See ', 'See the link ', 'See '.repeat(14), '- See ']) {
    for (const split of [1, 5, 6, 7, 8, 32, 63]) {
      const c = createSpeechChunker()
      const spoken = [...c.push(prefix + url.slice(0, split), 0), ...c.tick(700),
        ...c.push(url.slice(split) + ' Done!', 800), ...c.flush()].join(' ')
      expect(spoken).not.toMatch(/http|example|token|priv|ivat|vate/)
      expect(spoken).toContain('Done!')
    }
  }
})
