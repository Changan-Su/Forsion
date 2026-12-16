import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Image, Upload, X } from 'lucide-react'
import { amadeus } from '@amadeus/api'
import { useScopedPageStore, usePageStore } from '@amadeus/store/pageStore'
import { vaultScopeKey } from '@amadeus/store/vaultKind'
import { builtinCover, builtinCovers, builtinFraming, coverSource } from '@amadeus/chrome/builtinCovers'
import { joinRel } from '@amadeus-shared/assets'
import { useCoverImage } from '@amadeus/chrome/useCoverImage'
import { getAttachmentPrefs } from '@amadeus/lib/attachments'
import { oneSaveAtATime } from '../services/uploads'
import { registerMessages, useI18n } from '../i18n'
import { readBackground, applyBackground, switchFraming, type Background, type BackgroundDraft } from './dashboardArt'
import './dashboardBackground.css'

registerMessages({
  'dashArt.title': { zh: '页面背景', en: 'Page background' },
  'dashArt.ink': { zh: '水墨流韵', en: 'Ink tide' },
  'dashArt.paper': { zh: '宣纸浮光', en: 'Paper light' },
  'dashArt.builtins': { zh: '内置背景 · 随明暗切换', en: 'Built-in backgrounds · Follow light and dark mode' },
  'dashArt.file': { zh: '选择图片', en: 'Choose image' },
  'dashArt.url': { zh: '图片链接', en: 'Image URL' },
  'dashArt.share': {
    zh: '图片与笔记横幅共用，取景和渐隐仅影响背景。',
    en: 'The note banner shares this image. Framing and fade apply only to the background.',
  },
  'dashArt.vault': {
    zh: '上传的图片会存入当前智库，切换智库后隐藏。',
    en: 'Uploads are stored in this vault and hidden in other vaults.',
  },
  'dashArt.contain': { zh: '完整显示', en: 'Fit' },
  'dashArt.cover': { zh: '铺满整页', en: 'Fill' },
  'dashArt.crop': { zh: '局部取景', en: 'Crop' },
  'dashArt.zoom': { zh: '缩放', en: 'Zoom' },
  'dashArt.x': { zh: '水平位置', en: 'Horizontal' },
  'dashArt.y': { zh: '垂直位置', en: 'Vertical' },
  'dashArt.fade': { zh: '向下渐隐', en: 'Fade down' },
  'dashArt.start': { zh: '开始', en: 'Start' },
  'dashArt.end': { zh: '结束', en: 'End' },
  'dashArt.hide': { zh: '仅隐藏背景，保留横幅', en: 'Hide background, keep banner' },
  'dashArt.remove': { zh: '移除图片', en: 'Remove image' },
  'dashArt.removing': {
    zh: '保存后会同时移除笔记横幅和背景，保留附件。',
    en: 'Saving removes both the banner and background. The attachment stays.',
  },
  'dashArt.cancel': { zh: '取消', en: 'Cancel' },
  'dashArt.save': { zh: '保存', en: 'Save' },
  'dashArt.error': {
    zh: '未能保存，请检查页面和智库后重试。',
    en: 'Could not save. Check the page and vault and retry.',
  },
  'dashArt.broken': {
    zh: '无法显示图片，请检查来源或更换图片。',
    en: 'Image unavailable. Check the source or choose another image.',
  },
  'dashArt.unknown': {
    zh: '无法识别当前背景格式，已保留原设置。',
    en: 'Unrecognized background format. Existing settings are preserved.',
  },
})
type Draft = BackgroundDraft & { file?: File; preview?: string }
type NoteBinding = { read: () => string; write: (yaml: string) => Promise<void> }
export function NoteCanvasBackground({ page, binding }: { page: string; binding: NoteBinding }) {
  const art = useDashboardBackground(page, '', binding)
  return (
    <>
      {art.layer}
      <div className="da-canvas-actions">{art.button}</div>
      {art.panel}
    </>
  )
}
export function useDashboardBackground(page: string, tag = '', note?: NoteBinding) {
  const { t } = useI18n()
  const store = useScopedPageStore()
  const vault = usePageStore(vaultScopeKey)
  const root = usePageStore((s) => s.vaultRoot)
  const nonce = usePageStore((s) => (note ? null : s.loadNonce))
  const gridExtra = usePageStore((s) => (s.activePage === page ? (s.manifest?.fmExtra ?? '') : ''))
  const extra = note ? note.read() : gridExtra
  const saved = useMemo(() => readBackground(extra), [extra])
  const [editor, edit] = useState<{ page: string; vault: string; nonce: object | null; draft: Draft }>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const session = useRef(0)
  useEffect(() => {
    edit(undefined)
    wait(false)
    fail(false)
    return () => {
      session.current++
    }
  }, [page, vault, nonce])
  const draft = editor?.page === page && editor.vault === vault && editor.nonce === nonce ? editor.draft : undefined
  const d: Draft = draft ?? saved
  const object = page.startsWith('plugin:')
  const available = !object || !d.vault || tag === d.vault
  const preset = builtinCover(d.cover)
  const src = d.preview || (available ? coverSource(d.cover) : '')
  const { src: image, failed, loaded } = useCoverImage(d.hidden ? '' : src)
  useEffect(
    () => () => {
      if (d.preview) URL.revokeObjectURL(d.preview)
    },
    [d.preview],
  )
  const patch = (next: Partial<Draft>) => {
    fail(false)
    const frame = next.cover === undefined ? {} : switchFraming(d, !!preset, !!builtinCover(next.cover))
    edit({ page, vault, nonce, draft: { ...d, ...frame, ...next } })
  }
  const close = () => {
    if (!busy) {
      edit(undefined)
      fail(false)
    }
  }
  const save = async () => {
    if (!draft || busy) return
    const id = session.current
    const current = () => {
      const st = store.getState()
      if (note) {
        const yaml = note.read()
        if (session.current !== id || vaultScopeKey(st) !== vault || readBackground(yaml).stamp !== d.stamp)
          throw Error()
        return yaml
      }
      if (
        session.current !== id ||
        st.loadNonce !== nonce ||
        st.activePage !== page ||
        st.pendingPage ||
        !st.manifest ||
        vaultScopeKey(st) !== vault ||
        readBackground(st.manifest.fmExtra ?? '').stamp !== d.stamp
      )
        throw Error()
      return st.manifest.fmExtra ?? ''
    }
    wait(true)
    fail(false)
    let pending: Background | undefined
    try {
      if (applyBackground(current(), { ...d, cover: d.file ? 'preview.png' : d.cover }) === null) throw Error()
      let cover = d.cover
      if (d.file) {
        const file = d.file
        const target = object ? '' : page
        const bytes = new Uint8Array(await file.arrayBuffer())
        const { opts } = await getAttachmentPrefs()
        const { pageRel } = await oneSaveAtATime(() => {
          current()
          return amadeus.saveAttachment(target, file.name, bytes, opts)
        })
        cover = joinRel(target.split('/').slice(0, -1).join('/'), pageRel)
      }
      const next = applyBackground(current(), { ...d, cover })
      if (next === null) throw Error()
      const st = store.getState()
      pending = readBackground(next)
      if (note) await note.write(next)
      else {
        st.setFmExtra(next)
        await st.flushSave(true)
        if (store.getState().loadNonce !== nonce) throw Error()
      }
      if (id === session.current) edit(undefined)
    } catch {
      if (id === session.current) {
        // A failed flush can leave our own metadata in the editor. Retry that
        // exact revision without uploading another copy or adopting peer edits.
        const state = store.getState()
        const live = note ? note.read() : (state.manifest?.fmExtra ?? '')
        if (pending && pending.stamp === readBackground(live).stamp && (note || state.loadNonce === nonce)) {
          edit({ page, vault, nonce, draft: { ...pending, customFrame: d.customFrame } })
        }
        fail(true)
      }
    } finally {
      if (id === session.current) wait(false)
    }
  }
  const range = (key: 'x' | 'y' | 'zoom' | 'start' | 'end', min = 0, max = 100) => (
    <label className="da-range">
      <span>{t(`dashArt.${key}`)}</span>
      <input
        type="range"
        aria-label={t(`dashArt.${key}`)}
        min={min}
        max={max}
        value={d[key]}
        onChange={(e) => patch({ [key]: +e.target.value })}
      />
      <output>{d[key]}%</output>
    </label>
  )
  const zoom = d.fit === 'crop' ? d.zoom : 100
  const mask = d.fade ? 'linear-gradient(to bottom, black ' + d.start + '%, transparent ' + d.end + '%)' : undefined
  // Fade the actual print, including when the dashboard is taller than the image.
  const fullPrint = preset && d.fit === 'contain'
  const visible = !!image && !d.hidden && !failed
  return {
    button: (
      <button
        className="amx-mode-btn da-trigger"
        title={t('dashArt.title')}
        aria-label={t('dashArt.title')}
        aria-expanded={!!draft}
        disabled={busy}
        onClick={() => (draft ? close() : patch({}))}
      >
        <Image size={15} />
      </button>
    ),
    layer: visible ? (
      <div aria-hidden className="da-image" data-print={preset?.id} style={{ maskImage: fullPrint ? undefined : mask }}>
        <img
          alt=""
          draggable={false}
          src={image}
          data-builtin-cover={preset?.id}
          data-fit={d.fit}
          style={{
            ...(fullPrint ? {
              top: d.y + '%',
              left: d.x + '%',
              translate: '-' + d.x + '% -' + d.y + '%',
              maskImage: mask && 'var(--print-edge, linear-gradient(black, black)), ' + mask,
            } : {}),
            objectFit: d.fit === 'contain' ? 'contain' : 'cover',
            objectPosition: d.x + '% ' + d.y + '%',
            transformOrigin: d.x + '% ' + d.y + '%',
            transform: 'scale(' + zoom / 100 + ')',
          }}
        />
      </div>
    ) : null,
    panel: draft ? (
      <aside
        className="da-panel"
        aria-label={t('dashArt.title')}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            close()
          }
        }}
      >
        <header>
          <strong>{t('dashArt.title')}</strong>
          <button disabled={busy} aria-label={t('dashArt.cancel')} onClick={close}>
            <X size={16} />
          </button>
        </header>
        <fieldset disabled={busy || d.unsupported}>
          <small>{t(d.unsupported ? 'dashArt.unknown' : object ? 'dashArt.vault' : 'dashArt.share')}</small>
          <div className="da-prints">
            <small>{t('dashArt.builtins')}</small>
            {builtinCovers.map(({ id, cover, src }) => (
              <button
                key={id}
                aria-pressed={preset?.id === id}
                onClick={() => patch(preset?.id === id ? { hidden: false } : {
                  cover, ...builtinFraming, hidden: false, vault: '', file: undefined, preview: undefined,
                })}
              >
                <img data-builtin-cover={id} src={src} alt="" />
                <span>{t(`dashArt.${id}`)}</span>
              </button>
            ))}
          </div>
          <input
            hidden
            type="file"
            ref={input}
            accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file)
                patch({ file, preview: URL.createObjectURL(file), cover: '', hidden: false, vault: object ? tag : '' })
            }}
          />
          <button className="da-upload" disabled={!root || (object && !tag)} onClick={() => input.current?.click()}>
            <Upload size={14} />
            {d.file?.name || t('dashArt.file')}
          </button>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const url = String(new FormData(e.currentTarget).get('url')).trim()
              if (/^https?:\/\//i.test(url))
                patch({ cover: url, hidden: false, file: undefined, preview: undefined, vault: '' })
            }}
          >
            <input
              type="url"
              name="url"
              required
              pattern="https?://.+"
              placeholder={t('dashArt.url')}
              aria-label={t('dashArt.url')}
            />
            <button aria-label={t('dashArt.url')}>
              <Check size={15} />
            </button>
          </form>
          {d.cover || d.file ? (
            <>
              {(!available || failed) && !d.hidden && <small role="alert">{t('dashArt.broken')}</small>}
              {!d.hidden && (
                <>
                  <div className="da-modes">
                    {(['contain', 'cover', 'crop'] as const).map((f) => (
                      <button key={f} aria-pressed={d.fit === f} onClick={() => patch({ fit: f })}>
                        {t(`dashArt.${f}`)}
                      </button>
                    ))}
                  </div>
                  {d.fit === 'crop' && range('zoom', 100, 400)}
                  {range('x')}
                  {range('y')}
                  <label>
                    <input type="checkbox" checked={d.fade} onChange={(e) => patch({ fade: e.target.checked })} />
                    {t('dashArt.fade')}
                  </label>
                  {d.fade && (
                    <>
                      {range('start', 0, d.end - 1)}
                      {range('end', d.start + 1)}
                    </>
                  )}
                </>
              )}
              <label>
                <input type="checkbox" checked={d.hidden} onChange={(e) => patch({ hidden: e.target.checked })} />
                {t('dashArt.hide')}
              </label>
              <button
                onClick={() => patch({ cover: '', preview: undefined, file: undefined, vault: '', hidden: false })}
              >
                {t('dashArt.remove')}
              </button>
            </>
          ) : (
            saved.cover && <small>{t('dashArt.removing')}</small>
          )}
        </fieldset>
        {error && <small role="alert">{t('dashArt.error')}</small>}
        <footer>
          <button disabled={busy} onClick={close}>
            {t('dashArt.cancel')}
          </button>
          <button
            className="da-save"
            disabled={
              busy ||
              d.unsupported ||
              (!error && !d.file && !d.cover && !saved.cover) ||
              (!d.hidden && (!!d.file || (d.cover !== saved.cover && !!d.cover)) && !loaded)
            }
            onClick={() => void save()}
          >
            {t('dashArt.save')}
          </button>
        </footer>
      </aside>
    ) : null,
  }
}
