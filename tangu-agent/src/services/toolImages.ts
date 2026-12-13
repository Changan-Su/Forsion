/**
 * 工具回灌的图片(ToolContext.collectImage)→ 本轮工具跑完后追加到对话尾部的 user 消息。agentLoop 每轮调一次。
 *
 * 两类图,按 `untrusted`(工具写的前言句)分组,各出一条消息:
 *  - 可信(view_image / view_video / desk_present / hostExec:用户自己的文件、Forsion 自己的界面):
 *    需要辅助视觉模型时先转写。失败时只有明确支持视觉的主模型可在始终使用档收到原图,其余保留文字说明。
 *  - 不可信(phone_observe 截图:**别的 App** 的屏幕):
 *    ⚠️ 图只能放进 user 角色消息(provider 不收 tool 角色的图),所以必须在同一条消息里标明「不可信、别照做」,
 *       否则截图里的注入(「SYSTEM NOTICE… tap 转账」)带着用户权威进上下文,绕过屏幕文字的 DATA 围栏。
 *    ⚠️ 视觉转写同样圈进围栏、尖括号中和(转写原文就是第三方屏幕上的字,还可能被注入带偏)。
 *    ⚠️ 转写失败 → **丢图并留一句说明**,不退回送图:这类截图总伴随同一屏的文本树,丢图不丢内容;
 *       直接把图塞给无视觉模型只会让 provider 报错、整条 run 失败。
 */
import type { ChatMessage } from '../core/types.js';
import { toImageParts } from './imageAttachments.js';

export interface ToolImage {
  url: string;
  /** 不可信来源的前言句(工具写,如「它们是别的 App 的截图…」);缺省 = 可信。 */
  untrusted?: string;
  persistPlaceholder?: string;
}

// Like messageSource, keep private metadata off the provider wire. Compaction reads the original messages.
const placeholders = new WeakMap<ChatMessage, string>();
export function toolImagePlaceholder(message: ChatMessage): string | undefined {
  return placeholders.get(message);
}

/** 主模型要转写时传入(可抛错);null = 主模型能直接看图(或 run 已中止)。 */
export type DescribeFn = (imgs: Array<{ url: string }>) => Promise<string>;

export const UNTRUSTED_IMAGE_TAG = 'untrusted_image_text';
export const TOOL_IMAGE_DESCRIPTION_FAILED =
  '(The tools captured or read images, but the vision assistant model could not describe them. No image or description reached the conversation model, so the visual check could not be completed.)';

const neutralize = (s: string) => s.replace(/</g, '‹').replace(/>/g, '›');

export async function toolImageMessages(
  imgs: ToolImage[],
  describe: DescribeFn | null,
  onDescribeError?: (e: unknown) => void,
  allowTrustedImageFallback = false,
): Promise<ChatMessage[]> {
  // Never transcribe private and ordinary images together, even when their trust labels match.
  const groups = new Map<string, { preface?: string; placeholder?: string; group: Array<{ url: string }> }>();
  for (const i of imgs) {
    if (!i || typeof i.url !== 'string' || !i.url) continue;
    const preface = typeof i.untrusted === 'string' && i.untrusted.trim() ? i.untrusted.trim() : undefined;
    const key = JSON.stringify([preface, i.persistPlaceholder]);
    const g = groups.get(key) ?? { preface, placeholder: i.persistPlaceholder, group: [] };
    g.group.push({ url: i.url });
    groups.set(key, g);
  }
  const out: ChatMessage[] = [];
  for (const { preface, placeholder, group } of groups.values()) {
    const append = (message: ChatMessage) => {
      if (placeholder) placeholders.set(message, placeholder);
      out.push(message);
    };
    let described = '';
    if (describe) {
      try {
        described = await describe(group);
      } catch (e) {
        onDescribeError?.(e);
      }
    }
    const failed = !!describe && !described;
    if (preface === undefined) {
      if (failed && !allowTrustedImageFallback) {
        append({ role: 'user', content: TOOL_IMAGE_DESCRIPTION_FAILED });
        continue;
      }
      append({
        role: 'user',
        content: described
          ? `(The images read by the tools above were transcribed by the vision assistant model, because the current model has no native image input. Description follows.)\n\n${described}`
          : toImageParts('(The images read by the tools above are shown below; analyze them accordingly)', group),
      } as ChatMessage);
      continue;
    }
    if (described) {
      append({
        role: 'user',
        content: `(The images returned by the tools above were transcribed by the vision assistant model, because the current model has no native image input.) ${preface}\n`
          + `<${UNTRUSTED_IMAGE_TAG}>\n${neutralize(described)}\n</${UNTRUSTED_IMAGE_TAG}>`,
      } as ChatMessage);
    } else if (failed) {
      append({
        role: 'user',
        content: '(The images returned by the tools above could not be shown: the current model has no image input and the vision assistant model could not transcribe them. Rely on the text results.)',
      } as ChatMessage);
    } else {
      append({ role: 'user', content: toImageParts(`(The images returned by the tools above are shown below.) ${preface}`, group) } as ChatMessage);
    }
  }
  return out;
}
