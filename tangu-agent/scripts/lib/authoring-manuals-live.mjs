import { mkdtemp, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const skillId = 'local:forsion-plugin'
const path = 'references/builtin-ui.md'

async function cachedSelector(home) {
  const file = join(home, 'authoring-manuals', '2.15.19--2.16.0.json')
  const deadline = Date.now() + 10_000
  do {
    try {
      const { body } = JSON.parse(await readFile(file, 'utf8'))
      const reference = JSON.parse(body).files[`forsion-plugin/${path}`]
      const selector = reference.match(/data-attachment-strip="preview-[a-f0-9]{16}"/)?.[0]
      if (!selector) throw new Error('The cached reference is missing the published selector')
      return selector
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      await delay(100)
    }
  } while (Date.now() < deadline)
  throw new Error('The engine did not cache the desktop manual within 10 seconds')
}

function callsReadManual(ev, selector) {
  let guide
  for (const [index, call] of ev.toolArgs.entries()) {
    if (call.name !== 'use_skill' || !call.id) continue
    const args = JSON.parse(call.arguments)
    if (args.skill_id !== skillId) continue
    const resultIndex = ev.toolResults.findIndex(r => r.name === 'use_skill' && r.id === call.id && !r.isError)
    if (resultIndex < 0) continue
    const { full } = ev.toolResults[resultIndex]
    if (!args.manual_path && full.includes('Forsion documentation v2-15-19') && full.includes(path) && !full.includes(selector)) {
      guide = { index, resultIndex }
    }
    if (args.manual_path === path && guide && index > guide.index && resultIndex > guide.resultIndex &&
        full.includes(selector)) return true
  }
  return false
}

export function restoresOriginals(content) {
  const normalized = content.replace(/[\s*_`"'「」“”『』：:【】+＋]/g, '')
  return /(?:打开|开启|启用|勾选)只跑原版/.test(normalized)
    && !/(?:关闭|禁用|停用|取消勾选|不要打开|不要开启|不要启用)只跑原版|只跑原版(?:设为|切到)?(?:关|禁用|停用)/.test(normalized)
}

export async function authoringManualsLive({ run, home, workspace, ttft, tokensOf }) {
  // The harness seeds marker files at the workspace root for other scenarios.
  const cwd = await mkdtemp(join(workspace, 'manuals-'))
  const selector = await cachedSelector(home)
  const prompt = '想在 Forsion 桌面版每个聊天输入框下方的附件预览条后面加一句“发送前确认附件”。具体用哪个选择器定位这条预览？如果想一次恢复所有本体拓展改过的地方，哪个开关应该打开还是关闭？请按「打开或关闭 + 开关中文原名」写明操作。只在这里回答，别改文件。'
  const ev = await run(`live-manuals-${Date.now()}`, prompt, 300_000,
    { cwd, approvalMode: 'readonly', debugSystemPrompt: true },
    'desktop/2.15.19', () => 'reject')
  const checks = {
    completed: ev.done && !ev.error,
    discovered: !!ev.systemPrompt?.includes('## Available Skills (load on demand)') &&
      ev.systemPrompt.includes(skillId) && !ev.systemPrompt.includes(selector),
    read: callsReadManual(ev, selector),
    answer: ev.content.replaceAll("'", '"').includes(`[${selector}]`) && restoresOriginals(ev.content),
    readOnly: ev.approvals === 0 && ev.toolCalls.every(name => ['use_skill', 'search_skills', 'search_tools', 'load_tools'].includes(name))
      && !ev.clientCmds.length && !ev.uiCmds.length && !(await readdir(cwd)).length,
  }
  return {
    ok: Object.values(checks).every(Boolean),
    detail: ev.error || JSON.stringify(checks),
    output: ev.content, ttftMs: ttft(ev), tokens: tokensOf(ev), toolCalls: ev.toolCalls,
  }
}
