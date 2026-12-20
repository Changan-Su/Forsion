import { defineMainMessages, mtFor } from './mainI18n'
import type { ModeNotice } from './modeDisclosure'

defineMainMessages({
  'main.modeReview.studyName': { zh: '学习模式', en: 'Study mode' },
  'main.modeReview.add': { zh: '安装「{name}」会给 Chat 添加模式', en: 'Installing {name} adds chat modes' },
  'main.modeReview.one': { zh: '安装「{name}」会给 Chat 加一个模式', en: 'Installing {name} adds a chat mode' },
  'main.modeReview.update': { zh: '「{name}」的模式有变化', en: 'Chat mode changes in {name}' },
  'main.modeReview.where': { zh: '在输入框左下角的模式菜单里选择', en: 'Choose it from the mode menu below the message box' },
  'main.modeReview.changes': { zh: '只列新增工具。记忆、审批和指令显示新版内容。', en: 'Only new tools are listed. Memory, approval and instructions show the new settings.' },
  'main.modeReview.tools': { zh: '内置工具', en: 'Built-in tools' },
  'main.modeReview.plugin': { zh: '插件工具', en: 'Plugin tools' },
  'main.modeReview.newPlugin': { zh: '新增插件工具', en: 'New plugin tools' },
  'main.modeReview.more': { zh: '新增内置工具', en: 'New built-in tools' },
  'main.modeReview.memory': { zh: '记忆', en: 'Memory' },
  'main.modeReview.write': { zh: '可读取和写入 Agent 记忆', en: 'Can read and write agent memory' },
  'main.modeReview.read': { zh: '只能读取 Agent 记忆', en: 'Can only read agent memory' },
  'main.modeReview.approval': { zh: '审批', en: 'Approval' },
  'main.modeReview.readonly': { zh: '宿主工具只读，不能改文件或运行命令', en: 'Read-only host tools. No file edits or shell commands.' },
  'main.modeReview.edit': { zh: '遵循你的审批设置，最高可自动编辑', en: 'Follows your approval settings, up to automatic edits' },
  'main.modeReview.rules': { zh: '模式指令', en: 'Instructions' },
  'main.modeReview.contract': { zh: '查看全文', en: 'View in full' },
  'main.modeReview.info': { zh: '插件作者编写 · {size} KB', en: 'By the plugin author · {size} KB' },
  'main.modeReview.details': { zh: '技术详情', en: 'Technical details' },
  'main.modeReview.cancel': { zh: '取消', en: 'Cancel' },
  'main.modeReview.install': { zh: '确认安装', en: 'Confirm install' },
  'main.modeReview.keep': { zh: '保留 {version}', en: 'Keep {version}' },
  'main.modeReview.replace': { zh: '安装 {version}', en: 'Install {version}' },
  'main.modeReview.read_file': { zh: '读文件', en: 'Read files' },
  'main.modeReview.read_document': { zh: '读文档', en: 'Read documents' },
  'main.modeReview.search_files': { zh: '搜索文件', en: 'Search files' },
  'main.modeReview.list_dir': { zh: '查看目录', en: 'List folders' },
  'main.modeReview.web_search': { zh: '联网搜索', en: 'Search the web' },
  'main.modeReview.ask_user': { zh: '向你提问', en: 'Ask you' },
  'main.modeReview.remember': { zh: '记住信息', en: 'Remember' },
  'main.modeReview.study_record': { zh: '记录答题', en: 'Record answers' },
  'main.modeReview.study_due': { zh: '查到期复习', en: 'Check due reviews' },
})

function add<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, text = '', cls = '') {
  const el = document.createElement(tag)
  el.textContent = text
  el.className = cls
  parent.append(el)
  return el
}

function icon(parent: HTMLElement, path: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const stroke = document.createElementNS(svg.namespaceURI, 'path')
  stroke.setAttribute('d', path)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  svg.append(stroke)
  parent.prepend(svg)
}

type Review = { slug: string; rows: ModeNotice[]; slot?: string; version?: string }

// A review opened from the store belongs to that particular detail view. Never
// turn it into a floating approval if the user has already navigated away.
export function showModeReview(data: Review, reply: (approved: boolean) => void) {
  const slot = data.slot && document.querySelector<HTMLElement>(`[data-mode-slot="${CSS.escape(data.slot)}"]`)
  if (data.slot && !slot) return reply(false)
  const card = slot || document.createElement('dialog')
  if (card.classList.contains('mk-mode-review')) return reply(false)
  const lang = document.documentElement.lang.toLowerCase().startsWith('zh') ? 'zh' : 'en'
  const t = (key: string, vars?: Record<string, string>) => mtFor(lang, 'main.modeReview.' + key, vars)
  const name = card.dataset.name || (data.slug === 'forsion-study' && data.rows[0]?.key === 'study/study' ? t('studyName') : data.slug)
  const installed = card.dataset.installed
  const update = installed || data.rows.some(r => r.changed)
  const title = t(update ? 'update' : data.rows.length === 1 ? 'one' : 'add', { name })
  const content = document.createElement('div')
  card.prepend(content)
  if (data.rows.length) add(content, 'strong', title)
  else content.hidden = true
  for (const row of data.rows) {
    const group = add(content, 'section')
    const head = add(group, 'div', '', 'mk-mode-head')
    const study = row.key === 'study/study'
    icon(add(head, 'span'), study
      ? 'M2 9l10-5 10 5-10 5z M6 11v6q6 5 12 0v-6 M22 9v7'
      : 'M4 4h16v13H9l-5 4z M8 9h8 M8 13h5')
    const label = add(head, 'div')
    add(label, 'strong', row.name?.[lang] || row.key)
    add(label, 'div', t(row.changed ? 'changes' : 'where'), 'mk-mode-hint')
    const fields = add(group, 'dl')
    const field = (key: string, text = '') => {
      add(fields, 'dt', t(key))
      return add(fields, 'dd', text)
    }
    const hostLabel = row.changed ? 'more' : 'tools'
    const ownLabel = row.changed ? 'newPlugin' : 'plugin'
    const tools = (key: string, ids: string[], allowed: readonly string[]) => {
      if (!ids.length) return
      const tags = field(key)
      tags.className = 'mk-tags'
      for (const id of ids) add(tags, 'span', allowed.includes(id) ? t(id) : id).title = id
    }
    tools(hostLabel, row.host, ['read_file', 'read_document', 'search_files', 'list_dir', 'web_search', 'ask_user', 'remember'])
    tools(ownLabel, row.own, study ? ['study_record', 'study_due'] : [])
    field('memory', t(row.memory === 'agent' ? 'write' : 'read'))
    field('approval', row.approval === 'readonly' ? t('readonly') : row.approval === 'auto-edit' ? t('edit') : row.approval)
    const details = add(field('rules'), 'details')
    const summary = add(details, 'summary', t('contract'))
    icon(summary, 'M9 6l6 6-6 6')
    add(summary, 'span', t('info', { size: (new TextEncoder().encode(row.contract).length / 1024).toFixed(1) }), 'mk-mode-hint')
    add(details, 'pre', row.contract)
    const technical = add(details, 'details')
    add(technical, 'summary', t('details'))
    add(technical, 'pre', [row.key, t(hostLabel) + ' · ' + row.host.join(', '), t(ownLabel) + ' · ' + row.own.join(', '), row.settings].join('\n'))
  }
  const actions = add(card, 'div', '', 'mk-src-acts')
  const cancel = add(actions, 'button', installed ? t('keep', { version: installed }) : t('cancel'), 'btn sm')
  const accept = add(actions, 'button', installed && data.version ? t('replace', { version: data.version }) : t('install'), 'btn sm primary')
  accept.dataset.storeSourceInstall = ''
  icon(accept, 'M12 3v12m-5-5 5 5 5-5 M4 15v5h16v-5')
  card.className = 'mk-src-confirm mk-mode-review'
  card.dataset.marketCodeConfirm = card.dataset.id || ''
  cancel.type = accept.type = 'button'
  const observer = new MutationObserver(() => { if (!card.isConnected) finish(false) })
  const timeout = setTimeout(() => finish(false), 180000)
  let settled = false
  function finish(ok: boolean) {
    if (settled) return
    settled = true
    clearTimeout(timeout)
    observer.disconnect()
    document.removeEventListener('keydown', escape, true)
    if (card instanceof HTMLDialogElement) { card.close(); card.remove() }
    else {
      card.className = ''
      delete card.dataset.marketCodeConfirm
      content.remove()
      actions.remove()
    }
    reply(ok)
  }
  function escape(e: KeyboardEvent) {
    if (e.key !== 'Escape' || document.querySelector('dialog:modal')) return
    e.preventDefault()
    e.stopPropagation()
    finish(false)
  }
  cancel.onclick = () => finish(false)
  accept.onclick = e => { if (e.isTrusted && card.isConnected) finish(true) }
  if (card instanceof HTMLDialogElement) {
    card.setAttribute('aria-label', title)
    card.onclose = () => finish(false)
    document.body.append(card)
    card.showModal()
  } else {
    document.addEventListener('keydown', escape, true)
    card.scrollIntoView({ block: 'nearest' })
  }
  observer.observe(document.body, { subtree: true, childList: true })
  if (!data.rows.length) cancel.focus({ preventScroll: true })
  else {
    content.tabIndex = -1
    content.className = 'mk-mode-summary'
    content.setAttribute('aria-label', title)
    content.focus({ preventScroll: true })
  }
}
