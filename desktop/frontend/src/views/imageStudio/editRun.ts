import { useApp } from '../../stores/appStore'
import { useImageStudio } from '../../stores/imageStudioStore'
import { translate } from '../../i18n'
import { editAttachments, editPrompt, type EditMode } from './aiEditing'
import { outputRatioPlan, type ImageSourceMode } from './generation'
import type { StudioImage } from './model'
import { ensureImageSession } from './session'

export interface ImageEdit { mode: EditMode; instruction: string; ratio: string; count: number; margin: number; source: ImageSourceMode; quality: string }

/** Ask the project's chat to edit these images. `wanted` is read once the chat exists: false = the user has moved on. */
export async function runImageEdit(boardId: string, images: StudioImage[], edit: ImageEdit, wanted: () => boolean = () => true): Promise<void> {
  const sessionId = await ensureImageSession(boardId)
  if (!wanted()) return
  if (useApp.getState().runningBySession[sessionId]) throw new Error(translate('imageStudio.ai.wait'))
  const plan = outputRatioPlan(images[0], edit.ratio)
  const ids = useImageStudio.getState().beginGeneration(boardId, sessionId, {
    count: edit.count, aspect: plan.aspect, ratio: plan.requested, kind: 'edit', sourceIds: images.map(image => image.id),
  })
  try {
    const source = edit.mode === 'expand' ? 'current' : edit.source
    const attachments = await editAttachments(images, edit.mode, plan.requested, edit.margin, source)
    // 不把对话带到前面:它和属性面板是同一栏的两个标签,带过去就把正在用的表单盖掉了。进度在画布占位上,
    // 细节和停止在对话标签里(面板底部那句说明写着),失败的占位上有「查看对话」。
    const sent = await useApp.getState().send(editPrompt(edit.mode, edit.instruction, plan, edit.count, source, edit.quality), attachments, undefined, undefined, undefined, sessionId)
    if (!sent) throw new Error(translate('imageStudio.ai.sendFailed'))
    useImageStudio.getState().activateGeneration(ids)
  } catch (e) {
    if (ids.length) useImageStudio.getState().failGeneration(boardId, { ids })
    throw e
  }
}
