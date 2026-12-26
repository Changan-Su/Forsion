import { afterEach, expect, it, vi } from 'vitest'
import { Window } from 'happy-dom'

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

async function boot(baseURI: string, defaultSpace: string, projection = 'public', member = false) {
  const profile = { defaultSpace, spaces: [], nativeFeatures: ['tangu', 'amadeus'] }
  vi.stubGlobal('location', new URL(baseURI))
  vi.stubGlobal('document', { baseURI })
  vi.stubGlobal('window', {
    __FORSION_UNIT_PAGE__: { projection, member: member ? { spaces: [] } : undefined },
    __FORSION_PRODUCT_RUNTIME__: profile,
  })
  const { unitEntryError } = await import('../../../../web/src/unitEntry')
  expect(unitEntryError).toBeUndefined()
  return profile
}

it.each([
  ['https://ai.forsion.net/web/', 'tangu'],
  ['https://ai2.forsion.net/web/', 'amadeus'],
])('enables Home and retains the explicit Unit target on %s', async (url, target) => {
  expect(await boot(url, target)).toEqual({
    defaultSpace: target, publicWebHome: true, spaces: ['home'], nativeFeatures: ['tangu', 'amadeus'],
  })
})

it.each([
  ['https://ai.forsion.net/admin/', 'public', false],
  ['https://other.test/web/', 'public', false],
  ['https://ai.forsion.net/web/', 'local', false],
  ['https://ai2.forsion.net/web/', 'public', true],
])('keeps the original profile for %s (%s, member %s)', async (url, mode, member) => {
  expect(await boot(url, 'tangu', mode, member)).toEqual({
    defaultSpace: 'tangu', spaces: [], nativeFeatures: ['tangu', 'amadeus'],
  })
})

it.each(['zh', 'en'] as const)('shows Unit pairing and retries in the selected language (%s)', async (locale) => {
  const page = new Window({ url: 'https://unit.test/web/' })
  const name = 'Work <Desk> & Notes'
  page.document.documentElement.lang = 'zh-CN'
  page.localStorage.setItem('tangu_locale', locale)
  vi.stubGlobal('window', Object.assign(page, { __FORSION_UNIT_PAGE__: { instanceId: 'unit', name, version: '1' } }))
  vi.stubGlobal('document', page.document)
  vi.stubGlobal('localStorage', page.localStorage)
  vi.stubGlobal('navigator', { language: locale === 'zh' ? 'en-US' : 'zh-CN' })
  vi.resetModules() // 测试环境已把语言设为中文，需让 i18n 在加载时重新读取浏览器偏好。
  const { installUnitShim } = await import('../../../../web/src/unitShim')

  const zh = locale === 'zh'
  const heading = () => document.querySelector('h3')?.textContent
  const detail = () => document.querySelector('p')?.textContent
  const retry = () => document.querySelector<HTMLButtonElement>('#up-retry')!
  const results = [{ status: 'denied' }, { status: 'expired' }, { status: 'approved', token: 'test' }]
  const requests: unknown[][] = []
  vi.stubGlobal('fetch', async (url: URL, init?: RequestInit) => {
    if (url.pathname.endsWith('/unit/whoami')) return new Response(null, { status: 401 })
    if (url.pathname.endsWith('/unit/pair/request')) {
      requests.push([heading(), detail(), init?.body])
      if (requests.length === 1) return new Response(null, { status: 429 })
      if (requests.length === 2) throw new TypeError('Offline')
      return Response.json({ requestId: 'request', code: '012345' })
    }
    if (url.pathname.endsWith('/unit/pair/poll')) return Response.json(results.shift())
    return Response.json({})
  })

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const pairing = installUnitShim()
    await vi.advanceTimersByTimeAsync(0)
    expect(requests[0]).toEqual([
      zh ? `连接「${name}」` : `Connect to “${name}”`,
      zh ? '正在请求配对…' : 'Sending pairing request…',
      JSON.stringify({ name: '来访设备' }),
    ])
    expect(heading()).toBe(zh ? '稍等一下' : 'Please wait')
    expect(detail()).toContain(zh ? '待确认的配对请求，请稍后重试。' : 'pending pairing request')
    expect(retry().textContent).toBe(zh ? '重试' : 'Retry')

    retry().click()
    await vi.advanceTimersByTimeAsync(0)
    expect(heading()).toBe(zh ? '连接失败' : 'Connection failed')
    expect(detail()).toContain(zh ? '联系不上对方设备，确认它开着 Forsion 并启用了互联。' : 'Allow other devices to connect')
    expect(retry().textContent).toBe(zh ? '重试' : 'Retry')

    retry().click()
    await vi.advanceTimersByTimeAsync(0)
    expect(heading()).toBe(zh ? `在「${name}」上确认` : `Confirm on “${name}”`)
    expect(detail()).toContain(zh ? '配对码，核对一致后点「允许」：' : '“Allow”')
    expect(document.querySelector('h3')?.parentElement?.lang).toBe(zh ? 'zh-CN' : 'en')
    expect(document.documentElement.lang).toBe('zh-CN')
    expect(document.getElementById('up-code')?.textContent).toBe('012345')
    expect(document.body.textContent).toContain(zh ? '（2 分钟内有效）' : '2 minutes')

    for (const title of [zh ? '对方拒绝了连接' : 'Connection declined', zh ? '配对超时' : 'Pairing timed out']) {
      await vi.advanceTimersToNextTimerAsync()
      expect(heading()).toBe(title)
      expect(retry().textContent).toBe(zh ? '重新配对' : 'Pair again')
      retry().click()
      await vi.advanceTimersByTimeAsync(0)
    }
    await vi.advanceTimersToNextTimerAsync()
    await expect(pairing).resolves.toBe(true)
    expect(document.body.children).toHaveLength(0)
  } finally {
    vi.useRealTimers()
    page.close()
  }
})
