import type { MarketCard } from '../types'

export type OfficialPluginWorkflow = 'writing' | 'learning' | 'planning' | 'visual' | 'media' | 'communication' | 'sync'

export interface PlaybookCopy {
  zh: string
  en: string
}

export interface OfficialPluginPlaybookEntry {
  id: string
  /** Matches canonical catalog ids and known market install slugs. */
  aliases?: readonly string[]
  workflow: OfficialPluginWorkflow
  name: PlaybookCopy
  painPoints: readonly PlaybookCopy[]
  upgrade: PlaybookCopy
  performance?: PlaybookCopy
}

export interface OfficialPluginWorkflowGroup {
  workflow: OfficialPluginWorkflow
  items: Array<{ entry: OfficialPluginPlaybookEntry; card: MarketCard }>
}

/**
 * A host-owned layer for user-facing market guidance. It intentionally contains no
 * runtime plugin code and stays optional so older / third-party catalog entries keep
 * the existing MarketCard rendering path.
 */
export const OFFICIAL_PLUGIN_PLAYBOOK: readonly OfficialPluginPlaybookEntry[] = [
  {
    id: 'forsion-plugin-notebook', aliases: ['notebook'], workflow: 'writing', name: { zh: 'Notebook', en: 'Notebook' },
    painPoints: [{ zh: '笔记、搜索和上次阅读位置容易脱节。', en: 'Notes, search and reading position often feel disconnected.' }],
    upgrade: { zh: '连续写作：从最近笔记继续，保留搜索上下文。', en: 'Keep writing with a resume point and the search context.' },
    performance: { zh: '长列表应按需加载，首屏不等待全部笔记。', en: 'Load long lists on demand so the first screen stays responsive.' },
  },
  {
    id: 'forsion-plugin-journal', aliases: ['journal'], workflow: 'writing', name: { zh: 'Journal', en: 'Journal' },
    painPoints: [{ zh: '日记入口摩擦高，日期和隐私边界不清。', en: 'Daily capture has too much friction and unclear date/privacy boundaries.' }],
    upgrade: { zh: '今天写一条：从当前日期直接创建可回链条目。', en: 'Write today: create a dated entry with a link back to its source.' },
    performance: { zh: '离线写入可重试，重复点击不会生成重复条目。', en: 'Offline writes should retry without creating duplicate entries.' },
  },
  {
    id: 'forsion-plugin-flashcards', aliases: ['flashcards'], workflow: 'learning', name: { zh: 'Flashcards', en: 'Flashcards' },
    painPoints: [{ zh: '复习配置复杂，卡片和原始 Note 脱节。', en: 'Review setup is complex and cards drift away from their source Notes.' }],
    upgrade: { zh: '今日复习：从当前 Note 一键制卡并回链。', en: 'Review today: create cards from the current Note with source links.' },
    performance: { zh: '复习队列增量加载，切换卡片保持即时反馈。', en: 'Load the review queue incrementally for instant card changes.' },
  },
  {
    id: 'forsion-plugin-readflow', aliases: ['readflow'], workflow: 'learning', name: { zh: 'Readflow', en: 'Readflow' },
    painPoints: [{ zh: '阅读、标注和复习分散，长文定位成本高。', en: 'Reading, annotations and review are split across tools.' }],
    upgrade: { zh: '稍后阅读：高亮、回链和未读状态放在同一条流里。', en: 'Read later: keep highlights, backlinks and unread state in one flow.' },
    performance: { zh: '长文按可视区渲染，重开时恢复阅读位置。', en: 'Render long documents by viewport and restore the reading position.' },
  },
  {
    id: 'forsion-plugin-pdf-reader', aliases: ['forsion-plugin-better-pdf', 'better-pdf', 'pdf-reader'], workflow: 'learning', name: { zh: 'PDF Reader', en: 'PDF Reader' },
    painPoints: [{ zh: 'PDF 批注和智库资料互相脱节，预览容易占满内存。', en: 'PDF annotations drift from the vault and previews can consume too much memory.' }],
    upgrade: { zh: '导入为可检索资料：批注可以回到当前 Note。', en: 'Import searchable material and send annotations back to the current Note.' },
    performance: { zh: '按需渲染页面和缩略图，缩放不重复解析整份文件。', en: 'Render pages and thumbnails on demand without reparsing the document.' },
  },
  {
    id: 'forsion-plugin-zotero', aliases: ['zotero'], workflow: 'learning', name: { zh: 'Zotero', en: 'Zotero' },
    painPoints: [{ zh: '文献元数据、PDF 和研究笔记分散，重复导入难发现。', en: 'Metadata, PDFs and research notes are split, making duplicate imports hard to spot.' }],
    upgrade: { zh: '引用到当前 Note：去重提示、来源徽标和引用回链一起出现。', en: 'Cite the current Note with duplicate hints, source badges and backlinks.' },
    performance: { zh: '批量导入分批提交，失败项目可以单独重试。', en: 'Batch imports in chunks so failed items can be retried individually.' },
  },
  {
    id: 'forsion-plugin-progress', aliases: ['progress'], workflow: 'planning', name: { zh: 'Progress', en: 'Progress' },
    painPoints: [{ zh: '只显示百分比，无法说明阻塞原因和下一步。', en: 'Percentages hide blockers and the next actionable step.' }],
    upgrade: { zh: '下一步：在进度卡片里直接显示阻塞原因和行动项。', en: 'Next step: show the blocker and the actionable item in the progress card.' },
    performance: { zh: '大列表只更新变化项，刷新不会跳回顶部。', en: 'Update changed rows only and keep the scroll position on refresh.' },
  },
  {
    id: 'forsion-plugin-meeting', aliases: ['meeting', 'diting'], workflow: 'planning', name: { zh: 'Meeting', en: 'Meeting' },
    painPoints: [{ zh: '会议记录、行动项和后续提醒散落。', en: 'Meeting notes, action items and follow-ups live in separate places.' }],
    upgrade: { zh: '从会议生成行动项，并链接到 Agent 和 Todo。', en: 'Turn meeting notes into action items linked to Agent and Todo.' },
    performance: { zh: '录入过程自动保存，恢复草稿不会重复生成行动项。', en: 'Autosave capture and make draft recovery idempotent.' },
  },
  {
    id: 'forsion-plugin-canvas', aliases: ['canvas'], workflow: 'visual', name: { zh: 'Canvas', en: 'Canvas' },
    painPoints: [{ zh: '白板内容容易失控，画布和文本知识之间缺少回链。', en: 'Boards grow unwieldy and lose links to text knowledge.' }],
    upgrade: { zh: '从 Note 打开画布，也能把选区转回 Note。', en: 'Open a board from a Note and turn a selection back into a Note.' },
    performance: { zh: '大画布按对象层级渲染，平移和缩放保持流畅。', en: 'Render large boards by object layers so pan and zoom stay smooth.' },
  },
  {
    id: 'forsion-plugin-mindmap', aliases: ['forsion-mindmap', 'mindmap'], workflow: 'visual', name: { zh: 'Mindmap', en: 'Mindmap' },
    painPoints: [{ zh: '思维导图与任务、笔记分离，键盘编辑容易被宿主抢走。', en: 'Mindmaps drift from tasks and Notes, while keyboard focus can be stolen by the host.' }],
    upgrade: { zh: '以 Space/Note 为上下文生成分支，并保留回链。', en: 'Generate branches in the current Space or Note and keep backlinks.' },
    performance: { zh: '大图分层绘制，Tab、Escape 等快捷键遵守宿主边界。', en: 'Layer large maps and respect host boundaries for Tab and Escape.' },
  },
  {
    id: 'forsion-plugin-local-backup', aliases: ['local-backup'], workflow: 'sync', name: { zh: 'Local Backup', en: 'Local Backup' },
    painPoints: [{ zh: '备份状态不透明，恢复可能覆盖新文件。', en: 'Backup state is opaque and restore can overwrite newer files.' }],
    upgrade: { zh: '恢复到新目录：先看差异，再执行可撤销恢复。', en: 'Restore to a new folder after reviewing the diff, with an undo path.' },
    performance: { zh: '增量备份跳过未变化文件，写入可中断后续作。', en: 'Skip unchanged files and resume interrupted writes.' },
  },
  {
    id: 'forsion-plugin-live3d', aliases: ['live3d'], workflow: 'media', name: { zh: 'Live3D', en: 'Live3D' },
    painPoints: [{ zh: '实时预览常与工作流上下文分离，启动成本高。', en: 'Live previews are separated from the working context and slow to start.' }],
    upgrade: { zh: '从当前 Note/Space 直接打开可复用的 Live3D 场景。', en: 'Open a reusable Live3D scene from the current Note or Space.' },
    performance: { zh: '场景资源懒加载，切换视图时释放不可见纹理。', en: 'Lazy-load scene assets and release textures for hidden views.' },
  },
  {
    id: 'forsion-video-studio', aliases: ['forsion-plugin-video-studio', 'video-studio'], workflow: 'media', name: { zh: 'Video Studio', en: 'Video Studio' },
    painPoints: [{ zh: '素材、脚本和导出结果分散，渲染失败难以续作。', en: 'Assets, scripts and exports are split, and failed renders are hard to resume.' }],
    upgrade: { zh: '从 Note 生成脚本，导出任务保留可恢复状态。', en: 'Generate a script from a Note and keep exports resumable.' },
    performance: { zh: '预览代理与导出队列分离，避免占满主窗口。', en: 'Separate preview proxies from the export queue to keep the main window responsive.' },
  },
  {
    id: 'forsion-plugin-callroom', aliases: ['callroom'], workflow: 'communication', name: { zh: 'Callroom', en: 'Callroom' },
    painPoints: [{ zh: '通话和会议信息无法沉淀到智库，加入状态不清晰。', en: 'Calls do not flow back into the vault and join state is unclear.' }],
    upgrade: { zh: '通话结束后生成可编辑会议条目和行动项。', en: 'Create an editable meeting entry and action items after a call.' },
    performance: { zh: '连接状态变化只更新局部控件，避免整页闪烁。', en: 'Update connection controls locally instead of repainting the whole page.' },
  },
  {
    id: 'forsion-plugin-wecom', aliases: ['wecom'], workflow: 'communication', name: { zh: 'WeCom', en: 'WeCom' },
    painPoints: [{ zh: '外部消息和 Forsion 会话分开，通知噪音影响工作流。', en: 'External messages are separated from Forsion sessions and notifications become noisy.' }],
    upgrade: { zh: '按 Space 路由消息，重要通知可回链到当前 Note。', en: 'Route messages by Space and link important notifications to the current Note.' },
    performance: { zh: '增量拉取与去重缓存，离线恢复不重复提醒。', en: 'Use incremental fetches and a dedupe cache to avoid repeated offline alerts.' },
  },
]

const normalized = (value: string | undefined): string => value?.trim().toLocaleLowerCase() ?? ''

export function findOfficialPluginPlaybook(card: Pick<MarketCard, 'id' | 'installSlug'> & Partial<Pick<MarketCard, 'name' | 'publisher' | 'author'>> | null | undefined): OfficialPluginPlaybookEntry | undefined {
  if (!card) return undefined
  const identity = new Set([normalized(card.id), normalized(card.installSlug)])
  const canonical = OFFICIAL_PLUGIN_PLAYBOOK.find((entry) => identity.has(normalized(entry.id)))
  if (canonical) return canonical
  const trustedOwner = card.publisher === 'official' || /forsion/i.test(card.author ?? '')
  if (!trustedOwner) return undefined
  const alias = OFFICIAL_PLUGIN_PLAYBOOK.find((entry) => (entry.aliases ?? []).some((value) => identity.has(normalized(value))))
  if (alias) return alias
  const name = normalized(card.name)
  return OFFICIAL_PLUGIN_PLAYBOOK.find((entry) => [entry.name.en, entry.name.zh].some((value) => name === normalized(value)))
}

/**
 * Join host guidance to cards that are actually installable in the current catalog.
 * Missing catalog entries stay out of the UI so the store never renders a guidance
 * card whose install action cannot work. Canonical IDs are safe on their own. Alias
 * and display-name matching requires an official publisher or a Forsion-owned author.
 */
export function groupOfficialPluginPlaybooks(catalog: readonly MarketCard[]): OfficialPluginWorkflowGroup[] {
  const available = new Map<string, MarketCard>()
  for (const item of catalog) {
    const entry = findOfficialPluginPlaybook(item)
    if (entry) {
      const current = available.get(entry.id)
      if (!current || (item.publisher === 'official' && current.publisher !== 'official')) available.set(entry.id, item)
    }
  }
  const groups = new Map<OfficialPluginWorkflow, Array<{ entry: OfficialPluginPlaybookEntry; card: MarketCard }>>()
  for (const entry of OFFICIAL_PLUGIN_PLAYBOOK) {
    const card = available.get(entry.id)
    if (!card) continue
    const list = groups.get(entry.workflow) ?? []
    list.push({ entry, card })
    groups.set(entry.workflow, list)
  }
  return [...groups.entries()].map(([workflow, items]) => ({ workflow, items }))
}

export function playbookCopy(copy: PlaybookCopy, locale: 'zh' | 'en'): string {
  return copy[locale] || copy.en || copy.zh
}

export const OFFICIAL_WORKFLOW_LABELS: Record<OfficialPluginWorkflow, PlaybookCopy> = {
  writing: { zh: '写作与整理', en: 'Writing & notes' },
  learning: { zh: '学习与阅读', en: 'Learning & reading' },
  planning: { zh: '项目与会议', en: 'Planning & meetings' },
  visual: { zh: '可视化与知识图谱', en: 'Visual knowledge' },
  media: { zh: '媒体与创作', en: 'Media & creation' },
  communication: { zh: '沟通与协作', en: 'Communication' },
  sync: { zh: '同步与可靠性', en: 'Sync & reliability' },
}
