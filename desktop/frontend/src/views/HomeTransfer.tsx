import { formatTime, formatLongDate } from '../format/time'
import { useEffect, useRef, useState } from 'react'
import { HomeDialog, HomeOption } from './HomeDialog'
import { hasBriefSource } from './briefSource'
import { homeTemplate, projectVaultTag, type HomeTemplate } from './homeFile'
import { FolderOpen, FileText, LayoutTemplate, PanelsTopLeft, Archive } from 'lucide-react'
import { getView } from '@lcl/engine'
import { registerMessages, useI18n } from '../i18n'
import { homeTarget } from '../services/engine/targets'
import { previousHome, readHomeDashboard, importHomeWidget } from '../services/backendService'
import {
  linkedSource,
  preparePublication,
  publisherScope,
  startPublishing,
  stopPublishing,
} from './homeWidgetPublisher'
import { serializeWidget } from './homeWidgetSync'
import { useWidget, type WidgetOriginal } from '../services/widgetClient'
import {
  copyRaw,
  describeTemplate,
  digest,
  inspectTemplate,
  instantiate,
  vaultCopy,
  packageOf,
  templatePrint,
  type TemplateCard,
} from './homePortable'
import { portableWidget } from '../../../../tangu-agent/src/contracts/portableWidget'

registerMessages({
  'homeSync.publish': { zh: '自动同步原件', en: 'Sync original automatically' },
  'homeSync.disclose': {
    zh: '当前智库成员将看到组件定义和今后的修改。此设备打开该智库时自动更新，不包含记录和本地操作状态。请先检查定义中的私人内容。',
    en: 'Vault members can see this definition and future edits. Updates run while this vault is open here. Excludes records and local state. Review definitions for private content.',
  },
  'homeSync.stop': { zh: '停止同步，保留已存副本', en: 'Stop syncing and keep the last copy' },
  'homeSync.unavailable': {
    zh: '含外部资源或不支持的操作，仅保留位置。',
    en: 'External resources or unsupported actions. Position only.',
  },
  'homeSync.error': {
    zh: '组件同步失败。请检查原件是否变更、智库文件是否冲突。已保存的原件不会被覆盖。',
    en: 'Sync failed. Check the original and vault for conflicts. Existing copies are preserved.',
  },
  'homeTransfer.genericName': { zh: '主页', en: 'Home' },
  'homeTransfer.store': { zh: '存入当前智库', en: 'Save to current vault' },
  'homeTransfer.sync': {
    zh: '创建独立仪表盘。启用同步后，其他设备及智库成员也能看到副本和勾选的组件原件。数据源需重新关联。',
    en: 'Create a separate dashboard. With sync enabled, other devices and vault members can see this copy and selected widget definitions. Reconnect data sources.',
  },
  'homeTransfer.storeFailed': {
    zh: '无法确认写入，请先检查当前智库中的文件。',
    en: 'Could not confirm the save. Check your vault files first.',
  },
  'homeTransfer.PositionOnlyReconnectAfterImport': {
    zh: '仅保留位置，需重新关联',
    en: 'Position only. Reconnect after import.',
  },
  'homeTransfer.IncludeTheFollowingStaticText': {
    zh: '附带以下静态文本',
    en: 'Include the following static text',
  },
  'homeTransfer.NativeWidget': { zh: '原生小组件', en: 'Native widget' },
  'homeTransfer.Content': { zh: '内容卡片', en: 'Content' },
  'homeTransfer.PluginRequired': { zh: '缺少插件', en: 'Plugin required' },
  'homeTransfer.Reconnect': { zh: '待关联', en: 'Reconnect' },
  'homeTransfer.IncludesText': { zh: '含静态文本', en: 'Includes text' },
  'homeTransfer.LastDocument': { zh: '上次打开的文档', en: 'Last document' },
  'homeTransfer.RecentFiles': { zh: '最近访问的文件', en: 'Recent files' },
  'homeTransfer.ThisWeek': { zh: '本周安排', en: 'This week' },
  'homeTransfer.OpenTasks': { zh: '未完成事项', en: 'Open tasks' },
  'homeTransfer.Export': { zh: '导出', en: 'Export' },
  'homeTransfer.RestorePreviousVersion': { zh: '恢复上一版', en: 'Restore previous version' },
  'homeTransfer.ImportHome': { zh: '导入主页', en: 'Import home' },
  'homeTransfer.HomeName': { zh: '主页名称', en: 'Home name' },
  'homeTransfer.EnterAValidUnusedName': {
    zh: '请输入有效且不重复的名称。',
    en: 'Enter a valid, unused name.',
  },
  'homeTransfer.YourCurrentHomeStaysUnchanged': {
    zh: '原主页和当前内容保持不变。',
    en: 'Your current home stays unchanged.',
  },
  'homeTransfer.CreatesACopyTheSourceStays': {
    zh: '创建独立副本，不会覆盖原文件。',
    en: 'Creates a copy. The source stays unchanged.',
  },
  'homeTransfer.YouCanEditTheLayoutAnd': {
    zh: '创建后可继续编辑布局和组件。',
    en: 'You can edit the layout and widgets later.',
  },
  'homeTransfer.ReconnectDataSourcesAfterImport': {
    zh: '数据源需要重新关联。',
    en: 'Reconnect data sources after import.',
  },
  'homeTransfer.CopiesTheOriginalSettings': {
    zh: '副本保留文件中的配置。',
    en: 'Copies the original settings.',
  },
  'homeTransfer.DownloadBackup': { zh: '下载备份', en: 'Download backup' },
  'homeTransfer.ExportTemplate': { zh: '导出模板', en: 'Export template' },
  'homeTransfer.CreateCopy': { zh: '创建副本', en: 'Create copy' },
  'homeTransfer.CreateHome': { zh: '创建主页', en: 'Create home' },
  'homeTransfer.ShareTemplate': { zh: '分享模板', en: 'Share template' },
  'homeTransfer.KeepsTheLayoutAndDisplaySettings': {
    zh: '保留布局和显示方式，移除个人记录、路径和授权。',
    en: 'Keeps the layout and display settings without records, paths or grants.',
  },
  'homeTransfer.PrivateBackup': { zh: '个人备份', en: 'Private backup' },
  'homeTransfer.IncludesOriginalSettingsAndPathsKeep': {
    zh: '保留原始配置和路径，仅供自己恢复。',
    en: 'Includes original settings and paths. Keep this file private.',
  },
  'homeTransfer.TemplateExceedsLimitsDownloadAPrivate': {
    zh: '模板超出限制，可下载个人备份。',
    en: 'Template exceeds limits. Download a private backup.',
  },
  'homeTransfer.PreviewUnavailable': { zh: '没有可预览的组件', en: 'Preview unavailable' },
  'homeTransfer.Widgets': { zh: '个组件', en: 'widgets' },
})

type Row = { card: TemplateCard; widgetId?: string }
function DynamicCandidate({
  id,
  selected,
  choose,
}: {
  id: string
  selected: boolean
  choose: (w?: WidgetOriginal) => void
}) {
  const state = useWidget(id)
  const { t } = useI18n()
  const [scope] = useState(() => publisherScope())
  const [linked, set] = useState(() => linkedSource(scope, id))
  const [stopping, stop] = useState(false)
  const [stopError, setStopError] = useState(false)
  if (state.status === 'loading' && !linked) return <small>…</small>
  const widget = state.status === 'ok' ? state.widget : undefined
  let valid = false
  try {
    if (widget && widget.createdAt && scope) valid = !!serializeWidget(widget, '0'.repeat(32))
  } catch {
    /* unsupported */
  }
  return (
    <section>
      {valid && widget ? (
        <label>
          <input type="checkbox" checked={selected} onChange={(e) => choose(e.target.checked ? widget : undefined)} />
          {t('homeSync.publish')} · {widget.title || widget.name}
        </label>
      ) : (
        <small>{t('homeSync.unavailable')}</small>
      )}
      {linked && (
        <button
          type="button"
          disabled={stopping}
          onClick={async () => {
            stop(true)
            setStopError(false)
            try {
              await stopPublishing(scope, id)
              set(undefined)
              choose()
            } catch {
              setStopError(true)
            } finally {
              stop(false)
            }
          }}
        >
          {t('homeSync.stop')}
        </button>
      )}
      {stopError && <small role="alert">{t('homeSync.error')}</small>}
      {selected && <small>{t('homeSync.disclose')}</small>}
    </section>
  )
}
function Candidate({ row, select }: { row: Row; select: (content?: string) => void }) {
  const state = useWidget(row.widgetId)
  const { t } = useI18n()
  let content = ''
  if (state.status === 'ok' && state.widget.entry === 'widget.json' && !state.widget.deletedAt) {
    try {
      content = portableWidget(state.widget.content)
    } catch {
      /* keep only a slot */
    }
  }
  if (!content && !row.card.definition) return <small>{t('homeTransfer.PositionOnlyReconnectAfterImport')}</small>
  return (
    <label>
      <input
        type="checkbox"
        checked={!!row.card.definition}
        onChange={(e) => select(e.target.checked ? content : undefined)}
      />
      {t('homeTransfer.IncludeTheFollowingStaticText')}
      <pre>{row.card.definition?.content || content}</pre>
    </label>
  )
}

const stem = (s: string) => s.replace(/(?:\.dashboard)?\.md$|(?:\.forsion-home)?\.json$/i, '')
function Preview({ rows, portable }: { rows: Row[]; portable: boolean }) {
  const { t } = useI18n()
  const captions: Record<string, string> = {
    'home-welcome': formatLongDate(Date.now()),
    'home-clock': formatTime(Date.now()),
    'home-brief': t('homeCard.brief'),
    'home-resume': t('homeTransfer.LastDocument'),
    'home-recent': t('homeTransfer.RecentFiles'),
    'home-week': t('homeTransfer.ThisWeek'),
    'home-tasks': t('homeTransfer.OpenTasks'),
  }
  return (
    <div className="home-preview">
      {rows.map(({ card: c }, i) => {
        const view = getView(c.kind)
        const label = view && (typeof view.displayName === 'function' ? view.displayName() : view.displayName)
        const Icon = view?.icon ?? (c.kind === 'slot' ? FileText : PanelsTopLeft)
        const missing = !view && !['slot', 'widget'].includes(c.kind)
        const reconnect =
          portable &&
          (c.needsSource || c.kind === 'amadeus-db' || c.kind === 'slot' || (c.kind === 'widget' && !c.definition))
        return (
          <div key={i} style={{ gridColumn: 'span ' + c.w, gridRow: 'span ' + Math.min(5, Math.max(2, c.h)) }}>
            <strong>
              <Icon size={13} />
              {label ||
                (c.kind === 'widget'
                  ? t('homeTransfer.NativeWidget')
                  : c.kind === 'slot'
                    ? t('homeTransfer.Content')
                    : c.kind)}
            </strong>
            <small>
              {missing
                ? t('homeTransfer.PluginRequired')
                : reconnect
                  ? t('homeTransfer.Reconnect')
                  : c.definition
                    ? t('homeTransfer.IncludesText')
                    : captions[c.kind]}
            </small>

            <i />
          </div>
        )
      })}
    </div>
  )
}

export function HomeTransfer({
  file,
  name,
  restore,
  blank,
  templates,
  databases,
  names,
  vault,
  storeCopy,
  muse,
  close,
  create,
  available,
}: {
  file?: File
  name?: string
  restore?: string
  blank?: boolean
  templates: { id: string; name: string }[]
  databases: string[]
  names: string[] | null
  vault: string
  storeCopy?: (base: string, text: string) => Promise<void>
  muse: boolean
  close: () => void
  available: (title: string) => boolean
  create: (name: string, text: string) => Promise<void>
}) {
  const { t } = useI18n()
  const exporting = !!name && !restore
  const json = !!file && /\.json$/i.test(file.name)
  const builtin = !file && !name
  const [template, choose] = useState<HomeTemplate>(blank ? 'blank' : 'today')
  const [dbPath, bind] = useState(databases[0] || '')
  const [rows, show] = useState<Row[]>()
  const [error, fail] = useState(false)
  const [busy, mark] = useState(false)
  const [print, setPrint] = useState<ReturnType<typeof templatePrint>>()
  const [raw, remember] = useState('')
  const [output, setOutput] = useState<'share' | 'vault' | 'backup'>('share')
  const backup = output === 'backup'
  const syncing = output === 'vault'
  const [edited, rename] = useState<string>()
  const [revision, retry] = useState(0)
  const [checking, check] = useState(false)
  const saving = useRef(false)
  const base = stem(name || file?.name || '') || templates.find((x) => x.id === template)?.name || t('homeFiles.New')
  const seed =
    base
      .replace(/[^\p{L}\p{N}_ -]/gu, ' ')
      .trim()
      .slice(0, 56) || t('homeFiles.New')
  let suggestion = seed
  for (let i = 2; names?.some((n) => n.toLowerCase() === suggestion.toLowerCase() + '.dashboard.md'); i++)
    suggestion = seed + ' ' + i
  const title = (edited ?? suggestion).trim()
  const calendar = !!getView('home-tasks')
  const brief = !!getView('home-brief')
  const project = template === 'project'
  const ready =
    (!project || databases.includes(dbPath)) && (!builtin || blank || templates.some((item) => item.id === template))
  useEffect(() => {
    let active = true
    show(undefined)
    remember('')
    setPrint(undefined)
    fail(false)
    void (async () => {
      if (!ready) return
      if (file && file.size > 1024 * 1024) throw Error()
      if (json && file) {
        const pack = await inspectTemplate(await file.text())
        for (const c of pack.cards)
          if (c.definition && portableWidget(c.definition.content) !== c.definition.content) throw Error()
        if (active) { setPrint(pack.print); show(pack.cards.map((card) => ({ card }))) }
        return
      }
      let text = ''
      if (name) {
        const page = await (restore ? previousHome(homeTarget(), name) : readHomeDashboard(homeTarget(), 'human', name))
        if (!page || (restore && page.version !== restore)) throw Error()
        text = page.text
      } else if (file) text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      else
        text = homeTemplate(template, undefined, {
          calendar,
          muse: brief && !blank && await hasBriefSource(muse),
          dbPath,
          vaultTag: project ? await projectVaultTag(vault) : undefined,
        })
      if (!active) return
      remember(text)
      try {
        setPrint(templatePrint(text))
        show(describeTemplate(text))
      } catch {
        if (!exporting) copyRaw(text)
        show([])
      }
    })().catch(() => {
      if (active) fail(true)
    })
    return () => {
      active = false
    }
  }, [file, name, restore, json, template, calendar, brief, muse, dbPath, vault, project, ready, exporting, revision])
  const save = async () => {
    if (exporting || saving.current || !rows || !available(title) || !ready) return
    rename(title)
    saving.current = true
    mark(true)
    fail(false)
    try {
      if (json) {
        const pack = packageOf(rows.map((r) => r.card), print)
        instantiate(pack)
        const copies = new Map<number, string>()
        const keys: string[] = []
        for (const [i, c] of pack.cards.entries()) {
          if (!c.definition) continue
          const key = 'home.import.' + (await digest(c.definition.sha256 + '/' + i))
          const token = sessionStorage.getItem(key) || crypto.randomUUID()
          sessionStorage.setItem(key, token)
          keys.push(key)
          if (!available(title)) throw Error()
          const r = await importHomeWidget(homeTarget(), c.definition.content, token)
          copies.set(i, r.id)
        }
        await create(title, instantiate(pack, copies))
        keys.forEach((key) => sessionStorage.removeItem(key))
      } else {
        if (restore && name && (await previousHome(homeTarget(), name))?.version !== restore) throw Error()
        await create(
          title,
          project
            ? homeTemplate('project', undefined, {
                calendar,
                muse: raw.includes('type: home-brief'),
                dbPath,
                project: title,
                vaultTag: await projectVaultTag(vault),
              })
            : copyRaw(raw),
        )
      }
      close()
    } catch {
      fail(true)
    } finally {
      saving.current = false
      mark(false)
    }
  }
  let data = backup ? raw : ''
  if (exporting && rows?.length && !backup) {
    try {
      const value = JSON.stringify(
        packageOf(rows.map((r) => (syncing ? { ...r.card, definition: undefined } : r.card)), print),
      )
      if (new Blob([value]).size <= 1024 * 1024) data = value
    } catch {
      /* private backup remains available */
    }
  }
  const [links, setLinks] = useState<Record<string, WidgetOriginal>>({})
  const [syncError, reportSync] = useState(false)
  const copyName = t('homeTransfer.genericName')
  const store = async () => {
    if (!storeCopy || !data || saving.current) return
    saving.current = true
    mark(true)
    try {
      const linked = new Map<number, string>()
      reportSync(false)
      const scope = publisherScope()
      const prepared = new Map<string, Awaited<ReturnType<typeof preparePublication>>>()
      try {
        for (const [i, r] of (rows ?? []).entries()) {
          if (r.widgetId && links[r.widgetId]) {
            const result = prepared.get(r.widgetId) ?? (await preparePublication(scope, r.widgetId, links[r.widgetId]))
            prepared.set(r.widgetId, result)
            linked.set(i, result.key)
          }
        }
      } catch {
        reportSync(true)
        return
      }
      await storeCopy(copyName, await vaultCopy(data, linked))
      const results = await Promise.allSettled([...prepared].map(([id, result]) => startPublishing(scope, id, result)))
      if (results.some((r) => r.status === 'rejected')) {
        const { panelToast } = await import('../components/PanelNotice')
        panelToast(t('homeSync.paused'), true)
      }
      close()
    } catch {
      fail(true)
    } finally {
      saving.current = false
      mark(false)
    }
  }
  const filename = syncing ? copyName + '.dashboard.md' : backup ? name : 'Home.forsion-home.json'
  const heading = exporting
    ? t('homeTransfer.Export') + '「' + base + '」'
    : restore
      ? t('homeTransfer.RestorePreviousVersion')
      : file
        ? t('homeTransfer.ImportHome')
        : t(blank ? 'homeFiles.blank' : 'homeFiles.from')
  const field = (
    <>
      <label className="home-field">
        {t('homeTransfer.HomeName')}
        <input
          disabled={busy}
          maxLength={64}
          value={edited ?? suggestion}
          onChange={(e) => rename(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void save()
            }
          }}
        />
        {names && !busy && !available(title) && <small role="alert">{t('homeTransfer.EnterAValidUnusedName')}</small>}
      </label>
      <div className="home-folder">
        <FolderOpen size={16} />
        {t('homeFiles.MyDashboards')}
      </div>
      <small>
        {restore
          ? t('homeTransfer.YourCurrentHomeStaysUnchanged')
          : file
            ? t('homeTransfer.CreatesACopyTheSourceStays')
            : t('homeTransfer.YouCanEditTheLayoutAnd')}
      </small>
    </>
  )
  return (
    <HomeDialog
      title={heading}
      close={close}
      busy={busy}
      kind={'home-transfer ' + (!exporting && !restore && !blank ? 'home-wide' : '')}
      hint={
        exporting
          ? filename
          : restore
            ? base
            : json
              ? t('homeTransfer.ReconnectDataSourcesAfterImport')
              : file
                ? t('homeTransfer.CopiesTheOriginalSettings')
                : null
      }
      action={
        exporting ? (
          syncing ? (
            <button className="home-primary" disabled={!data || checking || busy} onClick={() => void store()}>
              {t('homeTransfer.store')}
            </button>
          ) : data && !checking ? (
            <a
              className="home-primary"
              href={'data:application/octet-stream;charset=utf-8,' + encodeURIComponent(data)}
              download={filename}
              onClick={() => setTimeout(close, 0)}
            >
              {backup ? t('homeTransfer.DownloadBackup') : t('homeTransfer.ExportTemplate')}
            </a>
          ) : null
        ) : (
          <button
            className="home-primary"
            disabled={!rows || busy || !available(title) || !ready}
            onClick={() => void save()}
          >
            {file || restore ? t('homeTransfer.CreateCopy') : t('homeTransfer.CreateHome')}
          </button>
        )
      }
    >
      {syncError && syncing && <p role="alert">{t('homeSync.error')}</p>}
      {error && (
        <p role="alert">
          {t(syncing ? 'homeTransfer.storeFailed' : 'homeFiles.CheckTheEngineFile')}{' '}
          {!rows && <button onClick={() => retry((n) => n + 1)}>{t('homeFiles.Refresh')}</button>}
        </p>
      )}
      {!rows && !error && ready && <small>…</small>}
      {exporting && rows ? (
        <fieldset disabled={checking || busy}>
          {!!rows.length && (
            <HomeOption
              selected={output === 'share'}
              onClick={() => setOutput('share')}
              icon={<LayoutTemplate size={16} />}
              title={t('homeTransfer.ShareTemplate')}
              detail={t('homeTransfer.KeepsTheLayoutAndDisplaySettings')}
            />
          )}
          {storeCopy && !!rows.length && (
            <HomeOption
              selected={syncing}
              icon={<FolderOpen size={16} />}
              title={t('homeTransfer.store')}
              detail={t('homeTransfer.sync')}
              onClick={() => setOutput('vault')}
            />
          )}
          <HomeOption
            selected={backup}
            onClick={() => setOutput('backup')}
            icon={<Archive size={16} />}
            title={t('homeTransfer.PrivateBackup')}
            detail={t('homeTransfer.IncludesOriginalSettingsAndPathsKeep')}
          />
          {!backup &&
            rows.map(
              (row, i) =>
                row.widgetId &&
                (syncing ? (
                  <DynamicCandidate
                    key={i}
                    id={row.widgetId}
                    selected={!!links[row.widgetId]}
                    choose={(widget) =>
                      setLinks((prev) => {
                        const copy = { ...prev }
                        if (widget) copy[widget.id] = widget
                        else delete copy[row.widgetId!]
                        return copy
                      })
                    }
                  />
                ) : (
                  <Candidate
                    key={i}
                    row={row}
                    select={async (content) => {
                      check(true)
                      try {
                        const definition = content ? { content, sha256: await digest(content) } : undefined
                        show((prev) => prev?.map((r, j) => (i === j ? { ...r, card: { ...r.card, definition } } : r)))
                      } catch {
                        fail(true)
                      } finally {
                        check(false)
                      }
                    }}
                  />
                )),
            )}
          {!backup && !data && <p role="alert">{t('homeTransfer.TemplateExceedsLimitsDownloadAPrivate')}</p>}
        </fieldset>
      ) : (
        !exporting &&
        (restore || blank ? (
          field
        ) : (
          <div className="home-split">
            {rows?.length ? (
              <Preview rows={rows} portable={json} />
            ) : (
              <small>{rows ? t('homeTransfer.PreviewUnavailable') : ''}</small>
            )}
            <section>
              {builtin ? (
                <label className="home-field">
                  {t('homeFiles.Template')}
                  <select
                    disabled={busy}
                    value={template}
                    onChange={(e) => {
                      show(undefined)
                      choose(e.target.value as HomeTemplate)
                    }}
                  >
                    {templates.map((x) => (
                      <option value={x.id} key={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <strong>{base}</strong>
              )}
              {project && (
                <label className="home-field">
                  {t('homeFiles.Database')}
                  <select
                    disabled={busy}
                    value={dbPath}
                    onChange={(e) => {
                      show(undefined)
                      bind(e.target.value)
                    }}
                  >
                    {databases.map((path) => (
                      <option key={path}>{path}</option>
                    ))}
                  </select>
                </label>
              )}
              {rows && (
                <small>
                  {rows.length} {t('homeTransfer.Widgets')}
                </small>
              )}
              <hr />
              {field}
              {rows?.map(({ card }, i) => card.definition && <pre key={i}>{card.definition.content}</pre>)}
            </section>
          </div>
        ))
      )}
    </HomeDialog>
  )
}
