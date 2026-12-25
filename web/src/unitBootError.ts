import { registerMessages, translate } from '@/i18n'

registerMessages({
  'unit.bootError.title': { zh: '暂时无法打开此 Unit', en: 'Unable to open this Unit' },
  'unit.bootError.detail': { zh: '请检查连接后重试。', en: 'Check your connection and try again.' },
  'unit.bootError.retry': { zh: '重试', en: 'Try again' },
  'unit.accessStopped.title': { zh: '这座 Unit 已对你停用', en: 'This Unit has stopped access for your account' },
  'unit.accessStopped.detail': { zh: '运营方停用了这个账号在这里的访问，你的数据仍然保留。', en: 'The operator stopped access for this account here. Your data is kept.' },
  'unit.accessStopped.signOut': { zh: '退出登录', en: 'Sign out' },
})

/** A boot failure because the account service stopped this account's access to the Unit (code ACCESS_STOPPED). */
export function isAccessStopped(error: unknown): error is { code: 'ACCESS_STOPPED'; signOut?: () => Promise<void> } {
  return !!error && typeof error === 'object' && (error as { code?: unknown }).code === 'ACCESS_STOPPED'
}

function showPanel(title: string, detail: string, actions: Array<{ label: string; run: () => void | Promise<void> }>): void {
  const root = document.getElementById('root') ?? document.body.appendChild(document.createElement('main'))
  const panel = document.createElement('section')
  panel.setAttribute('role', 'alert')
  const dark = document.documentElement.dataset.mode === 'dark'
  panel.style.cssText = 'max-width:440px;margin:15vh auto;padding:24px;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif'
  panel.style.color = `var(--text,${dark ? '#f2efe8' : '#1c1c1c'})`
  panel.style.colorScheme = dark ? 'dark' : 'light'
  const heading = document.createElement('h1')
  heading.textContent = title
  heading.style.cssText = 'font-size:20px;font-weight:600;margin:0 0 8px'
  const text = document.createElement('p')
  text.textContent = detail
  text.style.cssText = 'margin:0 0 20px;color:var(--text-muted,inherit)'
  const buttons = actions.map(({ label, run }, index) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    button.style.cssText = `font:inherit;padding:7px 16px;cursor:pointer${index ? ';margin-left:8px' : ''}`
    button.addEventListener('click', () => {
      for (const other of buttons) other.disabled = true
      let pending: void | Promise<void> = undefined
      try { pending = run() } catch { /* the reload below still happens */ }
      if (pending) void pending.catch(() => {}).finally(() => location.reload())
      else location.reload()
    })
    return button
  })
  panel.append(heading, text, ...buttons)
  root.replaceChildren(panel)
  buttons[0]?.focus()
}

/** Bootstrap failures must leave a usable page before the full renderer exists. */
export function showUnitBootError(): void {
  showPanel(translate('unit.bootError.title'), translate('unit.bootError.detail'), [{ label: translate('unit.bootError.retry'), run: () => {} }])
}

/** The operator stopped this account's access: say so and stay here. Never starts a sign-in by itself, so a stopped
 *  account cannot bounce between this page and the login page; signing out is the visitor's choice. */
export function showUnitAccessStopped(signOut?: () => Promise<void>): void {
  showPanel(translate('unit.accessStopped.title'), translate('unit.accessStopped.detail'), [
    { label: translate('unit.bootError.retry'), run: () => {} },
    ...(signOut ? [{ label: translate('unit.accessStopped.signOut'), run: signOut }] : []),
  ])
}
