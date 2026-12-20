// @vitest-environment happy-dom
/**
 * 换版汇总信怎么写(addons/summary.ts,纯函数)。钉:分类(照常 / 少一处 / 没对上 / 数据格式变了 / 没在跑 / 不写)、类的先后、
 * 名字截成「等 N 个」、「挂在界面上的 N 处」单独一句(不当照常)、几个原插件同一封信、一段都没得写 → 不发、英文那一份。
 * 什么时候发 / 只发一次 / 去重在 control.ts,见 upgrade.test.ts。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { setLocaleGlobal as setLocale } from '../../../i18n'
import { composeAddonSummary, type AddonSummaryAddon } from './summary'

const A = (name: string, state: AddonSummaryAddon['state'], notShown = 0): AddonSummaryAddon => ({ name, state, notShown })

afterEach(() => { setLocale('zh') })

describe('换版汇总信', () => {
  it('一个原插件:按 照常 → 少一处 → 没对上 → 数据格式变了 → 没在跑 写一句,带名字;用户关着的、只用原插件的不写', () => {
    const r = composeAddonSummary([{ name: '闪卡', from: '1.4.2', to: '1.5.0', addons: [
      A('统计', 'running'), A('样式', 'unchecked'), A('导出', 'waiting'), A('提醒', 'partial'), A('Anki 同步', 'mismatch'),
      A('词频', 'data-changed'), A('旧拓展', 'base-too-old'), A('坏了的', 'faulted'), A('关着的', 'off'), A('只原版', 'original-only'),
    ] }])
    expect(r?.title).toBe('闪卡 换到 1.5.0 后，核对了上面的拓展')
    expect(r?.body.split('\n\n')).toEqual([
      '闪卡 从 1.4.2 换到 1.5.0：3 个照常（「统计」、「样式」、「导出」）；1 个少一处（「提醒」）；1 个没对上，已暂停（「Anki 同步」）；'
        + '1 个读的数据格式变了，等你确认（「词频」）；2 个没在跑（「旧拓展」、「坏了的」）。',
      '原插件本身照常；在 设置 › 插件 里点开对应的插件，能看到每个拓展是哪几处。',
    ])
  })

  it('样例(第 2 期第 4 步):「样例没过，已暂停」一类排在数据格式变了之后;等到上限还在核对的写「还在核对样例」;英文一份', () => {
    const r = composeAddonSummary([{ name: '闪卡', from: '1.0.0', to: '2.0.0', addons: [
      A('统计', 'running'), A('下次复习', 'sample-failed'), A('词频', 'data-changed'), A('慢的', 'sample-checking'), A('旧拓展', 'base-too-old'),
    ] }])
    expect(r?.body.split('\n\n')[0]).toBe('闪卡 从 1.0.0 换到 2.0.0：1 个照常（「统计」）；1 个读的数据格式变了，等你确认（「词频」）；'
      + '1 个样例没过，已暂停（「下次复习」）；1 个还在核对样例（「慢的」）；1 个没在跑（「旧拓展」）。')
    setLocale('en')
    const en = composeAddonSummary([{ name: 'Flashcards', from: '1.0.0', to: '2.0.0', addons: [A('Next review', 'sample-failed'), A('Slow', 'sample-checking')] }])
    expect(en?.body.split('\n\n')[0]).toBe('Flashcards moved from 1.0.0 to 2.0.0: 1 paused because their samples failed (“Next review”); 1 still checking their samples (“Slow”).')
  })

  it('名字超过 3 个截成「等 N 个」', () => {
    const r = composeAddonSummary([{ name: '闪卡', from: '1', to: '2', addons: ['a', 'b', 'c', 'd', 'e'].map((n) => A(n, 'running')) }])
    expect(r?.body).toContain('5 个照常（「a」、「b」、「c」等 5 个）')
  })

  it('「挂在界面上的 N 处,打开看了才知道」单独一句:数的是还没出现的挂接条数;not-shown 不算照常;别的类里的也算进来', () => {
    const r = composeAddonSummary([{ name: '闪卡', from: '1', to: '2', addons: [A('面板', 'not-shown', 2), A('统计', 'running', 1), A('只命令', 'running')] }])
    expect(r?.body.split('\n\n')[0]).toBe('闪卡 从 1 换到 2：2 个照常（「统计」、「只命令」）。挂在界面上的 3 处，打开看了才知道（「面板」、「统计」）。')
    // 只有界面挂接:换一种开头
    const only = composeAddonSummary([{ name: '闪卡', from: '1', to: '2', addons: [A('面板', 'not-shown', 1)] }])
    expect(only?.body.split('\n\n')[0]).toBe('闪卡 从 1 换到 2。挂在界面上的 1 处，打开看了才知道（「面板」）。')
  })

  it('几个原插件合成一封:一个一段;标题改成「N 个插件换了版本」;一段都没得写的原插件不算', () => {
    const r = composeAddonSummary([
      { name: '闪卡', from: '1', to: '2', addons: [A('统计', 'running')] },
      { name: '日历', from: '0.3', to: '0.4', addons: [A('农历', 'mismatch')] },
      { name: '白板', from: '5', to: '6', addons: [A('关着的', 'off')] },
    ])
    expect(r?.title).toBe('2 个插件换了版本，核对了上面的拓展')
    expect(r?.body.split('\n\n')).toHaveLength(3)
    expect(r?.body).toContain('闪卡 从 1 换到 2：1 个照常（「统计」）。')
    expect(r?.body).toContain('日历 从 0.3 换到 0.4：1 个没对上，已暂停（「农历」）。')
    expect(r?.body).not.toContain('白板')
  })

  it('没有一段可写(都关着 / 没有拓展)→ 不发', () => {
    expect(composeAddonSummary([])).toBeNull()
    expect(composeAddonSummary([{ name: '闪卡', from: '1', to: '2', addons: [A('关着的', 'off'), A('只原版', 'original-only')] }])).toBeNull()
  })

  it('英文界面:整封英文,占位符一致', () => {
    setLocale('en')
    const r = composeAddonSummary([{ name: 'Flashcards', from: '1.4.2', to: '1.5.0', addons: [A('Stats', 'running'), A('Sync', 'data-changed'), A('Panel', 'not-shown', 1)] }])
    expect(r?.title).toBe('Add-ons checked after Flashcards moved to 1.5.0')
    expect(r?.body.split('\n\n')[0]).toBe('Flashcards moved from 1.4.2 to 1.5.0: 1 working as usual (“Stats”); 1 waiting for you to confirm a data format change (“Sync”).'
      + ' Hooks in screens get checked when you open them: 1 (“Panel”).')
    expect(r?.body).not.toMatch(/[一-鿿]/)
  })

  it('已并入原版(第 3 期 C5):「已做进这一版，已停用，可以移除」一类排在样例之后、没在跑之前;本机改过的另起一句「类似的功能」;英文一份', () => {
    const r = composeAddonSummary([{ name: '闪卡', from: '1.0.0', to: '2.0.0', addons: [
      A('统计', 'running'), { ...A('改过的', 'running'), similar: true }, A('Anki 同步', 'merged'), A('下次复习', 'sample-failed'), A('旧拓展', 'base-too-old'),
    ] }])
    expect(r?.body.split('\n\n')[0]).toBe('闪卡 从 1.0.0 换到 2.0.0：2 个照常（「统计」、「改过的」）；1 个样例没过，已暂停（「下次复习」）；'
      + '1 个已做进这一版，已停用，可以移除（「Anki 同步」）；1 个没在跑（「旧拓展」）。这一版已经有类似的功能（「改过的」），你那份改过，照常在用。')
    setLocale('en')
    const en = composeAddonSummary([{ name: 'Flashcards', from: '1.0.0', to: '2.0.0', addons: [A('Anki sync', 'merged'), { ...A('Mine', 'running'), similar: true }] }])
    expect(en?.body.split('\n\n')[0]).toBe('Flashcards moved from 1.0.0 to 2.0.0: 1 working as usual (“Mine”); 1 now built into this version and turned off, so you can remove them (“Anki sync”).'
      + ' This version already has features similar to “Mine”; your changed copies keep running.')
    expect(en?.body).not.toMatch(/[一-鿿]/)
  })

  it('用到的工具没了(第 5 期第 6 步):在它的类后面另起一句、工具全列;「还没出现」的也说;用户关着的不说;英文一份', () => {
    const r = composeAddonSummary([{ name: '闪卡', from: '1.0.0', to: '2.0.0', addons: [
      { ...A('统计', 'running'), toolsMissing: ['a', 'b', 'c', 'd'] }, { ...A('看板', 'not-shown'), notShown: 1, toolsMissing: ['e'] }, { ...A('关着的', 'off'), toolsMissing: ['f'] },
    ] }])
    const p = r!.body.split('\n\n')[0]
    expect(p).toContain('「统计」用到的工具 a、b、c、d 这一版里没有了，可能要更新这个拓展。')
    expect(p).toContain('「看板」用到的工具 e 这一版里没有了')
    expect(p).not.toContain('关着的')
    setLocale('en')
    const en = composeAddonSummary([{ name: 'Flashcards', from: '1.0.0', to: '2.0.0', addons: [{ ...A('Stats', 'running'), toolsMissing: ['a'] }] }])
    expect(en?.body).toContain('“Stats” uses tools this version no longer has: a. The add-on may need an update.')
    expect(en?.body).not.toMatch(/[一-鿿]/)
  })
})

it('counts affected add-ons once per removed point and separates paused deep changes', () => {
  const summary = () => composeAddonSummary([{ name: 'Notes', from: '1', to: '2', addons: [
    { ...A('One', 'mismatch'), removedPoints: ['tools', 'tools'] },
    { ...A('Two', 'partial'), removedPoints: ['tools', 'edit'] },
    { ...A('Three', 'off'), removedPoints: ['tools'] },
    { ...A('Four', 'confirm'), deepUnreviewed: true },
  ] }])!.body
  expect(summary()).toContain('稳定位置「tools」被新版撤了，影响 2 个拓展。')
  expect(summary()).toContain('等你确认深改')
  expect(summary()).toContain('此版本的桌面端无法核实商店的深改审核结果')
  setLocale('en')
  expect(summary()).toContain('removed extension point “tools”, affecting 2 add-ons.')
  expect(summary()).toContain('removed extension point “edit”, affecting 1 add-on.')
  expect(summary()).toContain('paused until you confirm')
  expect(summary()).toContain('. This desktop version cannot verify store reviews for internal changes.')
})
