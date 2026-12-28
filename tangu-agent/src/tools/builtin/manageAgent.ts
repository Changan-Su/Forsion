import { protectedPersona } from '../../contracts/personaMigration.js';
import { suggestAgentName } from '../../contracts/agentNames.js';
/**
 * manage_agent —— 让运行中的 agent 自创建/改写本地 Normal Agent 定义（参考 hermes 的 skill_manage：
 * agent 沉淀「人格」为可复用资产）。落盘 `~/.tangu/agents/<slug>.md`，created_by=agent。
 *
 * mode:'host' → 仅本地 host 会话可见；云端(sandbox 强制 + hostExec=false)永不暴露。
 * 审批:create / update 是「控制面」(approvals.controlPlaneCall)—— 询问我批准 / 替我批准两档每次都问、
 * 不进「总允许」,完全放行档放过;list / delete 免批(delete 另有「不能删自己」守卫)。
 * (旧头注说「写文件经审批闸门、与 host 写工具同档」不属实:本工具不在写工具集合里,曾在所有档位免批。)
 * approval_mode 不对模型开放:审批档只归用户在设置里改;模型传了就报错、什么都不写。
 * update 时模型省略的字段一律保留原值:覆盖已有 agent 走 patchAgent —— 在按 slug 串行化的保存里现读、只改模型传了的字段
 * (旧口径从锁外预读的 existing 补省略项,预读到落盘之间用户在设置里的改动会被写回去)。
 */
import type { ToolProvider } from '../toolRegistry.js';
import { uninstallAgent } from '../../services/agentUninstall.js';
import { listAgents, getAgent, saveAgent, patchAgent, slugFromNames, isValidSlug, agentNames, AGENT_MAX_ITERATIONS_MIN, KEEP_APPROVAL_MODE, type AgentPatch, type NormalAgentDef } from '../../agents/agentRegistry.js';
import { THINKING_LEVELS } from '../../llm/modelCapabilities.js';
import { currentAgentSlug, currentDisplayAgentSlug } from '../../seams/runContext.js';
import { effectiveRemote, remoteManagementDenied } from '../../services/remoteOrigin.js';

/** 自我判定用展示身份优先:shareDefaultMemory 的 agent 其 currentAgentSlug()=xyra,拿它比对会漏拦自己。 */
const selfSlug = (): string | undefined => currentDisplayAgentSlug() || currentAgentSlug();
/** 「自己」= 当前执行身份 ∪ 委派方(ctx.subAgentDelegator):被委派的具名子代理在自己的 ALS 里跑,
 *  父代理会变成「别人」—— 不连委派方一起保护,父代理借子代理之手就能删改父代理自己(Codex 09-15 复审 #1)。 */
const isSelf = (slug: string, ctx: { subAgentDelegator?: string }): boolean =>
  slug === selfSlug() || (!!ctx.subAgentDelegator && slug === ctx.subAgentDelegator);

export const manageAgentProvider: ToolProvider = {
  id: 'builtin:manage_agent',
  tools: () => [
    {
      name: 'manage_agent',
      mode: 'host',
      deferred: true, // P0-2:1.7KB schema,低频管理面 → 按需装载
      deferHint: 'Create or update a local agent (name/persona/model).',
      definition: {
        type: 'function',
        function: {
          name: 'manage_agent',
          description:
            'Create/update/delete/list local "Normal Agents" (a reusable conversational persona = system prompt + model + tools + settings). ' +
            'When you discover a role/way of working worth reusing, use action="create" to capture it as an agent for the user to select later. ' +
            'action ∈ create | update | delete | list. Both require system_prompt. For create, omit names and slug unless requested. Forsion picks available names automatically.',
          parameters: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['create', 'update', 'delete', 'list'], description: 'The operation' },
              slug: { type: 'string', description: 'Unique agent identifier (lowercase alphanumerics and hyphens); required for update/delete. Optional for create when an English name is given; required for a Chinese-only name' },
              name: { type: 'string', description: 'Display name (required for update)' },
              name_zh: { type: 'string', description: 'Chinese name, shown when the app is in Chinese (optional)' },
              name_en: { type: 'string', description: 'English name, shown when the app is in English; no Chinese characters (optional)' },
              description: { type: 'string', description: 'One-sentence summary' },
              system_prompt: { type: 'string', description: 'The agent\'s development instructions (what to do / how to do it / what to read; required for create/update)' },
              soul: { type: 'string', description: 'Persona definition (SOUL.md; tone/values; optional)' },
              model: { type: 'string', description: 'Model id that overrides the session model (optional)' },
              tools: { type: 'array', items: { type: 'string' }, description: 'Allowlist of enabled custom/MCP tool ids (optional)' },
              thinking_level: { type: 'string', enum: [...THINKING_LEVELS], description: 'Thinking intensity (optional)' },
              max_iterations: { type: 'number', description: `Maximum loop iterations per turn (optional, at least ${AGENT_MAX_ITERATIONS_MIN}; an agent may raise its own cap but never lower it)` },
            },
            required: ['action'],
          },
        },
      },
      execute: async (args, ctx) => {
        const action = String(args.action || '');
        // 远程污点 run 只许 list(P0 第三轮 E5;审批闸同一判定先拦一道,这里兜住绕过闸的调用方)。
        const remoteDenied = effectiveRemote(ctx) ? remoteManagementDenied('manage_agent', args.action) : null;
        if (remoteDenied) return `Error: ${remoteDenied}`;
        try {
          if (action === 'list') {
            const all = await listAgents();
            if (!all.length) return '(no local agents)';
            return all.map((a) => `- ${a.slug}: ${agentNames(a).join(' / ')}${a.description ? ` — ${a.description}` : ''}`).join('\n');
          }
          if (action === 'delete') {
            const slug = String(args.slug || '');
            if (!slug) return 'Error: delete requires slug.';
            // 不能删除自己:删了再 create 同 slug = 绕过下面的人格守卫(Codex 评审 #2)。
            if (isSelf(slug, ctx)) return 'Error: you cannot delete yourself (the active agent). Ask the user to do it in Settings.';
            // 用户给它设过审批档 → 不许删:删了再 create 同 slug = 新定义没有档,激活时回落会话档,等于把用户的收紧洗掉(Codex 09-27)。
            if ((await getAgent(slug))?.approvalMode) return `Error: agent "${slug}" has an approval level set by the user, so only the user can delete it in Settings.`;
            if (!(await getAgent(slug))) return `Agent not found: ${slug}`;
            // 与名册删除同一条(services/agentUninstall):进回收站 30 天,私聊归档、移出团队、暂停用到它的自动化。
            const r = await uninstallAgent(ctx.userId, ctx.appId, slug);
            if (r.busy) return `Error: agent "${slug}" is in a two-member team that is still running; deleting it would remove that team too. Try again once the team run finishes.`;
            return r.ok ? `Deleted agent: ${slug}. It is in the trash for 30 days (the user can restore it in Settings › System › Trash); its direct chats were archived.` : `Error: agent "${slug}" cannot be deleted (the default agent, or Muse while it is on).`;
          }
          if (action === 'create' || action === 'update') {
            // 审批档只归用户(H2):schema 里已删,模型照旧传 → 报错且不落盘(同 update_session_settings 的先例)。
            // 错误语要告诉模型怎么改:捆绑技能等旧材料可能还教它传 approval_mode,别让它卡在这一步。
            if (args.approval_mode !== undefined) return 'Error: approval_mode can only be changed by the user in Settings. Nothing was saved; call again without approval_mode.';
            const unnamed = action === 'create' && ![args.name, args.name_zh, args.name_en].some(n => String(n ?? '').trim());
            if (unnamed) {
              const pick = suggestAgentName(await listAgents());
              args = { ...args, name: pick.nameZh, name_zh: pick.nameZh, name_en: pick.nameEn };
            } else if (action === 'create' && !String(args.name ?? '').trim()) {
              args = { ...args, name: String(args.name_zh ?? '').trim() || args.name_en };
            }
            if (!args.name || !args.system_prompt) return 'Error: create/update requires name and system_prompt.';
            // slug 归一必须与 saveAgent 的落盘规则一致(非法 slug → 由名字推),否则可以用
            // 大写等非法变体让守卫查不到 existing、saveAgent 却归一回自己的 slug(Codex 评审 #2)。
            const requested = args.slug ? String(args.slug) : '';
            const slug = requested && isValidSlug(requested) ? requested : slugFromNames(args.name_en, args.name);
            if (!slug) return 'Error: a Chinese-only name cannot produce a slug. Nothing was saved; call again with slug (lowercase letters, digits, hyphens).';
            const existing = await getAgent(slug);
            if (protectedPersona(slug)) return 'Error: built-in identity is read-only. Create a personal agent with a new id.';
            if (unnamed && existing) return 'Error: that id is already used. Choose a different id.';
            if (action === 'update' && !existing) return `Error: agent not found: ${slug} (use action=list to see agents).`;
            // 守卫对「某一份」agent 快照判:预读判一次(快速失败、报错顺序照旧);覆盖已有 agent 的路径在 patchAgent 里
            // 对**锁内现读**的 cur 再判一次 —— 只判预读的话,预读到落盘之间用户改了人格 / 调高了轮数,模型「原样回传」的旧 prompt、
            // 「不低于预读值」的轮数照样把用户刚改的写回去(与审批档 KEEP 同一类窗口)。
            const guard = (cur: NormalAgentDef | null): string | null => {
              // 人格主权:不能改写**自己**的人格——system_prompt/SOUL 归用户所有(create 撞自己 slug 同样拦,
              // saveAgent 对已存在 slug 是覆盖)。运行参数(model/tools/thinking 等)放行:那是自调参,不是人格漂移。
              // agent 自有的可进化层是 HARNESS.md(manage_harness)。
              if (isSelf(slug, ctx)) {
                const soulChanged = args.soul != null && String(args.soul) !== (cur?.soul || '');
                if (!cur || String(args.system_prompt) !== cur.systemPrompt || soulChanged) {
                  return 'you cannot change your own persona (system_prompt / SOUL belong to the user). You may change run parameters (model, tools, thinking_level, ...) by passing your current system_prompt back unchanged; record working methods with manage_harness instead.';
                }
              }
              // 轮数:低于下限一律拒(与 routes/agents 同口径);对**自己**只许持平或调高 —— 模型给自己写个 3,之后每回合
              // 两次工具调用就收尾,用户在会话里看不出是谁改的(09-13 导出实证)。
              if (args.max_iterations != null) {
                const want = Number(args.max_iterations);
                if (!Number.isFinite(want) || want < AGENT_MAX_ITERATIONS_MIN) return `max_iterations must be at least ${AGENT_MAX_ITERATIONS_MIN} (got ${args.max_iterations}).`;
                const now = cur?.maxIterations ?? Infinity; // 没设 = 不限:给自己加任何上限都算调低
                if (isSelf(slug, ctx) && want < now) return `an agent may not lower its own max_iterations (current ${Number.isFinite(now) ? now : 'no limit'}, requested ${want}). Keep it or raise it; only the user can lower it in Settings.`;
              }
              return null;
            };
            const refused = guard(existing);
            if (refused) return `Error: ${refused}`;
            // 只放模型**传了**的字段:省略 ≠ 清空(H2)—— buildAgentDef 对 description / model / tools / thinkingLevel 的省略项写空;
            // 轮数省略也得保留,否则 update 只改 model 就把自己的 150 清回默认,「不许自降」守卫形同虚设(Codex 09-13 #1)。
            // 省略的字段**不**从上面的预读 existing 补:从那次读到落盘之间用户可能刚在设置里收窄了工具 / 换了模型,传旧值会把它写回去
            // (09-25 审批档那条 P1 的同类窗口)。覆盖已有的走 patchAgent:在按 slug 串行化的保存里现读、只改传了的字段。
            const fields: AgentPatch = {
              name: String(args.name),
              nameZh: args.name_zh != null ? String(args.name_zh) : undefined,
              nameEn: args.name_en != null ? String(args.name_en) : undefined,
              systemPrompt: String(args.system_prompt),
              description: args.description != null ? String(args.description) : undefined,
              model: args.model != null ? String(args.model) : undefined,
              tools: Array.isArray(args.tools) ? args.tools.map((t: any) => String(t)) : undefined,
              thinkingLevel: args.thinking_level != null ? args.thinking_level : undefined,
              maxIterations: args.max_iterations != null ? Number(args.max_iterations) : undefined,
              soul: args.soul != null ? String(args.soul) : undefined,
              createdBy: 'agent',
            };
            // 审批档永不取自模型参数,也不取预读的 existing(Codex 09-25 P1):
            // · 覆盖已有 → patchAgent 用 KEEP_APPROVAL_MODE 现读现留;先读到了却在保存前被删 → mustExist 报错,不悄悄新建一个空档的。
            // · 全新 create → saveAgent + KEEP(slug 不存在 = 空档,同全新 create);预读时不存在(按「新建」批的)、保存前冒出同 slug 的
            //   → mustNotExist 报错,不把指令写进一个可能是 full-auto 的现成 Agent;模型重来一次,审批卡就会如实写
            //   「overwrites existing agent · approval tier stays …」(09-25 #5)。
            const def = existing
              ? await patchAgent(slug, (cur) => {
                const again = guard(cur);
                if (again) throw new Error(again);
                return fields;
              })
              : await saveAgent({ ...fields, slug, name: String(args.name), systemPrompt: String(args.system_prompt), approvalMode: KEEP_APPROVAL_MODE, mustNotExist: true });
            // create 撞上已有 slug = 覆盖(设计如此,见上;readonly / auto-edit 的审批卡已写「overwrites」),但完全放行档不弹卡 ——
            // 回执必须点破,否则同一个 slug 连建两个,模型两次都以为「建好了」,第一个已被悄悄替换。
            const verb = action === 'update'
              ? 'Updated agent'
              : existing ? 'Overwrote existing agent' : 'Created agent';
            const overwrote = action === 'create' && existing
              ? ' It replaced the agent that already had this slug; fields you omitted were kept from that agent. To add a separate agent, pass a different slug.'
              : '';
            return `${verb}: ${def.slug} (${def.name}).${overwrote} The user can select it in Settings or from the chat input bar.`;
          }
          return `Error: unknown action: ${action}`;
        } catch (e: any) {
          return `Error: ${e?.message || e}`;
        }
      },
    },
  ],
};
