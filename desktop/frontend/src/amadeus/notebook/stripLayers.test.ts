import { describe, expect, it } from 'vitest'
import { bringPage, dropPages, settlePage, type StripLayer } from './stripLayers'

let id = 0
const view = { x: 0, y: 0, z: 1, fit: 1 as const }
const go = (layers: readonly StripLayer[], file: string): StripLayer[] => bringPage(layers, file, view, ++id)
const arrive = (layers: readonly StripLayer[], wrote = true): StripLayer[] => settlePage(layers, layers.find((l) => l.state === 'coming')!.id, () => wrote)
const show = (layers: readonly StripLayer[]): string => layers.map((l) => `${l.file}:${l.state}`).sort().join(' ')

describe('上下滚动时挂着哪几块画布', () => {
  it('旧画布管事到新的画好为止,然后一起换', () => {
    const one = go([], 'a')
    expect(show(one)).toBe('a:front')
    const two = go(one, 'b')
    expect(show(two)).toBe('a:front b:coming')
    expect(show(arrive(two))).toBe('a:asleep b:front')
    expect(show(arrive(two, false))).toBe('b:front')
  })

  it('后来的一次顶掉在路上的;被顶掉的那块迟到的「画好了」不算数', () => {
    const two = go(go([], 'a'), 'b')
    const three = go(two, 'c')
    expect(show(three)).toBe('a:front c:coming')
    const late = two.find((l) => l.file === 'b')!.id
    expect(show(settlePage(three, late, () => true))).toBe('a:front c:coming')
  })

  it('同一页催第二遍不重挂:慢机器上会永远装不完', () => {
    const two = go(go([], 'a'), 'b')
    expect(go(two, 'b')).toBe(two)
  })

  it('回到管事的那一页 = 在路上的不要了;叫醒的回去接着睡', () => {
    const two = go(go([], 'a'), 'b')
    expect(show(go(two, 'a'))).toBe('a:front')
    const back = go(arrive(two), 'a')
    expect(show(back)).toBe('a:coming b:front')
    expect(back.find((l) => l.file === 'a')!.id).toBe(two.find((l) => l.file === 'a')!.id)
    expect(show(go(back, 'b'))).toBe('a:asleep b:front')
  })

  it('叫醒的那块换上来以后和新挂的一样:写过的旧画布睡下,没写过的卸掉', () => {
    const back = go(arrive(go(go([], 'a'), 'b')), 'a')
    expect(show(arrive(back))).toBe('a:front b:asleep')
    expect(show(arrive(back, false))).toBe('a:front')
    expect(arrive(back).find((l) => l.file === 'a')!.woken).toBeUndefined()
  })

  it('一页页写过去,任何时刻不超过三块,卸掉的是最久没用的', () => {
    let layers = go([], 'p0')
    for (let i = 1; i < 7; i++) {
      layers = go(layers, `p${i}`)
      expect(layers.length).toBeLessThanOrEqual(3)
      layers = arrive(layers)
      expect(layers.length).toBeLessThanOrEqual(3)
      expect(layers.filter((l) => l.state === 'front')).toHaveLength(1)
    }
    expect(show(layers)).toBe('p4:asleep p5:asleep p6:front')
  })

  it('页从目录里没了就卸掉,管事的那块等换走', () => {
    const layers = go(arrive(go(go([], 'a'), 'b')), 'c')
    expect(show(dropPages(layers, ['c']))).toBe('b:front c:coming')
    expect(dropPages(layers, ['a', 'b', 'c'])).toBe(layers)
  })
})
