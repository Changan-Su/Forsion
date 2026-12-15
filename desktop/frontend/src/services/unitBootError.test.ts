// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { setLocaleGlobal } from '../i18n'
import { isAccessStopped, showUnitAccessStopped, showUnitBootError } from '../../../../web/src/unitBootError'
import { AccountAccessStoppedError } from '../../../../web/src/account'

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; setLocaleGlobal('zh') })

it.each([
  ['zh', '暂时无法打开此 Unit', '重试'],
  ['en', 'Unable to open this Unit', 'Try again'],
] as const)('renders a retryable, localized bootstrap error in %s', (locale, title, label) => {
  setLocaleGlobal(locale)
  document.body.innerHTML = '<div id="root">An old private panel</div>'
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  showUnitBootError()
  expect(document.querySelector('[role="alert"] h1')?.textContent).toBe(title)
  expect(document.body.textContent).not.toContain('old private')
  const button = document.querySelector('button')!
  expect(button.textContent).toBe(label)
  expect(document.activeElement).toBe(button)
  button.click()
  expect(reload).toHaveBeenCalledOnce()
})

it.each([
  ['zh', '这座 Unit 已对你停用', '运营方停用了这个账号在这里的访问，你的数据仍然保留。', '退出登录'],
  ['en', 'This Unit has stopped access for your account', 'The operator stopped access for this account here. Your data is kept.', 'Sign out'],
] as const)('renders the access-stopped page in %s without starting a sign-in', async (locale, title, detail, signOutLabel) => {
  setLocaleGlobal(locale)
  document.body.innerHTML = '<div id="root">An old private panel</div>'
  const reload = vi.fn(), assign = vi.fn()
  vi.stubGlobal('location', { reload, assign })
  let release!: () => void
  const signOut = vi.fn(() => new Promise<void>((done) => { release = done }))
  showUnitAccessStopped(signOut)
  expect(document.querySelector('[role="alert"] h1')?.textContent).toBe(title)
  expect(document.querySelector('[role="alert"] p')?.textContent).toBe(detail)
  expect(document.body.textContent).not.toContain('old private')
  const [retry, out] = [...document.querySelectorAll('button')]
  expect(document.activeElement).toBe(retry)
  expect(out.textContent).toBe(signOutLabel)
  out.click()
  expect(signOut).toHaveBeenCalledOnce()
  expect(reload).not.toHaveBeenCalled() // waits for the sign-out
  expect(retry.disabled).toBe(true)
  release()
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
  expect(assign).not.toHaveBeenCalled()
})

it('offers only a retry when there is no stored login to sign out, and recognises the refusal', () => {
  document.body.innerHTML = '<div id="root"></div>'
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  showUnitAccessStopped()
  const buttons = document.querySelectorAll('button')
  expect(buttons).toHaveLength(1)
  buttons[0].click()
  expect(reload).toHaveBeenCalledOnce()
  expect(isAccessStopped(new AccountAccessStoppedError())).toBe(true)
  expect(isAccessStopped(new Error('offline'))).toBe(false)
  expect(isAccessStopped(null)).toBe(false)
})
