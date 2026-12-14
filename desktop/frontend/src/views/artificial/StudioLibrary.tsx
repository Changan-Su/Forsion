import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Globe, Puzzle, Images, FolderOpen, FileImage, Plus, Search } from 'lucide-react'
import { getView } from '@lcl/engine'
import { useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { useImageStudio } from '../../stores/imageStudioStore'
import { useCodeStudio } from '../../stores/codeStudioStore'
import { useBuiltins } from '../../builtins'
import { CapabilityMenu, type CapabilityMenuItem } from '../../components/CapabilityMenu'
import { openCodeProject, openTanguPage } from '../tanguPageNav'
import { useLaunchNavigation } from '../coding/launchpadNavigation'
import { projectBasename } from '../coding/projectBrief'
import { BoardCover } from '../imageStudio/ImageLaunchpad'
import { importProject } from '../imageStudio/files'
import { formatListTime } from '../../format/time'
import { useActiveMainType } from '../activeMainType'
import { useProducts } from './productsStore'
import type { ProductSummary } from '../../../../shared/products'
import { recentCreations } from './recentCreations'

export function StudioLibrary({ card, now, canEdit }: { card: (p: ProductSummary) => ReactNode; now: number; canEdit: boolean }) {
  const { t, locale } = useI18n()
  const enabled = useBuiltins((s) => s.enabled['image-studio']) && !!getView('image-studio')
  const boards = useImageStudio((s) => s.boards)
  const ready = useImageStudio((s) => s.ready)
  const error = useImageStudio((s) => s.error)
  const items = useProducts((s) => s.items)
  const active = useActiveMainType(true)
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!enabled || active !== 'artificial') return
    const refresh = () => { void useImageStudio.getState().refresh() }
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [enabled, active])
  useEffect(() => {
    if (active === 'artificial') void useProducts.getState().load()
  }, [active])
  const addCode = (plugin: boolean) => {
    useCodeStudio.setState({ activeProject: null, pendingPrompt: null })
    useLaunchNavigation.getState().startCreation(plugin)
    openTanguPage('coding')
  }
  const openFolder = async () => {
    try {
      const path = await window.tangu?.pickDirectory?.({ purpose: 'project' })
      if (path) openCodeProject(path, projectBasename(path))
    } catch {
      useApp.getState().toast(t('csl.importFailed'), true)
    }
  }
  const openBoard = (id: string) => {
    if (!getView('image-studio') || !id) return
    useImageStudio.getState().open(id)
    openTanguPage('image-studio')
  }
  const restore = async (file: File) => {
    try {
      const imported = await importProject(file)
      if (!getView('image-studio')) return
      const studio = useImageStudio.getState()
      const id = studio.create(imported.name)
      studio.update(id, (board) => ({ ...imported, id: board.id }))
      openBoard(id)
    } catch (e) {
      useApp.getState().toast(String(e), true)
    }
  }
  const menu: CapabilityMenuItem[] = []
  if (canEdit)
    menu.push(
      { id: 'app', icon: <Globe size={15} />, label: t('artificial.app'), onSelect: () => addCode(false) },
      { id: 'plugin', icon: <Puzzle size={15} />, label: t('artificial.plugin'), onSelect: () => addCode(true) },
    )
  if (enabled)
    menu.push({
      id: 'image',
      icon: <Images size={15} />,
      label: t('artificial.canvas'),
      disabled: !ready,
      onSelect: () => openBoard(useImageStudio.getState().create(t('imageStudio.untitled'))),
    })
  if (canEdit && window.tangu?.pickDirectory)
    menu.push({ id: 'folder', icon: <FolderOpen size={15} />, label: t('artificial.folder'), onSelect: () => void openFolder() })
  if (enabled)
    menu.push({
      id: 'restore',
      icon: <FileImage size={15} />,
      label: t('artificial.restore'),
      disabled: !ready,
      onSelect: () => picker.current?.click(),
    })
  const filters = ['all', 'web', 'plugin', ...(enabled ? ['image'] : [])]
  const selected = filters.includes(filter) ? filter : 'all'
  const rows = recentCreations(items, enabled ? Object.values(boards) : [], selected, query)
  return (
    <>
      <div className="art-tools">
        <div
          className="t2s-vaultseg"
          style={{ '--seg-n': filters.length, '--seg-i': filters.indexOf(selected) } as React.CSSProperties}
        >
          <div className="t2s-vaultseg-thumb" />
          {filters.map((k) => (
            <button key={k} aria-pressed={selected === k} className={selected === k ? 'on' : ''} onClick={() => setFilter(k)}>
              {t(`artificial.filter.${k}`)}
            </button>
          ))}
        </div>
        <label className="csl-search">
          <Search size={15} />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('artificial.search')}
            aria-label={t('artificial.search')}
          />
        </label>
        {!!menu.length && (
          <CapabilityMenu className="csl-new" label={t('artificial.new')} items={menu}>
            <Plus size={15} />
            {t('artificial.new')}
          </CapabilityMenu>
        )}
        <input
          ref={picker}
          type="file"
          accept=".json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void restore(f)
          }}
        />
      </div>
      {enabled && error && (
        <p role="alert">
          {error.includes('IMAGE_BOARD_CONFLICT') ? t('imageStudio.conflict') : error} <button onClick={() => void useImageStudio.getState().refresh()}>{t('imageStudio.retry')}</button>
        </p>
      )}
      <div className="newtab-grid art-grid art-recent">
        {rows.map((row) => {
          if ('product' in row) return card(row.product)
          const b = row.board
          return (
            <button className="newtab-card art-card" key={'board:' + b.id} data-board={b.id} onClick={async () => { if (await useImageStudio.getState().refresh()) openBoard(b.id) }}>
              <BoardCover board={b} />
              <strong className="art-card-name">{b.name}</strong>
              <span className="art-card-meta">
                {t('artificial.filter.image')} · {formatListTime(b.updatedAt, { now, locale })}
              </span>
            </button>
          )
        })}
      </div>
      {!rows.length && (!enabled || ready) && (
        <p className="art-state">{query || selected !== 'all' ? t('artificial.noMatch') : t('artificial.start')}</p>
      )}
    </>
  )
}
