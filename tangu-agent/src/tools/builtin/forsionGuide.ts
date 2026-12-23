/**
 * forsion_guide —— Forsion 自家产品速查(Forsion Git、蓬洲云、商店、造物 / Connect、账号与积分、Clip、Unit、笔记、Muse)。
 * 只读、不用审批;按需加载(目录一行),chat 预设也放行(CHAT_PRESET_DEFERRED)。正文与按会话形态改说法见 knowledge/forsionProducts.ts。
 * 起因:用户反馈「Tangu 不知道 Forsion Git 是什么」(11-16);先做成技能(#716)到不了轻聊天和沙盒会话,改成工具。
 *
 * topic whats_new(12-18,仓谷查用户文档第 2 期):唯一会联网的一支 —— 只 GET 固定的更新动态接口(knowledge/forsionReleases.ts),
 * query 只在本地匹配;宿主沙箱里一次都不取(沙箱白名单放它进来的前提是其余几支只回固定文字)。
 * 每次返回控制在工具结果落盘阈值(outputPersist.toolOutputTokenBudget)的 85% 以内,再过一道 formatToolOutput 兜底。
 */
import type { ToolProvider } from '../toolRegistry.js';
import { forsionGuide, GUIDE_TOPICS, STATIC_GUIDE_TOPICS, type StaticGuideTopic } from '../../knowledge/forsionProducts.js';
import { whatsNew } from '../../knowledge/forsionReleases.js';
import { clientKindOf, clientNoteForReleases } from '../../knowledge/forsionClients.js';
import { effectiveRemote } from '../../services/remoteOrigin.js';
import { isHostSandboxRestricted } from '../../sandbox/hostSandboxPolicy.js';
import { formatToolOutput, toolOutputTokenBudget } from '../outputPersist.js';

/** 留给落盘阈值的余量:按 estimateTokensRough 量,外面不再包东西,15% 足够。 */
const BUDGET_SHARE = 0.85;
/** 更新动态一次最多回这么多 token;落盘阈值更小时按阈值的 85% 算。 */
const WHATS_NEW_MAX_TOKENS = 1700;
export const whatsNewBudget = (ctx: Parameters<typeof toolOutputTokenBudget>[0]): number =>
  Math.min(WHATS_NEW_MAX_TOKENS, Math.floor(toolOutputTokenBudget(ctx) * BUDGET_SHARE));

const shortStr = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

export const forsionGuideProvider: ToolProvider = {
  id: 'builtin:forsion_guide',
  tools: () => [
    {
      name: 'forsion_guide',
      deferred: true,
      // 只写「是什么」时模型会凭名字自信地编(11-16 live:桌面 Work 3 次里 2 次没查就编了「网页建仓库 + git remote add」),所以明说答之前先装载
      // 12-18 补后半句:速查没有时它会指去文档(仓谷查用户文档第 1 期);前半句「答之前先装载」原样保留
      deferHint: "Forsion's own products (Forsion Git, Penzor Cloud 蓬洲云, Store, Creations, Connect, account, Clip, Unit, Muse) are not in your training data: load this before you answer about any of them. It also says where to look up the docs.",
      definition: {
        type: 'function',
        function: {
          name: 'forsion_guide',
          description:
            "Look up Forsion's own products: what each one is, the exact UI labels to reach it (Chinese / English), and what you can or cannot do about it from this conversation and this client. " +
            "They are not in your training data: use this whenever the user asks about one of them or mentions a Forsion name you don't recognise, instead of saying you don't know or guessing. " +
            "topic whats_new searches Forsion's release notes (What's new) for recent features. When it does not cover a how-to question, it tells you where to look it up in the Forsion docs. Read-only.",
          parameters: {
            type: 'object',
            properties: {
              topic: {
                type: 'string',
                enum: [...GUIDE_TOPICS],
                description: "Only this part (default: everything except whats_new). git = Forsion Git; penzor_cloud = Penzor Cloud (蓬洲云) and sync; store; creations = Creations and Forsion Connect; account = account, membership, quota, points; other = Clip, Unit, Notes, Muse, docs; whats_new = search What's new (release notes), with query / version / lang.",
              },
              query: { type: 'string', description: 'whats_new only: one short keyword, e.g. a feature or product name. Matched case-insensitively against every release section, in Chinese and English, by the engine itself; it is never sent to forsion.net.' },
              version: { type: 'string', description: 'whats_new only: one release, e.g. "2.14.3". With query, searches only that release.' },
              lang: { type: 'string', enum: ['zh', 'en'], description: "whats_new only: language of the returned text, matching the conversation (default zh). Falls back to the other language when a release has none." },
            },
          },
        },
      },
      execute: async (args, ctx) => {
        const sandboxed = isHostSandboxRestricted(ctx);
        // 远程来源一律当认不出(steer 中途染色的也算,所以用 effectiveRemote 而不是 ctx.remote)
        const client = clientKindOf(ctx.client, effectiveRemote(ctx));
        if (args?.topic === 'whats_new') {
          const text = await whatsNew(
            { query: shortStr(args.query, 80), version: shortStr(args.version, 40), lang: args.lang === 'en' ? 'en' : 'zh' },
            { sandboxed, budget: whatsNewBudget(ctx), signal: ctx.signal, clientNote: clientNoteForReleases(client) },
          );
          return formatToolOutput(ctx, 'forsion_guide', text);
        }
        const t = typeof args?.topic === 'string' && (STATIC_GUIDE_TOPICS as readonly string[]).includes(args.topic) ? (args.topic as StaticGuideTopic) : undefined;
        // 动态 import:registry 静态 import 了本文件,这里只在执行时才要它
        const { toolAvailable } = await import('../registry.js');
        const has = (name: string): boolean => { try { return toolAvailable(name, ctx); } catch { return false; } };
        return forsionGuide({
          host: ctx.execMode === 'host',
          gitTools: has('git_status'),
          account: has('forsion_account'),
          accountAction: has('forsion_account_action'),
          marketplace: has('search_marketplace'),
          webFetch: has('web_fetch'), // 宿主沙箱里没有:那时只给文档链接
          readToolOutput: has('read_tool_output'),
          whatsNew: !sandboxed,
          client,
        }, t);
      },
    },
  ],
};
