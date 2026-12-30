import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Loader2, Share2 } from 'lucide-react'
import { presentNativeMenu } from '@lcl/engine'
import { registerMessages, useI18n } from '../i18n'
import type { SocialChannel, SocialShare } from '../services/socialShare'

registerMessages({
  'socialShare.title': { zh: '分享卡片', en: 'Share link card' },
  'socialShare.wechat': { zh: '微信好友', en: 'WeChat chats' },
  'socialShare.timeline': { zh: '朋友圈', en: 'WeChat Moments' },
  'socialShare.qq': { zh: 'QQ 好友', en: 'QQ chats' },
  'socialShare.qzone': { zh: 'QQ 空间', en: 'Qzone' },
  'socialShare.failed': { zh: '暂时无法分享卡片。请确认链接仍然有效、已安装对应应用，或直接复制链接。', en: 'Could not share the card. Check that the link still works and the app is installed, or copy the link instead.' },
})

type Props = { url: string; className?: string; toast: (message: string, error: boolean) => void }

export function SocialShareButton(props: Props): React.ReactElement | null {
  const bridge = window.tangu?.socialShare
  return bridge ? <ChannelButton key={props.url} {...props} bridge={bridge} /> : null
}

function ChannelButton({ url, className = 'amxc-ic', toast, bridge }: Props & { bridge: SocialShare }): React.ReactElement | null {
  const { t, locale } = useI18n()
  const [channels, setChannels] = useState<SocialChannel[]>([])
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => {
    let active = true
    void bridge.available(url).then((list) => { if (active) setChannels(list) })
    return () => { active = false }
  }, [url, bridge])
  useLayoutEffect(() => () => { pending.current?.abort(); pending.current = null }, [bridge])

  if (!channels.length) return null
  const label = t('socialShare.title')
  const open = async (): Promise<void> => {
    if (pending.current) return
    const controller = new AbortController()
    const { signal } = controller
    pending.current = controller
    setBusy(true)
    const detach = window.tangu?.onAuthChanged?.(() => controller.abort())
    try {
      const share = await bridge.prepare(url, locale, signal)
      if (signal.aborted) return
      const menu = await presentNativeMenu({
        title: label,
        sections: [{ items: channels.map((id) => ({ id, label: t(`socialShare.${id}`) })) }],
      }, signal)
      if (!menu.handled) throw new Error('Share menu unavailable')
      const selected = channels.find((id) => id === menu.value?.id)
      if (selected) await share(selected)
    } catch {
      if (!signal.aborted) toast(t('socialShare.failed'), true)
    } finally {
      detach?.()
      if (pending.current === controller) { pending.current = null; setBusy(false) }
    }
  }
  return <button type="button" className={className} title={label} aria-label={label} aria-busy={busy} disabled={busy} onClick={() => void open()}>
    {busy ? <Loader2 className="spin" size={14} /> : <Share2 size={14} />}
  </button>
}
