import { isImeKeyEvent } from '@lcl/engine/ime'
import { ViewportLayer } from '../amadeus/components/Dialogs'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CircleCheck, Copy, Download, FolderInput, Loader2, Undo2, X } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
import { ipcErrorText } from '../ipcError'
import { formatRelative } from '../format/time'
import type { EngineTarget } from '../services/engine/targets'
import type { DiscoveredMcp } from '../types'
import { HUMAN_CHANGED_EVENT } from '../services/humanCollaboration'
import { applyImport, getImportPlan, holdImport, ignoreImport, releaseImport, scanImport, startImportPlan, undoImport, type ImportLedger, type ImportPlan, type ImportPlanSkill, type ImportPlanView, type ImportScan, type ImportTool } from '../services/backendService'
import './externalImport.css'

/** 从其他 AI 导入(11-03,方案 B):「我 › 画像」顶上的提示行 / 完成条 + 一张审阅单;技能库和设置里也打开同一张单。
 *  引擎侧 services/externalImport(读本机文件、整理、写、撤销);MCP 仍走 Electron discovery(导入后停用)。
 *  云端 / 远端 / 旧引擎没有这组接口:整块不出现。 */

registerMessages({
  'aiImport.title': { zh: '从其他 AI 导入', en: 'Import from other AIs' },
  'aiImport.open': { zh: '从其他 AI 导入…', en: 'Import from other AIs…' },
  'aiImport.close': { zh: '关闭', en: 'Close' },
  'aiImport.sources.sum': { zh: '先选从哪搬。下一步会整理成一条一条，你看过、勾过才写进去。', en: "Pick where to bring things from. Next, they're sorted into single items, and nothing is saved until you've looked and ticked." },
  'aiImport.sources.local': { zh: '这台电脑上', en: 'On this computer' },
  'aiImport.sources.localCount': { zh: '找到 {n} 个', en: '{n} found' },
  'aiImport.sources.none': { zh: '没找到 Claude Code、Codex、Hermes、Gemini CLI、Cursor、Windsurf', en: 'No Claude Code, Codex, Hermes, Gemini CLI, Cursor or Windsurf found' },
  'aiImport.sources.web': { zh: '网页和手机上的 AI', en: 'AIs on the web and on your phone' },
  'aiImport.sources.webNote': { zh: 'ChatGPT · Claude · Gemini · 豆包 · Kimi · DeepSeek —— 它们的记忆存在网上，Forsion 读不到，请它自己写一份', en: "ChatGPT · Claude · Gemini · Doubao · Kimi · DeepSeek keep their memory online, where Forsion can't read it. Ask them to write it out" },
  'aiImport.sources.step1': { zh: '① 把提示词发给它', en: '1. Send it this prompt' },
  'aiImport.sources.copy': { zh: '复制提示词', en: 'Copy prompt' },
  'aiImport.sources.copied': { zh: '已复制', en: 'Copied' },
  'aiImport.sources.step2': { zh: '② 把它的回复贴到这里', en: '2. Paste its reply here' },
  'aiImport.sources.paste': { zh: '粘贴 ChatGPT、Claude 等的回复…', en: 'Paste the reply from ChatGPT, Claude or another AI…' },
  'aiImport.sources.foot': { zh: '读这些文件只在这台电脑上进行，确认前什么都不写。', en: 'Files are read only on this computer. Nothing is saved until you confirm.' },
  'aiImport.sources.next': { zh: '下一步：整理 {n} 个来源', en: 'Next: sort {n} sources' },
  'aiImport.sources.nextMcp': { zh: '下一步', en: 'Next' },
  'aiImport.sources.mcp': { zh: '另有 MCP 服务器 {n} 个，不经整理，下一步直接列出', en: "Plus {n} MCP servers; they aren't sorted and are listed in the next step" },
  'aiImport.count.about': { zh: '关于你 {n} 条', en: '{n} about you' },
  'aiImport.count.rules': { zh: '偏好 {n} 份', en: '{n} preference files' },
  'aiImport.count.project': { zh: '项目记忆 {n} 条', en: '{n} project notes' },
  'aiImport.count.notes': { zh: '它的笔记 {n} 条', en: '{n} of its notes' },
  'aiImport.count.skills': { zh: '技能 {n} 个', en: '{n} skills' },
  'aiImport.cancel': { zh: '取消', en: 'Cancel' },
  'aiImport.back': { zh: '上一步', en: 'Back' },
  'aiImport.working.sum': { zh: '正在整理。可以关掉这个窗口，整理好了再打开就能看到。', en: "Sorting. You can close this window; the result will be here when you reopen it." },
  'aiImport.working.step': { zh: '拆成一条一条，分到该去的地方，和已有的对一遍…', en: 'Splitting into single items, sending each where it belongs, checking against what you already have…' },
  'aiImport.working.progress': { zh: '{done} / {total} 批', en: 'Batch {done} of {total}' },
  'aiImport.working.skills': { zh: '技能和 MCP 不经过模型，按文件直接列出', en: "Skills and MCP servers don't go through the model; they're listed straight from the files" },
  'aiImport.working.foot': { zh: '整理只读不写。', en: 'Sorting only reads; it writes nothing.' },
  'aiImport.error.noModel': { zh: '没有可用的后台模型。先在设置 › 模型里配一个，再整理。', en: 'No background model is available. Set one up in Settings › Models, then sort again.' },
  'aiImport.error.gone': { zh: '这份单过期了，请重新整理。', en: 'This list is out of date. Please sort again.' },
  'aiImport.error.failed': { zh: '没成功：{e}', en: "Didn't work: {e}" },
  'aiImport.review.sum': { zh: '整理出 {total} 项，勾了 {n} 项。每项后面写着从哪来；点文字可以改，改完再导入。', en: 'Sorted into {total} items, {n} ticked. Each shows where it came from; click the text to edit it before importing.' },
  'aiImport.review.empty': { zh: '没整理出能导入的内容。', en: 'Nothing to import was found.' },
  'aiImport.review.foot': { zh: '确认前什么都没写。导入后可以整次撤销。', en: 'Nothing has been saved yet. You can undo the whole import afterwards.' },
  'aiImport.review.import': { zh: '导入 {n} 项', en: 'Import {n} items' },
  'aiImport.group.person': { zh: '关于你', en: 'About you' },
  'aiImport.group.personDest': { zh: '→ 我 › 画像', en: '→ Me › Portrait' },
  'aiImport.group.agent': { zh: '你希望 Agent 怎么做', en: 'How you want Agents to work' },
  'aiImport.group.agentDest': { zh: '→ 我 › 协作说明', en: '→ Me › Collaboration' },
  'aiImport.group.project': { zh: '项目 {name}', en: 'Project {name}' },
  'aiImport.group.projectDest': { zh: '→ 这个项目的记忆 · {path}', en: "→ This project's memory · {path}" },
  'aiImport.group.skills': { zh: '技能', en: 'Skills' },
  'aiImport.group.skillsDest': { zh: '→ 我的技能', en: '→ My skills' },
  'aiImport.group.mcp': { zh: 'MCP 服务器', en: 'MCP servers' },
  'aiImport.group.mcpDest': { zh: '→ 导入后是停用的，要用时在 MCP 页打开', en: '→ Imported turned off; turn them on in the MCP page when you need them' },
  'aiImport.group.out': { zh: '不导入的', en: 'Not imported' },
  'aiImport.flag.merged': { zh: '几处都提到，合成一条', en: 'Mentioned in several places, merged' },
  'aiImport.flag.sensitive': { zh: '健康、财务这类信息，默认不勾', en: 'Health, money or similar; not ticked by default' },
  'aiImport.flag.known': { zh: '已经有了', en: 'Already there' },
  'aiImport.flag.conflict': { zh: '和已有的一条不一致，勾上只加不替换', en: "Doesn't match one you have; ticking adds it without replacing" },
  'aiImport.flag.forgotten': { zh: '你之前删过这条', en: 'You removed this one before' },
  'aiImport.flag.noRoom': { zh: '放不下：Agent 每轮只读画像的前 {limit} 字，勾上会落在线外', en: 'No room: agents read only the first {limit} characters of the portrait, so this would sit below the line' },
  'aiImport.group.personBudget': { zh: '还能放 {room} 字 · 勾了约 {picked} 字', en: 'Room for {room} characters · About {picked} ticked' },
  'aiImport.flag.blocked': { zh: '像是写给 AI 的命令，不能导入', en: "Looks like an instruction to an AI and can't be imported" },
  'aiImport.flag.past': { zh: '已经过去的事，要留就勾上', en: 'Already in the past; tick it to keep it' },
  'aiImport.flag.renamed': { zh: '和已有的技能同名，勾上会存成 {target}', en: 'Same name as a skill you have; ticking saves it as {target}' },
  'aiImport.flag.mentionsOther': { zh: '提到别家专有的工具或路径，可能要改', en: "Mentions another tool's own commands or paths; may need edits" },
  'aiImport.flag.tooBig': { zh: '文件太多，不能导入', en: "Too many files; can't be imported" },
  'aiImport.flag.scripts': { zh: '带 {n} 个脚本，导入时不运行', en: "Has {n} scripts; they don't run on import" },
  'aiImport.notice.persona': { zh: '这是 Hermes 的人设，以后可以用它新建一个 Agent', en: "This is Hermes's persona; later you'll be able to make an Agent from it" },
  'aiImport.notice.tooMany': { zh: '{tool} 在 {project} 里记了 {n} 条，太多了不逐条拆', en: '{tool} kept {n} notes for {project}; too many to split one by one' },
  'aiImport.notice.truncated': { zh: '贴的内容太长，只读了前面一部分，剩下的可以分开贴', en: 'The pasted text was too long, so only the first part was read. Paste the rest separately' },
  'aiImport.notice.missed': { zh: '有 {n} 段没整理成功，可以再整理一次', en: "{n} parts couldn't be sorted. You can sort again" },
  'aiImport.tool.pasted': { zh: '粘贴的回复', en: 'Pasted reply' },
  'aiImport.done.summary': { zh: '导入了 {n} 项：画像 {person} · 协作说明 {agent} · 项目记忆 {project} · 技能 {skill}', en: 'Imported {n} items: Portrait {person} · Collaboration {agent} · Project memory {project} · Skills {skill}' },
  'aiImport.done.mcpOnly': { zh: '导入了 {n} 个 MCP 服务器，是停用的，在 MCP 页打开', en: 'Imported {n} MCP servers, turned off; turn them on in the MCP page' },
  'aiImport.done.mcp': { zh: '另有 MCP {n} 个，是停用的，在 MCP 页管理（撤销不含它们）', en: "Plus {n} MCP servers, turned off; manage them in the MCP page (undo doesn't include them)" },
  'aiImport.done.mcpFailed': { zh: 'MCP 服务器没有导入，原有的 MCP 设置没有改动。{e}', en: "MCP servers weren't imported, and your existing MCP settings weren't changed. {e}" },
  'aiImport.done.skipped': { zh: '{n} 项没写：已经有了，或者放不下了', en: "{n} items weren't saved: already there, or no room left" },
  'aiImport.done.from': { zh: '来自 {sources} · {time}', en: 'From {sources} · {time}' },
  'aiImport.done.undo': { zh: '撤销这次导入', en: 'Undo this import' },
  'aiImport.done.undone': { zh: '已撤销这次导入。', en: 'This import was undone.' },
  'aiImport.done.kept': { zh: '这几条之后改过，留着了：{list}', en: 'These were changed afterwards, so they were kept: {list}' },
  'aiImport.done.finish': { zh: '完成', en: 'Done' },
  'aiImport.hint.found': { zh: '在这台电脑上的 {apps} 里找到 {n} 项没导入过的记忆、偏好或技能', en: "Found {n} memories, preferences or skills in {apps} on this computer that you haven't imported" },
  'aiImport.hint.web': { zh: '也可以从 ChatGPT、Claude 这些网页上的 AI 搬过来', en: 'You can also bring them over from web AIs like ChatGPT and Claude' },
  'aiImport.hint.ignore': { zh: '忽略', en: 'Ignore' },
  'aiImport.hint.look': { zh: '看看…', en: 'Take a look…' },
  'aiImport.row.title': { zh: '从其他 AI 搬过来', en: 'Bring it over from another AI' },
  'aiImport.join': { zh: '、', en: ', ' },
  // 导入到这个 Agent(12-18 创建页方案 I2)
  'aiImport.agent.title': { zh: '从其他 AI 导入到这个 Agent', en: 'Import into this agent' },
  'aiImport.agent.start': { zh: '从其他 AI 导入…', en: 'Import from another AI…' },
  'aiImport.agent.startHint': { zh: 'ChatGPT、Claude、DeepSeek 等', en: 'ChatGPT, Claude, DeepSeek and more' },
  'aiImport.agent.sum': { zh: '整理出 {total} 项，勾了 {n} 项。勾上的填进这一页的草稿；点「创建 Agent」之前什么都不写。', en: "Sorted into {total} items, {n} ticked. Ticked items go into this page's draft; nothing is saved until you click Create agent." },
  'aiImport.agent.empty': { zh: '没整理出能填进这一页的内容。', en: 'Nothing for this page was found.' },
  'aiImport.group.instructions': { zh: '工作指令', en: 'Instructions' },
  'aiImport.group.instructionsDest': { zh: '→ 这个 Agent 的工作指令', en: "→ This agent's instructions" },
  'aiImport.group.persona': { zh: '人格', en: 'Persona' },
  'aiImport.group.personaDest': { zh: '→ 这个 Agent 的人格', en: "→ This agent's persona" },
  'aiImport.group.agentSkillsDest': { zh: '→ 我的技能，并在这个 Agent 里勾上', en: '→ My skills, ticked for this agent' },
  'aiImport.agent.memory': { zh: '关于你的记忆也一起导入', en: 'Also import memories about you' },
  'aiImport.agent.memoryDest': { zh: '{n} 条 → 我 › 画像、项目记忆，所有 Agent 共用', en: '{n} items → Me › Portrait and project memory, shared by all agents' },
  'aiImport.agent.foot': { zh: '确认前什么都没写。', en: 'Nothing has been saved yet.' },
  'aiImport.agent.fill': { zh: '填进这一页', en: 'Fill this page' },
  'aiImport.agent.from': { zh: '来自导入 · {n} 项', en: 'From import · {n} items' },
  'aiImport.agent.fromHint': { zh: '点开改勾选', en: 'Open to change what is ticked' },
  'aiImport.agent.done': { zh: '导入了 {n} 项：工作指令 {instructions} · 人格 {persona} · 技能 {skill} · 画像 {person} · 项目记忆 {project}', en: 'Imported {n} items: Instructions {instructions} · Persona {persona} · Skills {skill} · Portrait {person} · Project memory {project}' },
  'aiImport.agent.gone': { zh: '导入单过期了（引擎重启过，或已经用过）。点「来自导入」重新整理；不想导了就在单上全不勾，再填一次。', en: 'The import list is out of date (the engine restarted, or it was already used). Click From import to sort again, or untick everything and fill again to drop it.' },
  'aiImport.agent.missed': { zh: '导入的技能和记忆', en: 'imported skills and memories' },
  'aiImport.agent.missedTick': { zh: '在这个 Agent 里勾上导入的技能', en: 'ticking the imported skills for this agent' },
  'aiImport.agent.justImported': { zh: '刚导入 · {source}', en: 'Just imported · {source}' },
  'aiImport.error.busy': { zh: '另一份整理还在进行，等它好了再试。', en: "Another sort is still running. Try again when it's done." },
  'aiImport.prompt': {
    zh: '请把你存着的关于我的记忆，以及从我们过去的对话里了解到的我，全部导出来。尽量保留我的原话，特别是我对你提过的要求和偏好。\n\n按这几类输出，顺序不变：\n## 关于我 —— 名字、所在地、工作、兴趣、长期在做的事\n## 我希望你怎么做 —— 我明确要你以后都这样做的事：语言、语气、格式、“总是…”“不要…”，以及我纠正过你的地方\n## 项目 —— 我在做的项目，每个一条：做什么、到了哪一步、定下来的决定；开头写项目名\n## 偏好 —— 口味、习惯、工作方式\n\n每条一行，格式：[YYYY-MM-DD] - 内容。不知道日期写 [unknown]。\n把整个导出放进一个代码块。最后说一句这是全部，还是还有更多。',
    en: 'Please export everything you have stored in memory about me, plus what you have learned about me from our past conversations. Keep my own words where you can, especially requests and preferences I have given you.\n\nUse these sections, in this order:\n## About me: name, location, work, interests, long-running things I do\n## How I want you to work: things I have explicitly asked you to always do, such as language, tone, format, "always..." and "never...", and places where I corrected you\n## Projects: projects I am working on, one line each with what it is, where it stands and decisions made; start with the project name\n## Preferences: tastes, habits, ways of working\n\nOne item per line, formatted as: [YYYY-MM-DD] - content. If you do not know the date, write [unknown].\nPut the whole export in one code block. At the end, say whether this is everything or there is more.',
  },
})

const TOOL_LABEL: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini CLI', hermes: 'Hermes', cursor: 'Cursor', windsurf: 'Windsurf', 'kimi-code': 'Kimi Code', zcode: 'ZCode', antigravity: 'Antigravity' }
const ECO_TOOL: Record<string, ImportTool> = { 'claude-code': 'claude-code', codex: 'codex', hermes: 'hermes' }
const FACT_MAX = 300 // 和引擎 cleanEdit 一样:超了引擎会退回原文,这里先挡住
const off = (e: any): boolean => e?.status === 404 || e?.code === 'IMPORT_LOCAL_ONLY' || e?.code === 'IMPORT_REMOTE_DENIED'

// 打开「我 › 画像」/ 技能页时扫一次,最多一分钟一次(只读文件,不经模型)
let scanCache: { key: string; at: number; data: ImportScan } | null = null
async function cachedScan(engine: EngineTarget, force = false): Promise<ImportScan> {
  const key = `${engine.key}|${engine.base}`
  if (!force && scanCache?.key === key && Date.now() - scanCache.at < 60_000) return scanCache.data
  const data = await scanImport(engine)
  scanCache = { key, at: Date.now(), data }
  return data
}
const DONE_EVENT = 'forsion:ai-import-done' // 导入 / 撤销后,画像页顶上那条重新扫

export function useToolLabel() {
  const { t } = useI18n()
  return (id: ImportTool): string => (id === 'pasted' ? t('aiImport.tool.pasted') : TOOL_LABEL[id] || id)
}

/** 「我 › 画像」顶上:最近一次导入的完成条(24 小时内、没撤销),否则有新东西时一行提示,都没有就一颗小按钮。
 *  layout="row"(首启引导「关于你」):没导入过时恒为一行「标题 + 找到什么 / 网页也能搬 + 看看」,不给「忽略」;完成条照旧。
 *  外面的容器由调用方给;读不到 / 不支持时整块不渲染(调用方的容器可以用 :empty 收起)。 */
export function ExternalImportEntry({ engine, layout = 'inline' }: { engine: EngineTarget; layout?: 'inline' | 'row' }) {
  const { t, locale } = useI18n()
  const label = useToolLabel()
  const [scan, setScan] = useState<ImportScan | null>(null)
  const [hidden, setHidden] = useState(false), [ignored, setIgnored] = useState(false)
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [undone, setUndone] = useState<ImportLedger | null>(null)
  const [open, setOpen] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const load = useCallback(async (force = false) => {
    try { const s = await cachedScan(engine, force); if (alive.current) setScan(s) }
    catch (e) { if (alive.current) { if (off(e)) setHidden(true) } }
  }, [engine.key, engine.base])
  useEffect(() => { void load(); const again = () => void load(true); window.addEventListener(DONE_EVENT, again); return () => window.removeEventListener(DONE_EVENT, again) }, [load])
  if (hidden || !scan) return null
  const sheet = open && <ExternalImportSheet engine={engine} onClose={() => setOpen(false)} />
  const show = () => { setUndone(null); setOpen(true) }
  // 导入到某个 Agent 的那笔有它自己的完成条(资料页),Space 级入口不认它
  const last = scan.last && !scan.last.agent ? scan.last : null
  const recent = last && !last.undoneAt && Date.now() - last.at < 24 * 3600_000
  const undo = async () => {
    if (!last || busy) return
    setBusy(true); setError('')
    try { const l = await undoImport(engine, last.id); if (alive.current) setUndone(l); window.dispatchEvent(new Event(HUMAN_CHANGED_EVENT)); window.dispatchEvent(new Event('forsion:skills-changed')); void load(true) }
    catch (e: any) { if (alive.current) setError(t('aiImport.error.failed', { e: e?.message || String(e) })) }
    finally { if (alive.current) setBusy(false) }
  }
  if (undone) return <>{sheet}<div className="imp-done" role="status" data-ai-import-undone><CircleCheck size={16} /><span className="grow">{t('aiImport.done.undone')}{!!undone.kept?.length && <small>{t('aiImport.done.kept', { list: undone.kept.join(t('aiImport.join')) })}</small>}</span></div></>
  if (recent && last) {
    const n = last.counts.person + last.counts.agent + last.counts.project + last.counts.skill
    return <>{sheet}<div className="imp-done" data-ai-import-done><CircleCheck size={16} />
      <span className="grow">{t('aiImport.done.summary', { n, ...last.counts })}
        <small>{t('aiImport.done.from', { sources: last.sources.map(label).join(t('aiImport.join')), time: formatRelative(last.at, { locale }) })}</small>
        {error && <small role="alert">{error}</small>}</span>
      <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void undo()}>{busy ? <Loader2 size={13} className="spin" /> : <Undo2 size={13} />} {t('aiImport.done.undo')}</button>
    </div></>
  }
  if (layout === 'row') return <>{sheet}<div className="imp-hint imp-row" data-ai-import-row><FolderInput size={16} />
    <span className="grow"><b>{t('aiImport.row.title')}</b>{scan.fresh > 0 && <small>{t('aiImport.hint.found', { n: scan.fresh, apps: scan.freshTools.map(label).join(t('aiImport.join')) })}</small>}<small>{t('aiImport.hint.web')}</small></span>
    <button type="button" className="btn ghost sm" data-ai-import-open onClick={show}><Download size={13} /> {t('aiImport.hint.look')}</button>
  </div></>
  if (scan.fresh > 0 && !ignored) return <>{sheet}<div className="imp-hint" data-ai-import-hint><FolderInput size={16} />
    <span className="grow">{t('aiImport.hint.found', { n: scan.fresh, apps: scan.freshTools.map(label).join(t('aiImport.join')) })}<small>{t('aiImport.hint.web')}</small></span>
    <button type="button" className="btn ghost sm" onClick={() => { setIgnored(true); void ignoreImport(engine).then(() => load(true)).catch(() => {}) }}>{t('aiImport.hint.ignore')}</button>
    <button type="button" className="btn ghost sm" onClick={show}><Download size={13} /> {t('aiImport.hint.look')}</button>
  </div></>
  return <>{sheet}<p className="portrait-move-entry"><button type="button" className="profile-text-action" data-ai-import-open onClick={show}>{t('aiImport.open')}</button></p></>
}

type Step = 'loading' | 'sources' | 'working' | 'review' | 'done'
/** 「填进这一页」交给创建页的东西(12-18 I2):整份单留着(点「来自导入」能改回),勾了哪些、改了哪些字、记忆那一格勾没勾。 */
export interface AgentImportFill { plan: ImportPlan; picked: string[]; edits: Record<string, string>; memory: boolean; instructions: string[]; persona: string[]; skills: ImportPlanSkill[]; memoryItems: number }
/** 审阅单的「到这个 Agent」模式:标题、分组、主按钮换掉;来源和整理两步照旧。不出 MCP;确认 = 持有这份单,不写盘。 */
export interface AgentImportTarget { kind: 'agent'; initial?: AgentImportFill | null; onFill: (fill: AgentImportFill) => void }
/** 审阅单:选来源 → 整理(后台模型,只读)→ 勾 / 改 → 导入 → 可整次撤销。技能库和设置也直接打开它;创建页带 target 打开。 */
export function ExternalImportSheet({ engine, onClose, target }: { engine: EngineTarget; onClose: () => void; target?: AgentImportTarget }) {
  const { t, locale } = useI18n()
  const toAgent = target?.kind === 'agent'
  const [memory, setMemory] = useState(target?.initial?.memory ?? true)
  const label = useToolLabel()
  const [step, setStep] = useState<Step>('loading')
  const [scan, setScan] = useState<ImportScan | null>(null)
  const [tools, setTools] = useState<Set<ImportTool>>(new Set())
  const [pasted, setPasted] = useState(''), [copied, setCopied] = useState(false)
  const [view, setView] = useState<ImportPlanView | null>(null)
  const [plan, setPlan] = useState<ImportPlan | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set()) // 条目 id / 技能 key / mcp:<生态>:<名>
  const [edits, setEdits] = useState<Record<string, string>>({}), [editing, setEditing] = useState('')
  const [mcp, setMcp] = useState<DiscoveredMcp[]>([])
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [result, setResult] = useState<{ ledger: ImportLedger; skipped: number; mcp: number; mcpError: string } | null>(null)
  const [undone, setUndone] = useState<ImportLedger | null>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  // 焦点:打开就进单里,Tab 在单里转,关掉还给打开它的那颗按钮 —— 否则焦点留在背后,Tab 能摸到背后的按钮(引导里就是「继续」)
  const boxRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    boxRef.current?.focus()
    return () => { if (opener?.isConnected) opener.focus() }
  }, [])
  const keepTab = (e: ReactKeyboardEvent): void => {
    const box = boxRef.current
    if (e.key !== 'Tab' || !box) return
    const all = [...box.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
      .filter((el) => !(el as HTMLButtonElement).disabled && !el.closest('[hidden], [inert]'))
    if (!all.length) { e.preventDefault(); return }
    const first = all[0], last = all[all.length - 1], at = document.activeElement
    if (e.shiftKey && (at === first || at === box)) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus() }
  }
  const fail = (e: any) => { if (alive.current) setError(e?.code === 'IMPORT_PLAN_GONE' ? t('aiImport.error.gone') : t('aiImport.error.failed', { e: e?.message || String(e) })) }
  const mine = (x: { target?: 'agent' } | null | undefined): boolean => (x?.target === 'agent') === toAgent // 两种模式共用引擎里那一格:只接自己模式的

  const toReview = (p: ImportPlan) => {
    setPlan(p); setEdits({}); setEditing('')
    setPicked(new Set([...p.items.filter((i) => i.checked).map((i) => i.id), ...p.skills.filter((s) => s.checked).map((s) => s.key)]))
    setStep('review')
  }
  // 打开时:整理在跑就接着看进度;刚整理好(半小时内)就直接到单上;否则选来源
  useEffect(() => {
    // MCP 走 Electron 那边扫(不经模型);只有 MCP 的人也能往下走。导入到 Agent 不出 MCP
    if (!toAgent) void window.tangu?.discoveryScan?.().then((r) => { if (alive.current) setMcp(r.mcpServers) }).catch(() => {})
    // 从创建页的「来自导入」点开:直接回到上次填进去时的那张单(单在引擎里持有着,这里不再问引擎)
    const initial = target?.initial
    if (initial) { setPlan(initial.plan); setPicked(new Set(initial.picked)); setEdits(initial.edits); setStep('review') }
    void (async () => {
      try {
        if (initial) { const s = await cachedScan(engine, true); if (alive.current) { setScan(s); setTools(new Set(s.tools.map((x) => x.id))) } return }
        const [s, v] = await Promise.all([cachedScan(engine, true), getImportPlan(engine)])
        if (!alive.current) return
        setScan(s); setTools(new Set(s.tools.map((x) => x.id)))
        if (v.state === 'running' && mine(v)) { setView(v); setStep('working') }
        else if (v.state === 'running') { setError(t('aiImport.error.busy')); setStep('sources') }
        else if (v.state === 'done' && v.plan && mine(v.plan) && Date.now() - v.plan.createdAt < 30 * 60_000) toReview(v.plan)
        else setStep('sources')
      } catch (e) { fail(e); if (alive.current) setStep('sources') }
    })()
  }, [])
  useEffect(() => {
    if (step !== 'working') return
    const timer = window.setTimeout(() => {
      void getImportPlan(engine).then((v) => {
        if (!alive.current) return
        setView(v)
        if (v.state === 'done' && v.plan && mine(v.plan)) toReview(v.plan)
        else if (v.state === 'done' && v.plan) { setError(t('aiImport.error.busy')); setStep('sources') }
        else if (v.state === 'error') { setError(v.error === 'IMPORT_NO_MODEL' ? t('aiImport.error.noModel') : t('aiImport.error.failed', { e: v.error || '' })); setStep('sources') }
      }).catch((e) => { fail(e); if (alive.current) setStep('sources') })
    }, 700)
    return () => window.clearTimeout(timer)
  }, [step, view])

  const start = async () => {
    setBusy(true); setError('')
    try {
      const v = await startImportPlan(engine, { tools: [...tools], pasted: pasted.trim() || undefined, lang: locale === 'zh' ? 'zh' : 'en', ...(toAgent ? { target: 'agent' as const } : {}) })
      // 另一个模式的整理还在跑:引擎没接这次的输入,别把那份当成自己的
      if (alive.current) { if (mine(v)) { setView(v); setStep('working') } else setError(t('aiImport.error.busy')) }
    }
    catch (e) { fail(e) } finally { if (alive.current) setBusy(false) }
  }
  const copyPrompt = () => { void navigator.clipboard?.writeText(t('aiImport.prompt')).then(() => { if (alive.current) { setCopied(true); window.setTimeout(() => alive.current && setCopied(false), 1500) } }) }
  const doImport = async () => {
    if (!plan || busy) return
    setBusy(true); setError('')
    try {
      const items = plan.items.filter((i) => picked.has(i.id) && !i.locked).map((i) => (edits[i.id] !== undefined && edits[i.id].trim() && edits[i.id] !== i.text ? { id: i.id, text: edits[i.id] } : { id: i.id }))
      const r = await applyImport(engine, { planId: plan.id, items, skills: plan.skills.filter((s) => picked.has(s.key)).map((s) => s.key) })
      const names = [...new Set(mcp.filter((m) => picked.has(`mcp:${m.ecosystem}:${m.name}`)).map((m) => m.name))]
      let mcpN = 0, mcpError = ''
      if (names.length && window.tangu?.discoveryImportMcp) { try { mcpN = (await window.tangu.discoveryImportMcp(names)).imported.length } catch (e) { mcpError = ipcErrorText(e) } } // 记忆和技能已经写了,不因它整次报失败;完成页单独说
      window.dispatchEvent(new Event(HUMAN_CHANGED_EVENT))
      if (r.ledger.counts.skill) { window.dispatchEvent(new Event('forsion:skills-changed')); window.tangu?.requestMainAction?.('skills-changed') }
      window.dispatchEvent(new Event(DONE_EVENT))
      if (alive.current) { setResult({ ...r, mcp: mcpN, mcpError }); setStep('done') }
    } catch (e) { fail(e); if (alive.current && (e as any)?.code === 'IMPORT_PLAN_GONE') setStep('sources') }
    finally { if (alive.current) setBusy(false) }
  }
  const undo = async () => {
    if (!result || busy) return
    setBusy(true); setError('')
    try { const l = await undoImport(engine, result.ledger.id); if (alive.current) setUndone(l); window.dispatchEvent(new Event(HUMAN_CHANGED_EVENT)); window.dispatchEvent(new Event('forsion:skills-changed')); window.dispatchEvent(new Event(DONE_EVENT)) }
    catch (e) { fail(e) } finally { if (alive.current) setBusy(false) }
  }
  const itemText = (i: ImportPlan['items'][number]): string => (edits[i.id]?.trim() && edits[i.id] !== i.text ? edits[i.id].trim() : i.text)
  const on = (key: string, locked: boolean): boolean => !locked && picked.has(key)
  const memoryItems = plan ? plan.items.filter((i) => (i.dest === 'person' || i.dest === 'past' || i.dest === 'project') && on(i.id, i.locked)).length : 0
  // 「填进这一页」:引擎持有这份单(只在内存里),其余交给创建页的草稿。这一步不写盘
  const fill = async () => {
    if (!plan || busy || !target) return
    setBusy(true); setError('')
    try {
      const out: AgentImportFill = { plan, picked: [...picked], edits, memory, memoryItems: memory ? memoryItems : 0,
        instructions: plan.items.filter((i) => i.dest === 'instructions' && on(i.id, i.locked)).map(itemText),
        persona: plan.items.filter((i) => i.dest === 'persona' && on(i.id, i.locked)).map(itemText),
        skills: plan.skills.filter((s) => on(s.key, s.locked)) }
      // 全不勾 = 放弃这次导入:不用再持有(单过期了也要能清掉),草稿那边会释放旧单
      if (out.instructions.length || out.persona.length || out.skills.length || out.memoryItems) await holdImport(engine, plan.id)
      if (!alive.current) { void releaseImport(engine, plan.id).catch(() => {}); return }
      target.onFill(out)
      onClose()
    } catch (e) { fail(e); if (alive.current && (e as any)?.code === 'IMPORT_PLAN_GONE') setStep('sources') }
    finally { if (alive.current) setBusy(false) }
  }
  const toggle = (key: string) => setPicked((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n })
  const counts = (x: ImportScan['tools'][number]) => (['about', 'rules', 'project', 'notes', 'skills'] as const).filter((k) => x[k]).map((k) => t(`aiImport.count.${k}`, { n: x[k] })).join(' · ')

  const sec = (title: string, dest: string, count: string, extra?: ReactNode) => <div className="imp-sec"><span>{title}</span>{dest && <small>{dest}</small>}{extra}<span className="grow" />{count && <small>{count}</small>}</div>
  const tags = (sources: string[], flag?: string | null) => <span className="imp-tags">{sources.map((s) => <span key={s} className="imp-chip">{s}</span>)}{flag && <span className="imp-flag">{flag}</span>}</span>
  const row = (key: string, opts: { text: string; sub?: string; sources: string[]; flag?: string | null; locked?: boolean; editable?: boolean }) => (
    <div key={key} className={`imp-row${opts.locked ? ' is-off' : ''}`} data-ai-import-row={key}>
      <input type="checkbox" aria-label={opts.text} checked={!opts.locked && picked.has(key)} disabled={opts.locked || busy} onChange={() => toggle(key)} />
      <span className="imp-copy">
        {opts.editable && editing === key
          ? <textarea className="imp-edit" autoFocus rows={2} maxLength={FACT_MAX} value={edits[key] ?? opts.text} onChange={(e) => setEdits((m) => ({ ...m, [key]: e.target.value }))} onBlur={() => setEditing('')} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); setEditing('') } }} />
          : opts.editable ? <button type="button" className="imp-text" onClick={() => setEditing(key)}>{edits[key] ?? opts.text}</button>
          : <span>{opts.text}</span>}
        {opts.sub && <small>{opts.sub}</small>}
        {tags(opts.sources, opts.flag)}
      </span>
    </div>)
  const itemFlag = (i: ImportPlan['items'][number]): string | null => {
    if (i.dest === 'blocked') return t('aiImport.flag.blocked')
    const f = i.flags.find((x) => x !== 'merged') ?? i.flags[0]
    if (f) return t(`aiImport.flag.${f}`, { limit: plan?.portrait?.limit ?? 2000 })
    return i.dest === 'past' ? t('aiImport.flag.past') : null
  }
  const itemRow = (i: ImportPlan['items'][number]) => row(i.id, { text: i.text, sub: i.conflictWith, sources: i.sources.map(label), flag: itemFlag(i), locked: i.locked, editable: !i.locked })

  let body: ReactNode = null, foot: ReactNode = null, sum = ''
  if (step === 'loading') body = <p className="imp-sum" role="status"><Loader2 size={13} className="spin" /></p>
  if (step === 'sources' && scan) {
    const n = tools.size + (pasted.trim() ? 1 : 0)
    sum = t('aiImport.sources.sum')
    body = <>
      {sec(t('aiImport.sources.local'), scan.tools.length ? t('aiImport.sources.localCount', { n: scan.tools.length }) : '', '')}
      {scan.tools.length || mcp.length ? scan.tools.map((x) => <label key={x.id} className="imp-tool"><input type="checkbox" checked={tools.has(x.id)} onChange={() => setTools((s) => { const m = new Set(s); if (m.has(x.id)) m.delete(x.id); else m.add(x.id); return m })} />
        <span className="imp-copy"><span><b>{label(x.id)}</b></span><small>{counts(x)}</small></span></label>)
        : <div className="imp-ais">{t('aiImport.sources.none')}</div>}
      {!!mcp.length && <div className="imp-ais">{t('aiImport.sources.mcp', { n: mcp.length })}</div>}
      {sec(t('aiImport.sources.web'), '', '')}
      <div className="imp-ais">{t('aiImport.sources.webNote')}</div>
      <div className="imp-step"><span>{t('aiImport.sources.step1')}</span><span className="grow" /><button type="button" className="btn ghost sm" onClick={copyPrompt}><Copy size={13} /> {t(copied ? 'aiImport.sources.copied' : 'aiImport.sources.copy')}</button></div>
      <div className="imp-step"><span>{t('aiImport.sources.step2')}</span></div>
      <textarea className="imp-paste" value={pasted} placeholder={t('aiImport.sources.paste')} onChange={(e) => setPasted(e.target.value)} rows={5} />
    </>
    foot = <><span className="grow">{t('aiImport.sources.foot')}</span><button type="button" className="btn ghost sm" onClick={onClose}>{t('aiImport.cancel')}</button>
      <button type="button" className="btn primary sm" disabled={(!n && !mcp.length) || busy} onClick={() => void start()}>{busy && <Loader2 size={13} className="spin" />}{n ? t('aiImport.sources.next', { n }) : t('aiImport.sources.nextMcp')}</button></>
  }
  if (step === 'working') {
    sum = t('aiImport.working.sum')
    body = <>
      <div className="imp-prog"><Loader2 size={15} className="spin ok" /><span>{t('aiImport.working.step')}</span>{!!view?.total && <small>{t('aiImport.working.progress', { done: view.done, total: view.total })}</small>}</div>
      <div className="imp-prog is-quiet"><span>{t('aiImport.working.skills')}</span></div>
    </>
    foot = <><span className="grow">{t('aiImport.working.foot')}</span><button type="button" className="btn ghost sm" onClick={onClose}>{t('aiImport.close')}</button></>
  }
  if (step === 'review' && plan && toAgent) {
    const by = (d: string) => plan.items.filter((i) => i.dest === d)
    const ratio = (list: Array<{ id: string; locked: boolean }>) => `${list.filter((i) => on(i.id, i.locked)).length} / ${list.length}`
    const page = [...by('instructions'), ...by('persona'), ...plan.skills.map((s) => ({ id: s.key, locked: s.locked }))]
    const n = page.filter((i) => on(i.id, i.locked)).length
    const out = [...by('blocked'), ...by('past')]
    const notes = plan.notices.map((x, k) => row(`notice-${k}`, { text: x.kind === 'persona' ? x.path : x.kind === 'too-many' ? t('aiImport.notice.tooMany', { tool: label(x.tool), project: x.project || x.path, n: x.count ?? 0 }) : t('aiImport.notice.truncated'), sources: [label(x.tool)], flag: x.kind === 'persona' ? t('aiImport.notice.persona') : null, locked: true }))
    if (plan.missed) notes.push(row('missed', { text: t('aiImport.notice.missed', { n: plan.missed }), sources: [], locked: true }))
    const hasMemory = plan.items.some((i) => (i.dest === 'person' || i.dest === 'project') && !i.locked) || by('past').some((i) => on(i.id, i.locked))
    sum = page.length ? t('aiImport.agent.sum', { total: page.length, n }) : t('aiImport.agent.empty')
    body = <>
      {!!by('instructions').length && <>{sec(t('aiImport.group.instructions'), t('aiImport.group.instructionsDest'), ratio(by('instructions')))}{by('instructions').map(itemRow)}</>}
      {!!by('persona').length && <>{sec(t('aiImport.group.persona'), t('aiImport.group.personaDest'), ratio(by('persona')))}{by('persona').map(itemRow)}</>}
      {!!plan.skills.length && <>{sec(t('aiImport.group.skills'), t('aiImport.group.agentSkillsDest'), ratio(plan.skills.map((s) => ({ id: s.key, locked: s.locked }))))}
        {plan.skills.map((s) => row(s.key, { text: s.name, sub: s.description, sources: [label(s.tool)], locked: s.locked,
          flag: s.flags.includes('too-big') ? t('aiImport.flag.tooBig') : s.flags.includes('renamed') ? t('aiImport.flag.renamed', { target: s.target }) : s.flags.includes('mentions-other') ? t('aiImport.flag.mentionsOther') : s.scripts ? t('aiImport.flag.scripts', { n: s.scripts }) : null }))}</>}
      {!!(out.length + notes.length) && <>{sec(t('aiImport.group.out'), '', String(out.length + notes.length))}{out.map(itemRow)}{notes}</>}
    </>
    foot = <>
      {hasMemory && <label className="imp-memory" data-ai-import-memory><input type="checkbox" checked={memory} disabled={busy} onChange={(e) => setMemory(e.target.checked)} /><span>{t('aiImport.agent.memory')}</span><small>{t('aiImport.agent.memoryDest', { n: memoryItems })}</small></label>}
      <div className="imp-foot-row"><span className="grow">{t('aiImport.agent.foot')}</span><button type="button" className="btn ghost sm" disabled={busy} onClick={() => setStep('sources')}>{t('aiImport.back')}</button>
        <button type="button" className="btn primary sm" disabled={busy || (!n && !(memory && memoryItems) && !target?.initial)} onClick={() => void fill()}>{busy && <Loader2 size={13} className="spin" />}{t('aiImport.agent.fill')}</button></div></>
  }
  if (step === 'review' && plan && !toAgent) {
    const by = (d: string) => plan.items.filter((i) => i.dest === d)
    const projects = [...new Set(by('project').map((i) => i.project!))]
    const out = [...by('blocked'), ...by('past')]
    const total = plan.items.length + plan.skills.length + mcp.length
    const n = plan.items.filter((i) => picked.has(i.id) && !i.locked).length + plan.skills.filter((s) => picked.has(s.key) && !s.locked).length + mcp.filter((m) => picked.has(`mcp:${m.ecosystem}:${m.name}`)).length
    const ratio = (list: Array<{ id: string; locked: boolean }>) => `${list.filter((i) => picked.has(i.id) && !i.locked).length} / ${list.length}`
    // 画像的账(11-09):引擎给每条估算的字数,改过的按改后的长度折算;勾上的「过去的事」也写进画像,一起算
    const room = plan.portrait?.room
    const pickedChars = plan.items.filter((i) => (i.dest === 'person' || i.dest === 'past') && picked.has(i.id) && !i.locked && i.cost !== undefined)
      .reduce((n, i) => n + i.cost! - i.text.length + (edits[i.id]?.trim() ? edits[i.id].trim().length : i.text.length), 0)
    const budget = room === undefined ? undefined : <small className={`imp-budget${pickedChars > room ? ' is-over' : ''}`} data-ai-import-budget>{t('aiImport.group.personBudget', { room, picked: pickedChars })}</small>
    sum = total ? t('aiImport.review.sum', { total, n }) : t('aiImport.review.empty')
    const notes = [
      ...plan.notices.map((x, k) => row(`notice-${k}`, { text: x.kind === 'persona' ? x.path : x.kind === 'too-many' ? t('aiImport.notice.tooMany', { tool: label(x.tool), project: x.project || x.path, n: x.count ?? 0 }) : t('aiImport.notice.truncated'), sources: [label(x.tool)], flag: x.kind === 'persona' ? t('aiImport.notice.persona') : null, locked: true })),
      ...(plan.missed ? [row('missed', { text: t('aiImport.notice.missed', { n: plan.missed }), sources: [], locked: true })] : []),
    ]
    body = <>
      {!!by('person').length && <>{sec(t('aiImport.group.person'), t('aiImport.group.personDest'), ratio(by('person')), budget)}{by('person').map(itemRow)}</>}
      {!!by('agent').length && <>{sec(t('aiImport.group.agent'), t('aiImport.group.agentDest'), ratio(by('agent')))}{by('agent').map(itemRow)}</>}
      {projects.map((p) => { const list = by('project').filter((i) => i.project === p); return <div key={p}>{sec(t('aiImport.group.project', { name: p.split(/[\\/]/).filter(Boolean).pop() || p }), t('aiImport.group.projectDest', { path: p }), ratio(list))}{list.map(itemRow)}</div> })}
      {!!plan.skills.length && <>{sec(t('aiImport.group.skills'), t('aiImport.group.skillsDest'), ratio(plan.skills.map((s) => ({ id: s.key, locked: s.locked }))))}
        {plan.skills.map((s) => row(s.key, { text: s.name, sub: s.description, sources: [label(s.tool)], locked: s.locked,
          flag: s.flags.includes('too-big') ? t('aiImport.flag.tooBig') : s.flags.includes('renamed') ? t('aiImport.flag.renamed', { target: s.target }) : s.flags.includes('mentions-other') ? t('aiImport.flag.mentionsOther') : s.scripts ? t('aiImport.flag.scripts', { n: s.scripts }) : null }))}</>}
      {!!mcp.length && <>{sec(t('aiImport.group.mcp'), t('aiImport.group.mcpDest'), `${mcp.filter((m) => picked.has(`mcp:${m.ecosystem}:${m.name}`)).length} / ${mcp.length}`)}
        {mcp.map((m) => row(`mcp:${m.ecosystem}:${m.name}`, { text: m.name, sub: m.config.command ? `${m.config.command} ${(m.config.args || []).join(' ')}` : m.config.url, sources: [label(ECO_TOOL[m.ecosystem] || m.ecosystem as ImportTool)] }))}</>}
      {!!(out.length + notes.length) && <>{sec(t('aiImport.group.out'), '', String(out.length + notes.length))}{out.map(itemRow)}{notes}</>}
    </>
    foot = <><span className="grow">{t('aiImport.review.foot')}</span><button type="button" className="btn ghost sm" disabled={busy} onClick={() => setStep('sources')}>{t('aiImport.back')}</button>
      <button type="button" className="btn primary sm" disabled={!n || busy} onClick={() => void doImport()}>{busy && <Loader2 size={13} className="spin" />}{t('aiImport.review.import', { n })}</button></>
  }
  if (step === 'done' && result) {
    const c = result.ledger.counts
    const wrote = c.person + c.agent + c.project + c.skill
    // 只勾了 MCP 又没导成:什么都没写,不摆一条打勾的「导入了 0 项」
    body = undone
      ? <div className="imp-done" role="status"><CircleCheck size={16} /><span className="grow">{t('aiImport.done.undone')}{!!undone.kept?.length && <small>{t('aiImport.done.kept', { list: undone.kept.join(t('aiImport.join')) })}</small>}</span></div>
      : !wrote && !result.skipped && result.mcpError ? null
      : <div className="imp-done" role="status" data-ai-import-result><CircleCheck size={16} /><span className="grow">{wrote || !result.mcp ? t('aiImport.done.summary', { n: wrote, ...c }) : t('aiImport.done.mcpOnly', { n: result.mcp })}
        {!!result.skipped && <small>{t('aiImport.done.skipped', { n: result.skipped })}</small>}
        {!!result.mcp && !!wrote && <small>{t('aiImport.done.mcp', { n: result.mcp })}</small>}</span>
        {!!wrote && <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void undo()}>{busy ? <Loader2 size={13} className="spin" /> : <Undo2 size={13} />} {t('aiImport.done.undo')}</button>}</div>
    foot = <><span className="grow" /><button type="button" className="btn primary sm" onClick={onClose}>{t('aiImport.done.finish')}</button></>
  }
  return createPortal(
    <ViewportLayer className="u-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="modal imp-sheet" role="dialog" aria-modal="true" aria-label={t(toAgent ? 'aiImport.agent.title' : 'aiImport.title')} data-ai-import-step={step} data-ai-import-target={toAgent ? 'agent' : undefined} ref={boxRef} tabIndex={-1}
        onKeyDown={(e) => { if (e.key === 'Escape' && !isImeKeyEvent(e) && !busy && !editing) onClose(); else keepTab(e) }}>
        <div className="modal-head"><span className="grow">{t(toAgent ? 'aiImport.agent.title' : 'aiImport.title')}</span>
          <button type="button" className="icon-btn" aria-label={t('aiImport.close')} onClick={onClose} disabled={busy}><X size={15} /></button></div>
        {sum && <p className="imp-sum">{sum}</p>}
        {error && <p className="imp-sum imp-error" role="alert">{error}</p>}
        {step === 'done' && result?.mcpError && <p className="imp-sum imp-error" role="alert" data-ai-import-mcp-error>{t('aiImport.done.mcpFailed', { e: result.mcpError })}</p>}
        <div className="imp-body">{body}</div>
        {foot && <div className={`imp-foot${toAgent && step === 'review' ? ' is-stacked' : ''}`}>{foot}</div>}
      </div>
    </ViewportLayer>, document.body)
}

// ── 导入到这个 Agent 之后(12-18 I2):新 Agent 页上的完成条 ──
// 创建页写完导入就跳去新 Agent 的资料页,这一页随即卸载:结果按 slug 记在这里,新页的配置页签顶上读它(24 小时内、本次运行内)
const agentDone = new Map<string, ImportLedger>()
export const noteAgentImport = (slug: string, ledger: ImportLedger): void => { agentDone.set(slug, ledger) }
/** 实际落地的技能(撤销时没留下的),按技能 id(local:<文件夹名>) */
export const importedSkillIds = (ledger: ImportLedger): string[] => (ledger.writes || []).flatMap((w) => (w.kind === 'skill' && w.name && !ledger.kept?.includes(w.name) ? [`local:${w.name}`] : []))

/** 「导入了 N 项…」+「撤销这次导入」。撤销只撤导入写的技能和记忆;指令 / 人格是 Agent 自己的文字了,不动。onUndone 给页面把撤掉的技能从自选名单里拿掉。 */
export function AgentImportDone({ engine, slug, onUndone }: { engine: EngineTarget; slug: string; onUndone?: (ledger: ImportLedger) => void }) {
  const { t, locale } = useI18n()
  const label = useToolLabel()
  const [ledger, setLedger] = useState(() => agentDone.get(slug) ?? null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  if (!ledger || Date.now() - ledger.at > 24 * 3600_000) return null
  if (ledger.undoneAt) return <div className="imp-done" role="status" data-ai-import-undone><CircleCheck size={16} /><span className="grow">{t('aiImport.done.undone')}{!!ledger.kept?.length && <small>{t('aiImport.done.kept', { list: ledger.kept.join(t('aiImport.join')) })}</small>}</span></div>
  const c = { instructions: ledger.counts.instructions ?? 0, persona: ledger.counts.persona ?? 0, skill: ledger.counts.skill, person: ledger.counts.person, project: ledger.counts.project }
  const written = (ledger.writes?.length ?? 0) > 0
  const undo = async () => {
    if (busy) return
    setBusy(true); setError('')
    try {
      const l = { ...ledger, ...(await undoImport(engine, ledger.id)) }
      agentDone.set(slug, l)
      window.dispatchEvent(new Event(HUMAN_CHANGED_EVENT)); window.dispatchEvent(new Event('forsion:skills-changed')); window.dispatchEvent(new Event(DONE_EVENT))
      onUndone?.(l)
      if (alive.current) setLedger(l)
    } catch (e: any) { if (alive.current) setError(t('aiImport.error.failed', { e: e?.message || String(e) })) }
    finally { if (alive.current) setBusy(false) }
  }
  return <div className="imp-done" data-ai-import-done={slug}><CircleCheck size={16} />
    <span className="grow">{t('aiImport.agent.done', { n: c.instructions + c.persona + c.skill + c.person + c.project, ...c })}
      <small>{t('aiImport.done.from', { sources: ledger.sources.map(label).join(t('aiImport.join')), time: formatRelative(ledger.at, { locale }) })}</small>
      {error && <small role="alert">{error}</small>}</span>
    {written && <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void undo()}>{busy ? <Loader2 size={13} className="spin" /> : <Undo2 size={13} />} {t('aiImport.done.undo')}</button>}
  </div>
}
