/** Dev-only visual harness for the real quota advisory component and Chatbox surfaces. */
import { useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowUp, Plus } from 'lucide-react'
import { LocaleProvider, setLocaleGlobal } from './i18n'
import './i18n.generated'
import './styles/base.css'
import './views/chat2/chat2.css'
import './views/chat2/composer2.css'
import './quotaHarness.css'
import { applyTheme } from './theme/loader'
import { QuotaAdvisoryBanner } from './components/QuotaAdvisoryBanner'
import { publishAccountQuota, type AccountQuotaView } from './services/accountQuota'
import './tangu/store/standalone' // 不走 installEngine:自己装 Tangu 的 store 半身(界面热更新 3c);排在最后,别早于上面那些打桩的 import

setLocaleGlobal('zh')
const themeParams = new URLSearchParams(location.search)
const dark = themeParams.has('dark')
applyTheme(themeParams.get('theme') || 'genesis-2', themeParams.get('skin') || 'cream', themeParams.get('bg') || 'cream', dark ? 'dark' : 'light')

// ?points=off|on|out:额度已用尽的三态(没开积分 / 正在用积分 / 积分也用完了);?points=off&cards=0&balance=0 拍「充值积分」
const pointsMode = themeParams.get('points')
const overdraftMode = themeParams.get('overdraft')
let quota: AccountQuotaView = {
  dailyLimit: 100,
  dailyRemaining: 62,
  weeklyLimit: 100,
  weeklyRemaining: pointsMode ? 0 : 8,
  resetCards: Number(themeParams.get('cards') ?? 2),
  // ?tiers:分档重置卡 —— Max 账号持有 Plus ×1(档位低,用不了)和 Max ×2,能用的 = 2;不带 = 旧服务端形状
  ...(themeParams.has('tiers') ? { resetCardsByType: { reset_card: 0, reset_card_plus: 1, reset_card_pro: 0, reset_card_max: 2, reset_card_ultra: 0 } } : {}),
  ...(pointsMode ? {
    pointsAutoDeduct: pointsMode !== 'off',
    pointsBalance: pointsMode === 'out' ? 0 : Number(themeParams.get('balance') ?? 1280),
    modelMultiplierCap: 2.5,
  } : {}),
}
if (overdraftMode) {
  const weeklyUsed = overdraftMode === 'near' ? 1920 : overdraftMode === 'used' ? 2240 : 2400
  quota = { ...quota, weeklyLimit: 2000, weeklyUsed, weeklyRemaining: Math.max(0, 2000 - weeklyUsed), runOverdraftPercent: 20 }
}

window.tangu = {
  // museAvailable() 看它:有本地引擎才会出后台额度那条(Muse 只在桌面本地跑)
  backendStatus: async () => ({ state: 'running' }),
  accountQuota: async () => ({ status: 200, json: quota }),
  accountBgConvert: async (percent: number) => {
    const bg = quota.background
    if (bg) {
      const add = percent // 台架主限额恒 100:转入 限额×percent% = percent 点
      quota = { ...quota, background: { ...bg, dailyLimit: bg.dailyLimit + add, dailyRemaining: (bg.dailyRemaining || 0) + add, weeklyLimit: bg.weeklyLimit + add, weeklyRemaining: (bg.weeklyRemaining || 0) + add } }
    }
    return { status: 200, json: { success: true, quota } }
  },
  accountUseResetCard: async () => {
    quota = { ...quota, dailyRemaining: 100, weeklyRemaining: 100, resetCards: Math.max(0, (quota.resetCards || 0) - 1) }
    const byType = quota.resetCardsByType
    if (!byType) return { status: 200, json: { success: true, quota, resetCards: quota.resetCards } }
    // 服务端自动挑卡:能用的里档位最低的(Max 账号 → Max 卡)
    const cardType = 'reset_card_max'
    quota = { ...quota, resetCardsByType: { ...byType, [cardType]: Math.max(0, (byType[cardType] || 0) - 1) } }
    return { status: 200, json: { success: true, quota, resetCards: quota.resetCards, resetCardsByType: quota.resetCardsByType, cardType } }
  },
  // 云账号扩展的通道(用积分继续):回包不含 resetCards / pointsBalance,同服务端
  cloudInvoke: async (channel: string, enabled: unknown) => {
    if (channel !== 'account:pointsAutoDeduct') throw new Error(`No handler registered for '${channel}'`)
    quota = { ...quota, pointsAutoDeduct: !!enabled }
    const { resetCards: _c, pointsBalance: _b, ...view } = quota
    return { status: 200, json: { success: true, pointsAutoDeduct: !!enabled, quota: view } }
  },
  openPayCenter: async () => {
    quotaHarness.upgraded = true
    return { ok: true }
  },
} as unknown as NonNullable<Window['tangu']>

const quotaHarness = {
  upgraded: false,
  setQuota(patch: Partial<AccountQuotaView>) {
    quota = { ...quota, ...patch }
    publishAccountQuota(quota)
  },
  appendMessages(_count = 1): void {},
}
Object.assign(window, { __quotaHarness: quotaHarness })

function Harness() {
  const [toast, setToast] = useState('')
  const [tailHost, setTailHost] = useState<HTMLDivElement | null>(null)
  const [extraMessages, setExtraMessages] = useState(0)
  const streamRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    quotaHarness.appendMessages = (count = 1) => setExtraMessages((current) => current + count)
    const composer = composerRef.current!
    const measure = () => composer.parentElement?.style.setProperty('--t2-composer-h', `${composer.offsetHeight}px`)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(composer)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const stream = streamRef.current
    if (stream && extraMessages) stream.scrollTop = stream.scrollHeight
  }, [extraMessages])
  return (
    <LocaleProvider>
      <main className="quota-harness-stage">
        <section className="t2-chat-view quota-harness-chat">
          <div className="t2-chat-col">
            <div className="t2-chat-body">
              <div className="t2-stream" ref={streamRef}>
                <div className="t2-stream-inner" data-has-messages="">
                  <div className="t2-userwrap" data-quota-message>
                    <div className="t2-user">帮我整理这份项目计划，并列出下一步。</div>
                  </div>
                  <div className="t2-asst" data-quota-message>
                    <div className="t2-avatar" aria-hidden="true">T</div>
                    <div className="t2-asst-col">
                      <div className="t2-name">Tangu</div>
                      <div>我把计划分成三个阶段。下一步先确认交付范围和负责人，再按优先级排期。</div>
                    </div>
                  </div>
                  {Array.from({ length: extraMessages }, (_, index) => (
                    <div className="t2-userwrap" data-quota-message key={index}>
                      <div className="t2-user">继续梳理交付事项。</div>
                    </div>
                  ))}
                  <div ref={setTailHost} className="t2-thread-quota-slot" />
                </div>
              </div>
            </div>
            <QuotaAdvisoryBanner loggedIn account="quota-harness" messageAnchor={`message-${extraMessages}`} tailHost={tailHost} visible={!!tailHost} onToast={setToast} />
            <div className="composer-anchor" ref={composerRef}>
              <div className="t2c">
                <div className="t2c-inner">
                  <div className="t2c-card">
                    <textarea className="t2c-ta" aria-label="消息" placeholder="给 Tangu 发消息…" />
                    <div className="t2c-row">
                      <button className="t2c-iconbtn" aria-label="添加"><Plus size={15} /></button>
                      <span className="t2c-grow" />
                      <span className="quota-harness-model">GPT-5.6</span>
                      <button className="t2c-send" aria-label="发送"><ArrowUp size={16} /></button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
        {toast && <div className="quota-harness-toast" role="status">{toast}</div>}
      </main>
    </LocaleProvider>
  )
}

createRoot(document.getElementById('root')!).render(<Harness />)
