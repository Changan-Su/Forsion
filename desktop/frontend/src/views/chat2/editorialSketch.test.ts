import { describe, expect, it } from 'vitest'
import type { SketchItem, ToolEvent } from '../../types'
import { partitionToolSegment } from './EditorialMessage'
import { sketchFromToolEvent } from '../../tangu/store/tanguSlice'

const done = (id: string, name: string): ToolEvent => ({ id, name, done: true, result: 'ok' })

describe('EditorialMessage inline Sketch ordering', () => {
  it.each(['sketch', 'intelligent_ui_html'])('reserves a slot only for a saved %s edit', (name) => {
    const ev = { ...done('edit', name), arguments: JSON.stringify({ widget: { id: 'w_123', expectedRev: 1 }, edits: [] }),
      result: 'Updated widget "sample" (id w_123, rev 2, saved to this project): rev 1 → 2.' }
    const item = sketchFromToolEvent(ev)
    expect(item).toMatchObject({ callId: 'edit', html: '' })
    expect(partitionToolSegment([ev], [item!]).at(-1)).toEqual({ t: 'sketch', item })
    for (const change of [{ isError: true }, { done: false }, { result: 'ok' }, { result: 'Error: ' + ev.result }]) {
      expect(sketchFromToolEvent({ ...ev, ...change })).toBeUndefined()
    }
  })
  it('keeps native documents at their tool position alongside legacy sketches', () => {
    const events = [done('read', 'read_file'), done('native', 'intelligent_ui'), done('legacy', 'sketch')]
    const legacy = { callId: 'legacy', html: '<p>old</p>' }
    expect(partitionToolSegment(events, [legacy])).toEqual([
      { t: 'tools', events: [events[0]] },
      { t: 'intelligent', event: events[1] },
      { t: 'tools', events: [events[2]] },
      { t: 'sketch', item: legacy },
    ])
  })
  it('draws no tool row above a native document unless that call was rejected', () => {
    const ok = done('native', 'intelligent_ui')
    const streaming: ToolEvent = { id: 'live', name: 'intelligent_ui', done: false, arguments: '{"document":"{' }
    const rejected: ToolEvent = { id: 'bad', name: 'intelligent_ui', done: true, result: 'Error: invalid Intelligent UI document. blocks[2].inputIds' }
    expect(partitionToolSegment([ok])).toEqual([{ t: 'intelligent', event: ok }])
    expect(partitionToolSegment([streaming], [], true)).toEqual([{ t: 'intelligent', event: streaming }])
    // 被拒收后模型重写了:残缺的那份不画,只留它的工具行(错误在里面);重写的那份照常不带工具行
    expect(partitionToolSegment([rejected, ok])).toEqual([
      { t: 'tools', events: [rejected] },
      { t: 'intelligent', event: ok },
    ])
    // 重试一开始就只能画新卡;失败的残缺内容撤下,错误记录保留。
    expect(partitionToolSegment([rejected, streaming], [], true)).toEqual([
      { t: 'tools', events: [rejected] },
      { t: 'intelligent', event: streaming },
    ])
    const again: ToolEvent = { ...rejected, id: 'bad2' }
    expect(partitionToolSegment([rejected, again]).filter((p) => p.t === 'intelligent')).toEqual([])
    // 没有重试时也不把被拒收的内容当回答,只留工具错误。
    expect(partitionToolSegment([rejected, done('read', 'read_file')])).toEqual([
      { t: 'tools', events: [rejected] },
      { t: 'tools', events: [done('read', 'read_file')] },
    ])
  })
  it('removes failed native cards even when a retry is in another text/tool segment', () => {
    for (const error of [{ isError: true, result: 'Invalid document' }, { result: 'Error: invalid document' }]) {
      const rejected: ToolEvent = { ...done('bad', 'intelligent_ui'), ...error }
      expect(partitionToolSegment([rejected], [], true)).toEqual([{ t: 'tools', events: [rejected] }])
      const retry: ToolEvent = { id: 'retry', name: 'intelligent_ui', done: false }
      expect(partitionToolSegment([retry], [], true)).toEqual([{ t: 'intelligent', event: retry }])
      expect(partitionToolSegment([rejected])).toEqual([{ t: 'tools', events: [rejected] }])
    }
  })
  it('keeps git tool rows and puts one Git card after a run of consecutive git calls', () => {
    const running: ToolEvent = { id: 'gp2', name: 'git_push', done: false }
    const events = [done('read', 'read_file'), done('gs', 'git_status'), done('gc', 'git_commit'), done('gp', 'git_push'), done('run', 'run_bash'), running]
    const parts = partitionToolSegment(events)
    expect(parts.map((part) => part.t === 'tools' ? `tools:${part.events.map((ev) => ev.id).join(',')}` : part.t === 'git' ? `git:${part.events.map((ev) => ev.id).join(',')}` : part.t)).toEqual([
      'tools:read,gs,gc,gp',
      'git:gs,gc,gp',
      'tools:run,gp2', // 还在跑的 git 调用不出卡
    ])
  })

  it('splits consecutive git calls into one card per repository (multi-repo git)', () => {
    const g = (id: string, name: string, repo: string): ToolEvent => ({ id, name, done: true, arguments: JSON.stringify({ repo }), result: '{}' })
    const events = [g('a1', 'git_status', 'A'), g('a2', 'git_commit', 'A'), g('b1', 'git_commit', 'B'), done('run', 'run_bash')]
    const parts = partitionToolSegment(events)
    expect(parts.map((part) => part.t === 'tools' ? `tools:${part.events.map((ev) => ev.id).join(',')}` : part.t === 'git' ? `git:${part.events.map((ev) => ev.id).join(',')}` : part.t)).toEqual([
      'tools:a1,a2',
      'git:a1,a2',
      'tools:b1',
      'git:b1',
      'tools:run',
    ])
  })

  it('places every completed Sketch immediately after its own tool call', () => {
    const events = [done('read1', 'read_file'), done('sk1', 'sketch'), done('run1', 'run_bash'), done('sk2', 'sketch')]
    const sketches: SketchItem[] = [
      { callId: 'sk1', html: '<p>ONE</p>' },
      { callId: 'sk2', html: '<p>TWO</p>' },
    ]
    const parts = partitionToolSegment(events, sketches)
    expect(parts.map((part) => part.t === 'tools' ? `tools:${part.events.map((ev) => ev.id).join(',')}` : part.t === 'sketch' ? `sketch:${part.item.callId}` : part.t === 'git' ? `git:${part.events.map((ev) => ev.id).join(',')}` : `intelligent:${part.event.id}`)).toEqual([
      'tools:read1,sk1',
      'sketch:sk1',
      'tools:run1,sk2',
      'sketch:sk2',
    ])
  })

  it('keeps rejected or unfinished Sketch calls in the tool group without drawing a phantom card', () => {
    const events = [done('sk-bad', 'sketch'), done('read1', 'read_file')]
    expect(partitionToolSegment(events, [])).toEqual([{ t: 'tools', events }])
  })

  it('draws the card under its 10-20 name too (intelligent_ui_html); sketch stays for older history and engines', () => {
    const streaming: ToolEvent = { id: 'h1', name: 'intelligent_ui_html', done: false, arguments: '{"html":"<h1>NEW</h1>' }
    expect(partitionToolSegment([streaming], [], true)[1]).toEqual({ t: 'sketch', item: { callId: 'h1', html: '<h1>NEW</h1>', draft: true } })
    const finished: ToolEvent = { ...streaming, done: true, isError: false, result: 'HTML card rendered in the conversation.', arguments: '{"html":"<h1>NEW</h1>"}' }
    expect(sketchFromToolEvent(finished)).toEqual({ callId: 'h1', html: '<h1>NEW</h1>' })
  })

  it('draws a draft card for a streaming (unfinished) Sketch only while the message is live', () => {
    const streaming: ToolEvent = { id: 'sk1', name: 'sketch', done: false, arguments: '{"title":"柱状图","html":"<h1>HALF</h1><scr' }
    const events = [streaming, done('read1', 'read_file')]
    // 直播:草稿卡紧跟在它的工具行后面,html 是半截 JSON 里解出来的那部分
    expect(partitionToolSegment(events, [], true)).toEqual([
      { t: 'tools', events: [streaming] },
      { t: 'sketch', item: { callId: 'sk1', html: '<h1>HALF</h1><scr', title: '柱状图', draft: true } },
      { t: 'tools', events: [events[1]] },
    ])
    // 历史 / 中断:同样的事件不出幻影卡
    expect(partitionToolSegment(events, [], false)).toEqual([{ t: 'tools', events }])
    // html 还没流到(只到了 title)→ 不画空卡
    expect(partitionToolSegment([{ id: 'sk2', name: 'sketch', done: false, arguments: '{"title":"x"' }], [], true))
      .toEqual([{ t: 'tools', events: [{ id: 'sk2', name: 'sketch', done: false, arguments: '{"title":"x"' }] }])
    // 终稿到了(sketches 里有)→ 正式卡优先,不再是草稿
    const final = { callId: 'sk1', html: '<h1>FULL</h1>' }
    expect(partitionToolSegment([streaming], [final], true)).toEqual([{ t: 'tools', events: [streaming] }, { t: 'sketch', item: final }])
  })
})
