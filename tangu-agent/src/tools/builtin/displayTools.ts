/**
 * display_file —— 让 agent 把工作区文件「展示」在桌面对话区(图片内联预览、点击放大;其它类型=可点开的文件卡片)。
 * 经 ctx.displayFile 闸:loop 即时 publish 'display_file' 事件给在线桌面端,并在 finalize 时随 assistant 消息落库。
 * 与 view_image 区别:view_image 是给**模型**"看"图(回灌上下文);display_file 是给**用户**看(不进上下文、不计费)。
 * mode 'both':host 会话发绝对路径(桌面经 readHostFile 读字节;手机 / 设备页经 unitWeb 的 /unit/hostfile 预览、/unit/hostfile/download 下载);
 * sandbox 发工作区相对路径(经 /agent/workspace/read 读)。
 */
import { deliveryHook, digest, openedDigest } from '../../services/deliveryArtifacts.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getSessionDir } from '../../sandbox/sessionSandbox.js';
import { readConfined } from '../../sandbox/confinedFs.js';
import { readWorkspaceFileRaw, scopeOf, splitPath } from '../fileWorkspace.js';
import type { ToolProvider } from '../toolRegistry.js';
import type { ToolContext } from '../toolTypes.js';
import { checkReadPath } from '../fsPolicy.js';

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
};

function mimeForName(name: string): string | undefined {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  return IMAGE_MIME[ext]; // 只标图片(供前端决定内联缩略图);其它类型由前端按文件名后缀自行判定
}

/** 私聊里卡片就是打开文件的入口,正文再写一遍路径只会多出一长串字。 */
const cardOnly = (ctx: ToolContext): string => (ctx.directChat
  ? ' The user opens the file from this card. In your message, do not write its path or a link to it unless they ask where it is.' : '');

export const displayFileProvider: ToolProvider = {
  id: 'builtin:display-file',
  tools: () => [
    {
      name: 'display_file',
      mode: 'both',
      definition: {
        type: 'function',
        function: {
          name: 'display_file',
          description:
            'Hand a requested final file to the user in this turn as a clickable file card or image preview for opening or download, including on mobile. ' +
            'Use the working directory. Reopen the final output and check its format, content and count first. ' +
            'A card request does not prove capture, execution, correct content or download. Label renders, illustrations and unverified results. ' +
            'Do not present temporary conversions or source edits as deliverables.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Workspace file path to display (relative to cwd, or absolute on local sessions).' },
            },
            required: ['path'],
          },
        },
      },
      execute: async (args, ctx): Promise<string> => {
        const rawPath = String(args.path ?? '').trim();
        if (!rawPath) return 'Error: path is required';
        if (!ctx.displayFile) return 'Error: file cards are unavailable in this session.';
        ctx.signal?.throwIfAborted();

        let sha256: string | undefined;
        if (ctx.execMode === 'host') {
          const abs = path.isAbsolute(rawPath) ? rawPath : path.resolve(ctx.cwd || process.cwd(), rawPath);
          // 契约 C4:展示 = 把文件交给用户(手机上还能下载)。凭据文件(按 realpath,软链改名同样拦)与 read_file 同一道硬拒,卡片都不发。
          const readGuard = checkReadPath(abs, ctx);
          if (!readGuard.ok) return `Error: ${readGuard.reason}`;
          try {
            const st = await fs.stat(abs);
            if (!st.isFile()) return 'Error: expected a regular file.';
            const file = await fs.open(abs, 'r');
            try {
              const opened = await file.stat();
              if (st.dev !== opened.dev || st.ino !== opened.ino || !opened.isFile()) return 'Error: file changed during verification.';
              if (opened.size && !(await file.read(Buffer.alloc(1), 0, 1, 0)).bytesRead) return 'Error: file unreadable.';
              if (deliveryHook(ctx)?.digest) {
                sha256 = await openedDigest(file);
                const current = await fs.stat(abs);
                if (current.dev !== opened.dev || current.ino !== opened.ino) return 'Error: file changed during verification.';
              }
            } finally { await file.close(); }
          } catch {
            return 'Error: file missing or unreadable. No card requested.';
          }
          ctx.signal?.throwIfAborted();
          const name = path.basename(abs);
          ctx.displayFile({ name, mime: mimeForName(name), path: abs, ...(sha256 && { sha256 }) });
          return `Local file opened for reading. Card requested for ${JSON.stringify(name)}. Download unconfirmed.${cardOnly(ctx)}`;
        }

        // Use the same workspace and aliases as read_file. A failed local read must never
        // fall through to a stale cloud copy. No workspace-wide sync side effect here.
        if (rawPath.includes('\\') || rawPath.includes('\0') || rawPath.split('/').some(part => part.trim() === '..')) {
          return 'Error: invalid workspace path.';
        }
        const parts = splitPath(rawPath);
        const name = parts.at(-1);
        const rel = parts.join('/');
        if (!name || splitPath(rel).join('/') !== rel) return 'Error: expected an unambiguous workspace file path.';
        let bytes: number | undefined;
        try {
          const dir = await getSessionDir(ctx).catch(() => null);
          ctx.signal?.throwIfAborted();
          const data = dir ? await readConfined(dir, rel)
            : (await readWorkspaceFileRaw(ctx.userId, ctx.appId, scopeOf(ctx), rel, ctx.signal))?.content;
          bytes = data?.length;
          if (data?.length && deliveryHook(ctx)?.digest) sha256 = digest(data);
        } catch (error) {
          ctx.signal?.throwIfAborted();
          if (error instanceof Error && error.name === 'AbortError') throw error;
        }
        ctx.signal?.throwIfAborted();
        if (bytes === undefined) return 'Error: workspace file missing or unreadable. No card requested.';
        ctx.displayFile({ name, mime: mimeForName(name), path: rel, ...(sha256 && { sha256 }) });
        return `Workspace readback: ${bytes} bytes. Card requested for ${JSON.stringify(rel)}. Client access and download unconfirmed.${cardOnly(ctx)}`;
      },
    },
  ],
};
