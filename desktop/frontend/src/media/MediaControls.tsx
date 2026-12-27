import { useEffect, useState, type RefObject } from 'react'
import type { MediaFailure, MediaSelection } from '@lcl/engine/media'
import { registerMessages, useI18n } from '../i18n'
import type { useMediaSurface } from './useMediaSurface'

registerMessages({
  'media.player': { zh: '媒体播放器', en: 'Media player' },
  'media.open': { zh: '打开媒体播放器', en: 'Open media player' },
  'media.address': { zh: 'HTTPS 视频地址', en: 'HTTPS video URL' },
  'media.file': { zh: '选择本地文件', en: 'Choose local file' },
  'media.openLink': { zh: '打开链接', en: 'Open link' },
  'media.badLink': { zh: '请填写公开的 HTTPS 视频地址，支持 m3u8、mp4 和 webm。', en: 'Enter a public HTTPS URL ending in m3u8, mp4 or webm.' },
  'media.auto': { zh: '自动', en: 'Auto' },
  'media.level': { zh: '清晰度', en: 'Quality' },
  'media.audioTrack': { zh: '音轨', en: 'Audio track' },
  'media.subtitleTrack': { zh: '字幕', en: 'Subtitles' },
  'media.off': { zh: '关闭', en: 'Off' },
  'media.pip': { zh: '画中画', en: 'Picture in picture' },
  'media.exitPip': { zh: '退出画中画', en: 'Exit picture in picture' },
  'media.pipFailed': { zh: '当前无法打开画中画。', en: 'Picture in picture is unavailable.' },
  'media.loading': { zh: '正在缓冲…', en: 'Buffering…' },
  'media.slow': { zh: '缓冲较慢，可以将清晰度切回自动。', en: 'Buffering is slow. Try automatic quality.' },
  'media.denied': { zh: '来源不符合播放规则或拒绝了访问。', en: 'The source is blocked or denied access.' },
  'media.size': { zh: '视频文件或分片过大，请使用支持分段读取的 MP4 或 HLS。', en: 'File or segment too large. Try a range-enabled MP4 or HLS.' },
  'media.range': { zh: '无法分段读取，请检查服务器的范围响应和跨域设置。', en: 'Cannot read ranges. Check the server range response and CORS settings.' },
  'media.network': { zh: '网络中断，请检查连接后重试。', en: 'Network interrupted. Check your connection and retry.' },
  'media.expired': { zh: '播放地址已失效，请重新打开来源。', en: 'This link expired. Reopen the source.' },
  'media.decode': { zh: '无法解码此媒体，请尝试其他格式。', en: 'Cannot decode this media. Try another format.' },
  'media.unsupported': { zh: '当前环境不支持此媒体格式。', en: 'This format is unavailable on this device.' },
  'media.load': { zh: '此来源暂时无法加载。', en: 'This source is temporarily unavailable.' },
  'media.retry': { zh: '重试', en: 'Retry' },
  'media.trackFailed': { zh: '轨道不可用，请重新选择。', en: 'Track unavailable. Choose another track.' },
})

export function mediaErrorKey(reason: MediaFailure) {
  return 'media.' + (reason === 'unavailable' ? 'unsupported' : reason)
}

export function MediaControls({ surface, playback }: {
  surface: RefObject<HTMLMediaElement | null>
  playback: ReturnType<typeof useMediaSurface>
}) {
  const { t } = useI18n()
  const { tracks, session, buffering } = playback
  const [canPip, setCanPip] = useState(false)
  const [pip, setPip] = useState(false)
  const [failure, setFailure] = useState('')
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!buffering) { setSlow(false); return }
    const timer = setTimeout(() => setSlow(true), 1800)
    return () => clearTimeout(timer)
  }, [buffering])
  useEffect(() => {
    const el = surface.current
    const sync = () => {
      setCanPip(!!document.pictureInPictureEnabled && el instanceof HTMLVideoElement && !!el.videoWidth && !el.disablePictureInPicture)
      setPip(!!el && document.pictureInPictureElement === el)
    }
    sync()
    el?.addEventListener('loadedmetadata', sync)
    el?.addEventListener('resize', sync)
    el?.addEventListener('emptied', sync)
    el?.addEventListener('enterpictureinpicture', sync)
    el?.addEventListener('leavepictureinpicture', sync)
    return () => {
      el?.removeEventListener('loadedmetadata', sync)
      el?.removeEventListener('resize', sync)
      el?.removeEventListener('emptied', sync)
      el?.removeEventListener('enterpictureinpicture', sync)
      el?.removeEventListener('leavepictureinpicture', sync)
    }
  }, [surface, session])
  const select = (kind: MediaSelection, labels: readonly string[]) => {
    if (!tracks || labels.length < (kind === 'subtitleTrack' ? 1 : 2)) return null
    const label = t(`media.${kind}`)
    return <label>{label} <select className="embed-media-btn" aria-label={label} value={tracks[kind]}
      onChange={event => {
        setFailure('')
        void session?.command({ type: 'select', kind, index: Number(event.target.value) }).catch(() => setFailure('media.trackFailed'))
      }}>
      {kind !== 'audioTrack' && <option value={-1}>{t(kind === 'level' ? 'media.auto' : 'media.off')}</option>}
      {labels.map((text, i) => <option key={i} value={i}>{text}</option>)}
    </select></label>
  }
  const toggle = async () => {
    setFailure('')
    const el = surface.current
    if (!(el instanceof HTMLVideoElement)) return
    try {
      if (document.pictureInPictureElement === el) await document.exitPictureInPicture()
      else await el.requestPictureInPicture()
    } catch { setFailure('media.pipFailed') }
  }
  return <>
    {tracks && select('level', tracks.levels)}
    {tracks && select('audioTrack', tracks.audio)}
    {tracks && select('subtitleTrack', tracks.subtitles)}
    {canPip && <button type="button" className="embed-media-btn" onClick={() => void toggle()}>{t(pip ? 'media.exitPip' : 'media.pip')}</button>}
    {(failure || slow) && <span role="status" className="amx-web-note">{t(failure || (tracks && tracks.level >= 0 ? 'media.slow' : 'media.loading'))}</span>}
  </>
}
