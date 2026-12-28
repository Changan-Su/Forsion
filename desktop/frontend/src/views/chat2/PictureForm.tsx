/**
 * 插件界面里的图片单子(ctx.media.mountPicture)。描述、参数和「画 N 张」都由宿主画。
 *
 * 画图没有确认卡,所以那颗按钮就是用户点头的地方:只认真人按的那一下(userPress)。按下去以用户的名义往这条对话发一条消息,
 * 写的就是单子上看得见的描述、画幅、张数和模型,由对话里的 Agent 用画图工具画;插件拿不到别的办法替用户发消息。
 * 插件能给的只有参考图,它们跟着这条消息一起发,在对话里看得见。
 */
import { type ReactElement } from 'react'
import { mountHostReact } from '@lcl/components'
import type { Attachment } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { HostLocaleProvider, registerMessages, useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { Chip } from './VideoCards'
import { kept } from './kept'
import { useUserPress } from '@lcl/components'

registerMessages({
  'picture.prompt': { zh: '描述', en: 'Description' },
  'picture.empty': { zh: '描述想要的画面', en: 'Describe the picture you want' },
  'picture.param.model': { zh: '模型', en: 'Model' },
  'picture.param.ratio': { zh: '画幅', en: 'Aspect ratio' },
  'picture.param.count': { zh: '张数', en: 'Number of pictures' },
  'picture.count': { zh: '{n} 张', en: '{n} pictures' },
  'picture.countOne': { zh: '1 张', en: '1 picture' },
  'picture.draw': { zh: '画 {n} 张', en: 'Draw {n}' },
  'picture.sending': { zh: '正在发…', en: 'Sending…' },
  'picture.noModel': { zh: '还没有能用的绘图模型。', en: 'No image model is available yet.' },
  'picture.notSent': { zh: '没有发出去，再点一次。', en: 'That wasn’t sent. Try again.' },
  'picture.ask': { zh: '画 {n} 张图，画幅 {ratio}{model}：\n{prompt}', en: 'Draw {n} picture(s), aspect ratio {ratio}{model}:\n{prompt}' },
  'picture.askFrom': { zh: '照附件里的图画 {n} 张，画幅 {ratio}{model}：\n{prompt}', en: 'Draw {n} picture(s) from the attached image(s), aspect ratio {ratio}{model}:\n{prompt}' },
  'picture.askModel': { zh: '，用 {name}（{id}）', en: ', with {name} ({id})' },
})

/** 引擎画图工具收的几档(tools/builtin/imageTools.ts 的 size)。 */
export const PICTURE_RATIOS = ['16:9', '1:1', '9:16', '3:2', '2:3'] as const
export const PICTURE_COUNTS = [1, 2, 3, 4]
export const MAX_REFERENCES = 4
export interface PictureAsk { prompt: string; ratio: string; count: number }
export interface PictureAt { sessionId: string; references: Attachment[]; onSent?(ask: PictureAsk): void }

/** sending / failed 也记在这里:发到一半换走再回来,还是「正在发」,不会让用户再点一次、画两遍。 */
interface Draft { text: string; ratio: string; count: number; model: string | null; sending: boolean; failed: boolean }
const drafts = kept<Draft>()
const FRESH: Draft = { text: '', ratio: '16:9', count: 1, model: null, sending: false, failed: false }

/** 能画图的模型,和这条对话平时用的那个。目录还没读到时 catalog 是空的。 */
export function usePictureModels(sessionId: string | null) {
  const catalog = useApp((s) => s.modelsResp)
  const chosen = useApp((s) => (sessionId ? (s.configBySession[sessionId] as { imageModelId?: string } | undefined)?.imageModelId : '') || s.cfg.imageModelId)
  const models = (catalog?.models ?? []).filter((m) => m.modelType === 'image_gen')
  return { catalog, models, usual: models.find((m) => m.id === chosen) ?? models.find((m) => m.id === catalog?.imageModelId) ?? models[0] }
}
export const pictures = (n: number, t: (key: string, vars?: Record<string, string | number>) => string): string => (n === 1 ? t('picture.countOne') : t('picture.count', { n }))

function PictureForm({ sessionId, references, onSent }: PictureAt): ReactElement {
  const { t } = useI18n()
  const draft = drafts.use(sessionId) ?? FRESH, { sending: busy, failed } = draft
  const change = (patch: Partial<Draft>): void => drafts.set(sessionId, { ...(drafts.get(sessionId) ?? FRESH), ...patch })

  const { catalog, models, usual } = usePictureModels(sessionId)
  const model = models.find((m) => m.id === draft.model) ?? usual
  const prompt = draft.text.trim()
  const ready = !!prompt && !busy && !!model

  const send = async (): Promise<void> => {
    if (!ready || !model || drafts.get(sessionId)?.sending) return
    change({ sending: true, failed: false })
    const refs = references.slice(0, MAX_REFERENCES)
    const text = t(refs.length ? 'picture.askFrom' : 'picture.ask', {
      n: draft.count, ratio: draft.ratio, prompt, model: model === usual ? '' : t('picture.askModel', { name: model.name || model.id, id: model.id }),
    })
    try {
      const sent = await useApp.getState().send(text, refs, undefined, undefined, undefined, sessionId, false, true)
      change(sent ? { text: '', sending: false } : { sending: false, failed: true })
      if (sent) onSent?.({ prompt, ratio: draft.ratio, count: draft.count })
    } catch (e) { console.warn('[picture form] send failed', e); change({ sending: false, failed: true }) }
  }
  const press = useUserPress(() => void send())
  const count = (n: number): string => pictures(n, t)
  return (
    <div className="t2v-placed is-form">
      <div className="t2v-form" data-picture-form="">
        <textarea
          className="t2v-write" rows={2} value={draft.text} maxLength={5000} disabled={busy} aria-label={t('picture.prompt')} placeholder={t('picture.empty')} data-picture-prompt=""
          onChange={(e) => change({ text: e.target.value })}
        />
        {(failed || (!!catalog && !model)) && <div className="t2v-note" role="alert">{t(failed ? 'picture.notSent' : 'picture.noModel')}</div>}
        <div className="t2v-foot">
          <div className="t2v-chips">
            {model && <Chip id="picture-model" name={t('picture.param.model')} label={model.name || model.id} disabled={busy} menu={() => ({ title: t('picture.param.model'), sections: [{ items: models.map((m) => ({ id: m.id, label: m.name || m.id, checked: m === model, run: () => change({ model: m.id }) })) }] })} />}
            <Chip id="picture-ratio" name={t('picture.param.ratio')} label={draft.ratio} disabled={busy} menu={() => ({ title: t('picture.param.ratio'), sections: [{ items: PICTURE_RATIOS.map((r) => ({ id: r, label: r, checked: r === draft.ratio, run: () => change({ ratio: r }) })) }] })} />
            <Chip id="picture-count" name={t('picture.param.count')} label={count(draft.count)} disabled={busy} menu={() => ({ title: t('picture.param.count'), sections: [{ items: PICTURE_COUNTS.map((n) => ({ id: String(n), label: count(n), checked: n === draft.count, run: () => change({ count: n }) })) }] })} />
          </div>
          <span className="t2v-pay">
            <button
              ref={press} type="button" className="t2v-btn fill" disabled={!ready} data-picture-draw=""
              onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }} // 同「开拍」:回车不算
            >{busy ? t('picture.sending') : t('picture.draw', { n: draft.count })}</button>
          </span>
        </div>
      </div>
    </div>
  )
}

export function mountPluginPicture(el: HTMLElement): { show(at: PictureAt | null): void; dispose(): void } {
  const tree = (at: PictureAt | null): ReactElement => <HostLocaleProvider>{at && <PictureForm key={at.sessionId} {...at} />}</HostLocaleProvider>
  const m = mountHostReact(el, tree(null))
  return { show: (at) => m.render(tree(at)), dispose: m.dispose }
}
