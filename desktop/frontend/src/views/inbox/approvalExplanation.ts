import type { PendingApprovalInfo } from '../../types'
import { SPOOF_RE } from '../../components/approvalText'

export type ApprovalExplanationRow = Pick<PendingApprovalInfo, 'tool' | 'preview'> & {
  args?: unknown
  purpose?: unknown
  impact?: unknown
}

/** 界面自己认出来的影响。只报「可能有」,不报「没有」:命令能写成任意形式,认不出来不等于安全。 */
export type ApprovalRisk = 'delete' | 'move' | 'write' | 'config' | 'network'

export interface ApprovalExplanation {
  /** 工具名的可显示文本。 */
  tool: string
  /** 发起审批的 Agent 自己写的用途 / 影响;没写就是空串,界面照实说没有,不替它猜。 */
  purpose: string
  impact: string
  /** 按工具名、参数和命令文本认出的影响,可以同时有几种;Agent 写了影响时也照样给。 */
  risks: ApprovalRisk[]
  /** risks 可能不全,界面要说明还可能有别的影响。risks 为空时界面本来就说无法判断。 */
  partial: boolean
  /** 批准前要核对的原文:预览,没有预览就用参数。 */
  command: string
  /** 参数里的命令和预览不一致时给出参数里的那份(批准后执行的是它);一致时为空串。 */
  argsCommand: string
  /** 原文是不是 shell 命令(决定标签写「实际命令」还是「具体操作」)。 */
  shell: boolean
}

const text = (value: unknown): string => typeof value === 'string' ? value.trim() : ''

const SPOOF_ALL_RE = new RegExp(SPOOF_RE.source, 'g')
/** 控制符、零宽和方向符写成看得见的转义,过长的空白写成 `[N spaces]`,写法同引擎的预览;引擎处理过的文本再过一遍不变。 */
const visible = (value: string): string => value
  .replace(/\r\n/g, '\n')
  .replace(SPOOF_ALL_RE, (char) => {
    const code = char.charCodeAt(0)
    return code < 0x100 ? `\\x${code.toString(16).toUpperCase().padStart(2, '0')}` : `\\u${code.toString(16).toUpperCase().padStart(4, '0')}`
  })
  .replace(/[^\S\n]{25,}/g, (blank) => ` [${blank.length} spaces] `)

const argsText = (args: unknown): string => {
  if (args && typeof args === 'object') {
    try { return JSON.stringify(args) } catch { return '' }
  }
  const raw = text(args)
  return raw === '{}' ? '' : raw
}

const argsObject = (args: unknown): Record<string, unknown> => {
  try {
    const parsed: unknown = typeof args === 'string' ? JSON.parse(args) : args
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
  } catch { return {} }
}

/** 参数里真正会跑的那段文本;取不到就给参数原文。 */
const argsPayload = (args: unknown, keys: readonly string[]): string => {
  const parsed = argsObject(args)
  for (const key of keys) {
    const value = text(parsed[key])
    if (value) return value
  }
  return argsText(args)
}

// 引擎预览的前缀和空白标记,比对时去掉,免得把同一条命令当成两条
const PREVIEW_PREFIX_RE = /^(?:⚠ Write outside the workspace · )?(?:bg)?\$ /
const BLANK_MARK = '\\d+ (?:spaces?|tabs?|× U\\+[0-9A-F]{4,6})'
const BLANK_RE = new RegExp(`(?:[^\\S\\n]|\\[${BLANK_MARK}(?: \\+ ${BLANK_MARK})*\\])+`, 'g')
const comparable = (value: string): string => visible(value).replace(BLANK_RE, ' ').trim()

const SHELL_TOOLS = new Set(['run_bash', 'run_background'])

/** 工具名本身就说明后果的,按工具名定;不在表里也不是命令的工具不猜(预览里的正文、任务描述会撞上命令词)。 */
const TOOL_RISKS: Readonly<Record<string, readonly ApprovalRisk[]>> = {
  write_file: ['write'], edit_file: ['write'], multi_edit: ['write'], apply_patch: ['write'],
  move_path: ['move', 'write'], copy_path: ['write'], delete_path: ['delete'],
  git_commit: ['write'], git_pull: ['write', 'network'], git_push: ['network'], git_publish: ['network'],
  publish_web_page: ['network'], browser_task: ['network'], browser_console: ['network'], forsion_account_action: ['network'],
  board_create: ['write'], board_edit: ['write'],
  amadeus_create_table: ['write'], amadeus_change_table: ['write'], amadeus_add_rows: ['write'], amadeus_edit_rows: ['write'], amadeus_delete_rows: ['delete'],
  update_app_settings: ['config'], update_session_settings: ['config'],
}

/** 按 action 分读写的工具,列的是只读动作。不在名单里的动作(含缺失、解析不了)一律当成会改东西。 */
const READ_ACTIONS: Readonly<Record<string, readonly string[]>> = {
  manage_agent: ['list'], manage_schedule: ['list'], manage_automation: ['list'], manage_mcp: ['list', 'check'],
  muse_space: ['read'], manage_widget: ['list', 'read'], agent_mail: ['directory', 'list', 'read'],
}
const DELETE_ACTIONS = new Set(['delete', 'remove', 'delete_record'])

const has = (table: object, key: string): boolean => Object.prototype.hasOwnProperty.call(table, key)

const toolRisks = (tool: string, row: ApprovalExplanationRow): ApprovalRisk[] => {
  if (has(READ_ACTIONS, tool)) {
    const action = text(argsObject(row.args).action)
    if (READ_ACTIONS[tool].includes(action)) return []
    return DELETE_ACTIONS.has(action) ? ['delete', 'config'] : ['config']
  }
  const risks = has(TOOL_RISKS, tool) ? [...TOOL_RISKS[tool]] : []
  if (tool === 'apply_patch' && /\*\*\* Delete File:/.test(`${text(row.preview)}\n${argsText(row.args)}`)) risks.unshift('delete')
  if (tool === 'board_edit') {
    const { ops } = argsObject(row.args)
    if (Array.isArray(ops) && ops.some((op) => op?.op === 'delete')) risks.unshift('delete')
  }
  return risks
}

// 命令词前面可以是行首、空白、管道 / 分号 / 括号 / 引号 / 路径分隔;后面同理。
// 只认常见写法:没列出来的影响不代表没有,界面靠 partial 和「无法自动判断」说明这一点。
const word = (alternatives: string): RegExp =>
  new RegExp(`(?:^|[\\s;&|(){}\`"'/\\\\])(?:${alternatives})(?:\\.exe)?(?=$|[\\s;&|(){}<>\`"'])`, 'i')
// `git -C dir -c k="a b" push`:子命令前允许一串全局选项,参数里可以夹引号段。限次数;引号段和单个普通字符的首字符互斥,回溯不会爆炸。
const git = (subcommands: string): string =>
  `git(?:\\s+-(?:"[^"\\n]*"|'[^'\\n]*'|[^\\s"'])+(?:\\s+(?!-)(?:"[^"\\n]*"|'[^'\\n]*'|[^\\s"'])+)?){0,20}\\s+(?:${subcommands})`

const DELETE_RE = word([
  'rm|rmdir|rd|del|erase|unlink|shred|trash|rimraf|remove-item|ri|prune',
  '-{0,2}delete(?:-\\w+)?|--remove-source-files',
  git('clean|branch\\s+-d|stash\\s+(?:drop|clear)|worktree\\s+remove'),
  '(?:drop|truncate)\\s+table',
].join('|'))
// `git mv` 也落在 mv 上
const MOVE_RE = word('mv|move|ren|rename|move-item|mi|rename-item|rni')
const WRITE_RE = word([
  'mv|move|cp|copy|mkdir|md|touch|tee|ln|chmod|chown|dd|truncate|install|rsync|patch|unzip|ren|rename',
  'set-content|add-content|clear-content|out-file|new-item|ni|copy-item|move-item|rename-item',
  'wget|scp|sftp|-outfile',
  'curl(?=\\s)(?:[^\\\\\\n|]|\\\\[\\s\\S]){0,2000}?\\s-(?:[#0-9fgijklnrsv]*o\\S*|-output\\S*|-remote-name\\S*)',
  '(?:sed|perl)\\s[^\\n;|&]*?-(?:i\\S*|\\w*i|-in-place\\S*)',
  'tar\\s+(?:-\\w*x\\w*|x\\w*|--extract)',
  '--fix|--write',
  git('add|am|apply|checkout|cherry-pick|clean|clone|commit|init|merge|mv|pull|rebase|reset|restore|revert|rm|stash|submodule|switch|tag|worktree'),
  '(?:npm|pnpm|yarn|bun)\\s+(?:i|install|ci|add|update|upgrade|remove|uninstall)',
  '(?:pip3?|brew|apt|apt-get|cargo|gem|go|uv)\\s+(?:install|add|get|remove|uninstall|upgrade)',
].join('|'))
const NETWORK_RE = word([
  'curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm|nc|ncat|netcat|telnet|ssh|scp|sftp|ftp|rsync',
  'gh|glab|kubectl|aws|gcloud|az|vercel|wrangler|npx|brew|apt|apt-get',
  git('push|pull|fetch|clone|publish|ls-remote|submodule'),
  'docker\\s+(?:push|pull|login|run)',
  '(?:npm|pnpm|yarn|bun)\\s+(?:i|install|ci|add|update|upgrade|publish|dlx)',
  '(?:pip3?|cargo|gem|go|uv)\\s+(?:install|add|get|publish|upgrade)',
].join('|'))
const URL_RE = /\b(?:https?|wss?|ftp):\/\/|\/dev\/(?:tcp|udp)\//i
/** 只丢输出、不落文件的重定向,先摘掉再看还有没有 `>`。 */
const HARMLESS_REDIRECT_RE = /(?:\d|&)?>{1,2}\s*(?:&\s*[\d-]|(?:\/dev\/null|\$null|nul)(?=$|[\s;&|)"'`]))/gi

const commandRisks = (command: string): ApprovalRisk[] => {
  const risks: ApprovalRisk[] = []
  if (DELETE_RE.test(command)) risks.push('delete')
  if (MOVE_RE.test(command)) risks.push('move')
  if (WRITE_RE.test(command) || command.replace(HARMLESS_REDIRECT_RE, ' ').includes('>')) risks.push('write')
  if (NETWORK_RE.test(command) || URL_RE.test(command)) risks.push('network')
  return risks
}

export function approvalExplanation(row: ApprovalExplanationRow): ApprovalExplanation {
  const tool = text(row.tool)
  const shell = SHELL_TOOLS.has(tool)
  const scanned = shell || tool === 'write_process_input'
  const preview = text(row.preview)
  const payload = scanned ? argsPayload(row.args, shell ? ['command', 'cmd', 'script'] : ['input']) : ''
  // 批准时引擎按原参数执行,预览只是展示:两份都查
  const risks = scanned ? commandRisks(`${preview}\n${payload}`) : toolRisks(tool, row)
  const differs = shell && !!preview && !!payload && comparable(preview.replace(PREVIEW_PREFIX_RE, '')) !== comparable(payload)
  return {
    tool: visible(tool) || '?',
    purpose: visible(text(row.purpose)),
    impact: visible(text(row.impact)),
    risks,
    partial: risks.length > 0 && (scanned || risks.includes('config')),
    command: visible(preview || (shell ? payload : argsText(row.args)) || tool) || '?',
    argsCommand: differs ? visible(payload) : '',
    shell,
  }
}
