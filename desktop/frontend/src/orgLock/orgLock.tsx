/**
 * 组织的 Unit 锁着时的窗口(orgLock.html 的入口)。只说清楚为什么打不开、文件还在,给「重新核对」「登录」「回到个人」。
 * 核对、登录、重新打开都在主进程(electron/orgLockWindow.ts),这里只显示状态、交回点了哪个按钮。
 */
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { registerMessages, translateFor } from '../i18n'
import type { OrgLockAction, OrgLockView } from '../../../shared/orgLock'
import '../styles/base.css'
import './orgLock.css'

interface Bridge {
  get(): Promise<OrgLockView | null>
  onState(cb: (v: OrgLockView) => void): () => void
  action(a: OrgLockAction): void
}
const bridge = (window as unknown as { forsionOrgLock?: Bridge }).forsionOrgLock

registerMessages({
  'orgLock.title': { zh: '「{name}」已锁', en: '{name} is locked' },
  'orgLock.why.removed': { zh: '你的账号已经不在这个组织里，Forsion 不再打开这一份。', en: "Your account is no longer in this organization, so Forsion won't open this space." },
  'orgLock.why.unverified': { zh: '已经 14 天没能确认你还在这个组织里。连上网，核对确认你还在，就能继续用。', en: "Forsion hasn't been able to confirm your membership for 14 days. Go online and check again. If you're still a member, you can keep using it." },
  'orgLock.why.unreadable': { zh: '读不出上次的核对结果。连上网，核对确认你还在组织里，就能继续用。', en: "Forsion couldn't read the last membership check. Go online and check again. If you're still a member, you can keep using it." },
  'orgLock.files': { zh: '里面的文件仍在这台电脑上，没有被删除：', en: 'The files are still on this computer. Nothing was deleted:' },
  'orgLock.back': { zh: '重新加入以后，之前的笔记和对话都会回来。', en: 'If you rejoin, your notes and chats will be here again.' },
  'orgLock.recheck': { zh: '重新核对', en: 'Check again' },
  'orgLock.checking': { zh: '正在核对…', en: 'Checking…' },
  'orgLock.login': { zh: '登录', en: 'Sign in' },
  'orgLock.cancelLogin': { zh: '取消登录', en: 'Cancel sign-in' },
  'orgLock.personal': { zh: '回到个人', en: 'Back to Personal' },
  'orgLock.signingIn': { zh: '请在浏览器里完成登录。', en: 'Finish signing in from your browser.' },
  'orgLock.signingInCode': { zh: '请在浏览器里完成登录，验证码 {code}。', en: 'Finish signing in from your browser. Code: {code}' },
  'orgLock.note.still_removed': { zh: '刚核对过，你的账号还不在这个组织里。', en: "Checked just now. Your account still isn't in this organization." },
  'orgLock.note.offline': { zh: '没能核对。确认已经连上网再试；还不行就重新登录。', en: "Couldn't check. Make sure you're online and try again, or sign in again." },
  'orgLock.note.signed_out': { zh: '这一份没有登录，登录后才能核对。', en: 'Sign in first so Forsion can check your membership.' },
  'orgLock.note.other_account': { zh: '这里登录的是另一个账号。请用加入这个组织的账号登录。', en: 'This space is signed in to another account. Sign in with the account that joined this organization.' },
  'orgLock.note.login_other': { zh: '刚才登录的是另一个账号，没有保存。请用加入这个组织的账号登录。', en: "That was a different account, so it wasn't saved. Sign in with the account that joined this organization." },
  'orgLock.note.login_expired': { zh: '登录超时了，请再试一次。', en: 'Sign-in timed out. Try again.' },
  'orgLock.note.login_failed': { zh: '没能登录。确认已经连上网再试。', en: "Couldn't sign in. Make sure you're online and try again." },
})

function OrgLock() {
  const [view, setView] = useState<OrgLockView | null>(null)
  useEffect(() => {
    let pushed = false
    const off = bridge?.onState((v) => { pushed = true; setView(v) })
    void bridge?.get().then((v) => { if (!pushed) setView(v) })
    return off
  }, [])
  const locale = view?.locale
  useEffect(() => { if (locale) document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en' }, [locale])
  if (!view) return null
  const t = (key: string, vars?: Record<string, string>): string => translateFor(view.locale, key, vars)
  const act = (a: OrgLockAction) => () => bridge?.action(a)
  const signing = view.busy === 'signing_in'
  const note = signing ? (view.code ? t('orgLock.signingInCode', { code: view.code }) : t('orgLock.signingIn')) : view.note ? t(`orgLock.note.${view.note}`) : ''
  return (
    <main className="olk" data-reason={view.reason} data-busy={view.busy ?? undefined}>
      <h1>{t('orgLock.title', { name: view.name })}</h1>
      <p>{t(`orgLock.why.${view.reason}`)}</p>
      <p className="olk-files">{t('orgLock.files')}<span title={view.path}>{view.path}</span></p>
      {view.reason === 'removed' && <p>{t('orgLock.back')}</p>}
      <p className="olk-note" role="status" data-note={view.note}>{note}</p>
      <div className="olk-actions">
        <button type="button" className="btn ghost" data-act="personal" onClick={act('personal')}>{t('orgLock.personal')}</button>
        <span className="grow" />
        <button type="button" className="btn ghost" data-act={signing ? 'cancel_login' : 'login'} disabled={view.busy === 'checking'} onClick={act(signing ? 'cancel_login' : 'login')}>{t(signing ? 'orgLock.cancelLogin' : 'orgLock.login')}</button>
        <button type="button" className="btn primary" data-act="recheck" disabled={!!view.busy} onClick={act('recheck')}>{t(view.busy === 'checking' ? 'orgLock.checking' : 'orgLock.recheck')}</button>
      </div>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<OrgLock />)
