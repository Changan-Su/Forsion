import { useEffect, useState } from 'react'
import { registerMessages, useI18n } from '../i18n'
import { usePageStore } from '../amadeus/store/pageStore'
import { pluginNoteOwnership } from '../amadeus/plugins/pluginStore'
import { call } from '../sync/v2/client'
import { scopeCovers } from '../sync/v2/scope'
import type { BindingView } from '../sync/v2/types'
import { PluginComparison, useLocalInventory } from './LocalPluginCheck'

registerMessages({
  'migration.local': { zh: '换设备核对（本机）', en: 'Check migration on this device' },
  'migration.sourceDigest': { zh: '源端文件的完整 SHA-256（可选）', en: 'Full SHA-256 of the source file (optional)' },
  'migration.sameBytes': { zh: '本次读取的内容与输入的摘要一致，上传时间未知。', en: 'The bytes read match the supplied digest. Upload time is unknown.' },
  'migration.otherBytes': { zh: '本次读取的内容与输入的摘要不同。请核对两端文件版本。', en: 'The bytes read differ from the supplied digest. Check both versions.' },
  'migration.invalidDigest': { zh: '请使用完整的 64 位十六进制摘要。', en: 'Use all 64 hexadecimal digits.' },
  'migration.targetUnknown': { zh: '没有逐项上传和接收凭据，尚未确认本机收到源端版本。', en: 'No per-item upload or delivery receipts. Receipt of the source revision is unconfirmed.' },
  'migration.agent': { zh: 'Agent 本身暂不同步，保留本机选择。', en: 'Agent sync is paused. Local choices are preserved.' },
  'migration.memory': { zh: 'Agent 记忆暂不同步。「我的资料」单独同步。', en: 'Agent memory sync is paused. My profile syncs separately.' },
  'migration.skills': { zh: '本机技能目录（未核对依赖）', en: 'Local skill folders (dependencies unchecked)' },
  'migration.plugins': { zh: '本机插件', en: 'Local plugins' },
  'migration.engine': { zh: '引擎插件已安装，运行状态未确认', en: 'Engine plugin installed, runtime unconfirmed' },
  'migration.files': { zh: '账号级插件资料暂不同步。智库内的插件工作文件按智库范围核对。', en: 'Account plugin data sync is paused. Plugin files in a vault follow its sync scope.' },
  'migration.notes': { zh: '笔记', en: 'Notes' },
  'migration.attachments': { zh: '附件', en: 'Attachments' },
  'migration.work': { zh: '智库内插件工作文件', en: 'Plugin files in this vault' },
  'migration.none': { zh: '未找到可核对的项目，目录可能不可读。', en: 'No items to check. The folder may be unreadable.' },
  'migration.noBinding': { zh: '请在已绑定的本地智库中核对笔记和附件。', en: 'Open a linked local vault to check notes and attachments.' },
  'migration.push': { zh: '仅上传', en: 'Upload only' },
  'migration.pull': { zh: '仅下载', en: 'Download only' },
  'migration.both': { zh: '双向同步', en: 'Two-way sync' },
  'migration.paused': { zh: '当前未运行', en: 'Not running' },
  'migration.pending': { zh: '待处理 {pending}，上轮冲突 {conflicts}', en: 'Pending {pending}, last-round conflicts {conflicts}' },
  'migration.in': { zh: '已选入同步范围', en: 'Selected for sync' },
  'migration.local-only': { zh: '与本机同步记录一致', en: 'Matches the local sync record' },
  'migration.different': { zh: '与本机同步记录不同', en: 'Differs from the local sync record' },
  'migration.unsettled': { zh: '此文件有待处理的更改', en: 'Changes to this file are pending' },
  'migration.unknown': { zh: '暂时无法核对本机同步记录', en: 'Local sync record unavailable' },
  'migration.identities': { zh: '核对旧同步的文件夹标识', en: 'Check legacy folder IDs' },
  'migration.preview': { zh: '仅预览本机目录，不会修改标识或恢复同步。', en: 'Local preview only. This does not change IDs or resume sync.' },
  'migration.noDuplicates': { zh: '本次扫描未发现重复标识。', en: 'No duplicate IDs found in this scan.' },
  'migration.incomplete': { zh: '扫描不完整，暂时无法核对全部目录。', en: 'Incomplete scan. Some folders could not be checked.' },
  'migration.excluded': { zh: '重复标识位于已移交的范围内', en: 'Duplicate ID in folders handed over to the new sync engine' },
  'migration.managed': { zh: '旧同步范围内有重复标识', en: 'Duplicate ID affects legacy sync' },
  'migration.rule': { zh: '旧同步规则仍引用此重复标识', en: 'A legacy rule still references this duplicate ID' },
  'migration.history': { zh: '已有同步记录引用此重复标识', en: 'A sync record references this duplicate ID' },
  'migration.previous': { zh: '上次记录的位置', en: 'Previously recorded location' },
  'migration.out': { zh: '同步范围外', en: 'Out of scope' },
  'migration.find': { zh: '筛选本机文件', en: 'Filter local files' },
  'migration.read': { zh: '读取本机文件', en: 'Read local file' },
  'migration.note': { zh: '本机笔记可读', en: 'Local note readable' },
  'migration.image': { zh: '本机图片已解码', en: 'Local image decoded' },
  'migration.bytes': { zh: '已读取本机文件，未验证格式', en: 'Local bytes read, format unchecked' },
  'migration.error': { zh: '暂时无法核对，请重新检查。', en: 'Cannot confirm. Check again.' },
  'migration.large': { zh: '超过 16 MB，请在智库里直接打开。', en: 'Over 16 MB. Open directly in the vault.' },
})

type Kind = 'notes' | 'attachments' | 'work'
type Entry = { path: string; kind: Kind }
async function checkRoot(root: string) {
  const vaults = await window.amadeus?.listVaults?.()
  const page = usePageStore.getState()
  if (page.vaultSide !== 'local' || page.vaultRoot !== root || !vaults?.some(v => v.root === root && v.current && v.exists)) throw new Error('Vault changed')
}

type RecordState = 'unknown' | 'out' | 'unsettled' | 'different' | 'local-only'

// There is no independently obtained source revision. Never echo a local digest as
// expected, or promote a 'matched' reply to evidence of delivery.
async function checkLocalRevision(binding: BindingView, path: string, digest: string): Promise<RecordState> {
  const { id, generation } = binding
  if (!scopeCovers(binding.scope, path)) return 'out'
  if (!id || !Number.isSafeInteger(generation) || !binding.enabled || binding.paused ||
      binding.firstRound || binding.state !== 'active') return 'unknown'
  const reply = await call<{ state?: string; hash?: string; version?: string; checkedAt?: number }>(
    'vaultsync:checkLocalRevision', { bindingId: id, generation, path })
  if (!reply.ok || !reply.value || typeof reply.value !== 'object' || 'error' in reply.value || 'ok' in reply.value) return 'unknown'
  const { state, hash, version, checkedAt } = reply.value
  if (state === 'pending') return 'unsettled'
  if (state === 'out-of-scope') return 'out'
  if (state === 'different') return 'different'
  if (state !== 'local-only' || typeof version !== 'string' || !version.trim() ||
      typeof checkedAt !== 'number' || !Number.isSafeInteger(checkedAt) || checkedAt <= 0 || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) return 'unknown'
  return hash === digest ? 'local-only' : 'different'
}

export async function readLocalFile(root: string, entry: Entry, binding?: BindingView) {
  if (binding && binding.root !== root) throw new Error('Vault changed')
  await checkRoot(root)
  // Capture both methods in the same bridge generation. A switch invalidates them.
  const { statPath, readVaultBytes } = window.amadeus!
  const stat = await statPath?.(entry.path)
  if (stat?.kind !== 'file') throw new Error('File unavailable')
  if (stat.size > 16 * 1024 * 1024) return { status: 'large' }
  const bytes = await readVaultBytes(entry.path)
  if (bytes.length !== stat.size) throw new Error('File changed')
  let status = 'bytes'
  if (entry.kind === 'notes') {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    status = 'note'
  } else if (/\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(entry.path)) {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]))
    bitmap.close()
    status = 'image'
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)))
  const hash = Array.from(digest, n => n.toString(16).padStart(2, '0')).join('')
  const record = binding ? await checkLocalRevision(binding, entry.path, hash) : undefined
  const after = await statPath?.(entry.path)
  await checkRoot(root)
  if (after?.kind !== 'file' || after.mtime !== stat.mtime || after.ctime !== stat.ctime || after.size !== stat.size) throw new Error('File changed')
  return { status, revision: hash, record }
}

export function compareSourceDigest(source: string, revision: string) {
  const expected = source.trim().toLowerCase()
  if (!expected) return null
  if (!/^[0-9a-f]{64}$/.test(expected)) return 'migration.invalidDigest'
  return expected === revision ? 'migration.sameBytes' : 'migration.otherBytes'
}

function FileCheck({ binding, kind }: { binding: BindingView; kind: Kind }) {
  const { t } = useI18n()
  const [paths, setPaths] = useState<string[] | null>()
  const [filter, setFilter] = useState('')
  const [source, setSource] = useState('')
  const [selection, select] = useState<{ path: string }>()
  const [result, show] = useState<Awaited<ReturnType<typeof readLocalFile>>>()
  const root = binding.root
  useEffect(() => {
    let live = true
    async function list() {
      await checkRoot(root)
      const api = window.amadeus!
      const paths = await (kind === 'notes' ? api.listPages() : kind === 'work' ? Promise.all([api.listPages(), api.listFiles()]).then(([a, b]) => a.concat(b)) : api.listFiles())
      await checkRoot(root)
      return kind === 'work' ? paths.filter(pluginNoteOwnership(root)) : paths
    }
    list().then(p => { if (live) setPaths(p) }, () => { if (live) setPaths(null) })
    return () => { live = false }
  }, [root, kind])
  useEffect(() => {
    if (!selection) return
    let live = true
    show(undefined)
    readLocalFile(root, { path: selection.path, kind }, binding).then(r => { if (live) show(r) }, () => { if (live) show({ status: 'error' }) })
    return () => { live = false }
  }, [root, kind, selection, binding])
  if (!paths) return <p>{t(paths === null ? 'migration.error' : 'localCheck.reading')}</p>
  const comparison = result?.revision && compareSourceDigest(source, result.revision)
  const items = paths.filter(p => p.toLowerCase().includes(filter.toLowerCase())).slice(0, 10)
  return <>
    <input type="search" aria-label={t('migration.find')} placeholder={t('migration.find')} value={filter} onChange={e => { setFilter(e.target.value); setSource(''); select(undefined) }} />
    {!items.length && <p>{t('migration.none')}</p>}
    {items.map(path => <div key={path}>
      {path} · {t(scopeCovers(binding.scope, path) && !(selection?.path === path && result?.record === 'out') ? 'migration.in' : 'migration.out')}
      <button type="button" className="btn sm ghost" onClick={() => { if (selection?.path !== path) setSource(''); show(undefined); select({ path }) }}>{t('migration.read')}</button>
      {selection?.path === path && <div role="status">{result ? t(`migration.${result.status}`) : t('localCheck.reading')} {result?.revision && <code style={{ userSelect: 'text' }}>SHA-256 {result.revision}</code>}
        {result?.record && result.record !== 'out' && <> · {t(`migration.${result.record}`)}</>}
      </div>}
      {selection?.path === path && result?.revision && <>
        <input type="text" autoComplete="off" spellCheck={false} aria-label={t('migration.sourceDigest')} placeholder={t('migration.sourceDigest')}
          value={source} onChange={e => setSource(e.target.value)} />
        {comparison && <div role="status">{t(comparison)}</div>}
      </>}
    </div>)}
  </>
}

type IdentityGroup = { paths: string[]; previous: string[]; reason: 'excluded' | 'incomplete' | 'managed' | 'rule' | 'history' }
type IdentityPreview = { complete: boolean; groups: IdentityGroup[] }
const relativePaths = (paths: unknown): paths is string[] => Array.isArray(paths) && paths.every(p =>
  typeof p === 'string' && !/^[a-z]:/i.test(p) && !/[\\\u0000-\u001f]/.test(p) && p.split('/').every((s: string) => s && s !== '.' && s !== '..'))

export async function identityPreview(): Promise<IdentityPreview | null> {
  const reply = await call<IdentityPreview>('penzor:sync:identityPreview')
  if (!reply.ok || !reply.value || typeof reply.value !== 'object' || 'error' in reply.value || 'ok' in reply.value) return null
  const { complete, groups } = reply.value
  if (typeof complete !== 'boolean' || !Array.isArray(groups) || !groups.every(g =>
    g && relativePaths(g.paths) && g.paths.length >= 2 && new Set(g.paths).size === g.paths.length && relativePaths(g.previous) &&
    (complete ? g.reason !== 'incomplete' : g.reason === 'incomplete') &&
    ['excluded', 'incomplete', 'managed', 'rule', 'history'].includes(g.reason))) return null
  return { complete, groups }
}

export function IdentityCheck() {
  const { t } = useI18n()
  const [scan, start] = useState(0)
  const [result, show] = useState<IdentityPreview | null>()
  useEffect(() => {
    if (!scan) return
    let live = true
    identityPreview().then(r => { if (live) show(r) })
    return () => { live = false }
  }, [scan])
  return <div>
    <button type="button" className="btn sm ghost" disabled={!!scan && result === undefined}
      onClick={() => { show(undefined); start(n => n + 1) }}>{t('migration.identities')}</button>
    {!!scan && <div role="status">
      {result === undefined ? t('localCheck.reading') : !result ? t('migration.error') : <>
        <div>{t('migration.preview')}</div>
        {!result.complete ? t('migration.incomplete') : !result.groups.length && t('migration.noDuplicates')}
        {result.groups.map(group => <div key={group.paths[0]}>
          {group.reason !== 'incomplete' && t(`migration.${group.reason}`)}
          {group.paths.map(path => <div key={path}><code>{path}</code></div>)}
          {!!group.previous.length && <>{t('migration.previous')} · {group.previous.join(' · ')}</>}
        </div>)}
      </>}
    </div>}
  </div>
}

function Inventory({ skills }: { skills: boolean }) {
  const { t } = useI18n()
  const { data, refresh } = useLocalInventory()
  return <>
    <button type="button" className="btn sm ghost" onClick={refresh}>{t('localCheck.retry')}</button>
    {!data ? t(data === null ? 'localCheck.unavailable' : 'localCheck.reading') : <>
      {!skills && data.plugins.map(p => <div key={p.slug}>{p.id} · <PluginComparison row={p} /></div>)}
      {(skills ? data.skills : data.engine).map(p => <div key={p.slug}>{p.slug} · {p.version || '?'} {!skills && t('migration.engine')}</div>)}
      {!(skills ? data.skills.length : data.plugins.length + data.engine.length) && t('migration.none')}
    </>}
  </>
}

export function LocalMigrationCheck({ binding: candidate, legacyActive }: { binding?: BindingView; legacyActive?: boolean }) {
  const localRoot = usePageStore(s => s.vaultSide === 'local' ? s.vaultRoot : null)
  const binding = candidate?.root === localRoot ? candidate : undefined
  const { t } = useI18n()
  const [section, setSection] = useState<Kind | 'skills' | 'plugins'>()
  const [revision, refresh] = useState(0)
  const direction = binding?.target.kind === 'remote' ? binding.target.direction : 'both'
  const conflicts = binding?.lastRound?.conflicts
  return <details style={{ overflowWrap: 'anywhere' }} onToggle={e => { if (!e.currentTarget.open) setSection(undefined) }}>
    <summary>{t('migration.local')}</summary>
    <p>{t('migration.targetUnknown')}</p>
    <div>{t('migration.agent')}</div>
    <div>{t('migration.memory')}</div>
    <div>{t('migration.files')}</div>
    {legacyActive && <IdentityCheck />}
    {binding ? <p>{binding.name} · {t(`migration.${direction}`)} · {(!binding.enabled || binding.paused || binding.state !== 'active') && <>{t('migration.paused')} · </>}
      {t('migration.pending', { pending: binding.status.pendingChanges >= 0 ? binding.status.pendingChanges : '?', conflicts: conflicts != null && conflicts >= 0 ? conflicts : '?' })}</p>
      : <p>{t('migration.noBinding')}</p>}
    {(['skills', 'plugins', 'notes', 'attachments', 'work'] as const).map(k =>
      <button type="button" className="btn sm" key={k} aria-pressed={section === k} disabled={!binding && k !== 'skills' && k !== 'plugins'} onClick={() => setSection(k)}>{t(`migration.${k}`)}</button>)}
    {section && <div>{section === 'skills' || section === 'plugins' ? <Inventory skills={section === 'skills'} /> : binding && <>
      <button type="button" className="btn sm ghost" onClick={() => refresh(n => n + 1)}>{t('localCheck.retry')}</button>
      <FileCheck key={JSON.stringify([section, revision, binding.id, binding.generation, binding.root])} binding={binding} kind={section} />
    </>}</div>}
  </details>
}
