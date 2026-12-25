import { availableSizes, createCatalog, faceFor, modeOf, orderLibrary, presentations } from '../builtins/widgetCatalog'
import { configureView, patchViewFields, embeddedType, viewOptions, withViewMode } from './widgetModes'
import { parseWidget } from '@amadeus-shared/dashboard'
import { describe, expect, it } from 'vitest'
import { decodeHome, homeTemplate, matchesProjectVault, museFile, projectVaultTag } from './homeFile'

describe('native homepage files', () => {
  it('round trips native files including deleted high block IDs', () => {
    const text = homeTemplate('today').replace('dashboard3:', 'amadeus_next_id: 20\ndashboard3:')
    const page = decodeHome(text, 'Today.dashboard.md', false)
    expect(page.manifest.nextId).toBe(20)
    expect(Object.keys(page.blocks)).toEqual(['welcome', 'resume', 'week', 'tasks', 'brief', 'recent'])
  })
  it('uses independent native cards, omits unavailable providers and never seeds sample data', () => {
    const clock = decodeHome(homeTemplate('clock'), 'clock', false)
    expect(Object.keys(clock.blocks)).toEqual(['clock', 'tasks', 'week', 'brief', 'recent'])
    const minimal = homeTemplate('today', undefined, { calendar: false, muse: false })
    expect(Object.keys(decodeHome(minimal, 'minimal', false).blocks)).toEqual(['welcome', 'resume', 'recent'])
    expect(minimal).toContain('type: home-welcome')
    expect(minimal).not.toMatch(/home-(tasks|week|brief)/)
  })
  it('offers reading and weekly layouts without a specific vault or sample content', () => {
    const writing = decodeHome(homeTemplate('writing'), 'reading', false)
    const planner = decodeHome(homeTemplate('planner'), 'weekly', false)
    expect(Object.keys(writing.blocks)).toEqual(['resume', 'recent'])
    expect(Object.keys(planner.blocks)).toEqual(['week', 'tasks', 'resume'])
    expect(() => homeTemplate('planner', undefined, { calendar: false })).toThrow()
  })
  it('changes only the presentation of paired native views', () => {
    const source = '```view\ntype: home-week\nsource: personal\ntitle: Agenda\n```'
    const full = withViewMode(source, 'full')
    expect(embeddedType(parseWidget(full)!.opts)).toBe('calendar')
    expect(withViewMode(full, 'summary')).toBe(source)
    expect(embeddedType({ type: 'not-registered', dashMode: 'full' })).toBe('not-registered')
    expect(embeddedType({ type: 'home-brief', dashMode: 'full' })).toBe('muse-brief')
  })
  it('keeps the todo source through tab changes and supports explicit resets', () => {
    const opts = { type: 'home-tasks', dashMode: 'full', db: 'work.db', src: 'db' }
    const updated = viewOptions(opts, { view: 'today' })
    expect(updated).toEqual({ ...opts, view: 'today' })
    expect(viewOptions(updated, { db: '', src: 'all' })).toEqual({ ...updated, db: '', src: 'all' })
  })
  it('binds an existing database by path without embedding its contents', async () => {
    const opts = { project: 'Writing', dbPath: 'Projects/Sprint 1.db', vaultTag: await projectVaultTag('vault A') }
    const text = homeTemplate('project', undefined, opts)
    expect(text).not.toContain('vault A')
    const { blocks, manifest } = decodeHome(text, 'project', false)
    expect(await matchesProjectVault(manifest.fmExtra!, 'vault A')).toBe(true)
    expect(await matchesProjectVault(manifest.fmExtra!, 'vault B')).toBe(false)
    expect(await matchesProjectVault('home_project_vault: ', 'vault B')).toBe(false)
    expect(await matchesProjectVault('', 'vault B')).toBe(true)
    expect(blocks.progress.content).toContain('type: amadeus-db')
    expect(blocks.progress.content).toContain('dbPath: Projects/Sprint 1.db')
    expect(blocks.welcome.content).toContain('project: Writing')
    expect(() => homeTemplate('project')).toThrow()
  })
  it('rejects newer files, broken layouts and orphaned content', () => {
    const file = homeTemplate('today')
    for (const text of [file.replace('page/3', 'page/4'), file.replace('dashboard3:', 'dashboard3: ['), file + '<!-- a other -->\n', 'Hello']) {
      expect(() => decodeHome(text, 'Today', false)).toThrow()
    }
  })
  it('accepts only the fixed live Muse surface in the agent folder', () => {
    const text = homeTemplate('muse')
    expect(decodeHome(text, museFile, true).blocks.brief.content).toContain('muse-brief')
    expect(() => decodeHome(text.replace('muse-brief', 'calendar'), museFile, true)).toThrow()
    expect(() => decodeHome(homeTemplate('today'), museFile, true)).toThrow()
  })
})


describe('single widget catalog', () => {
  it('offers each pair through a declared compact view and still supports old aliases', () => {
    expect([...presentations.keys()]).toEqual(['home-tasks', 'todo-list', 'home-week', 'calendar', 'home-brief'])
    expect(embeddedType({ type: 'calendar', dashMode: 'full' })).toBe('calendar')
    const sample = { view: 'sample', workspace: 'sample-view', group: 'views', preview: 'week', minWorkspace: [300, 300] } as const
    expect(createCatalog([sample]).get(sample.view)?.workspace).toBe('sample-view')
    expect(() => createCatalog([sample, sample])).toThrow(/Duplicate/)
    expect(orderLibrary([{id:'sample'}, {id:'home-week'}])[0].id).toBe('home-week')
  })
  it('keeps old and unrelated view blocks independent of adaptive rendering', () => {
    expect(modeOf(undefined)).toBe('summary')
    expect(modeOf('unknown')).toBe('summary')
    expect(faceFor('home-tasks', 'summary', 1200, 850)).toBe('summary')
    expect(faceFor('unknown', 'auto', 1200, 850)).toBe('summary')
    expect(availableSizes('auto', ['md'], 'unknown')).toEqual(['md'])
    expect(availableSizes('auto', ['wide'], 'home-tasks')).toEqual(['sm', 'wide', 'lg', 'full', 'workspace'])
  })
  it('uses both dimensions, keeps full and full-width separate and honors overrides', () => {
    expect(faceFor('home-tasks', 'auto', 240, 156)).toBe('metric')
    expect(faceFor('home-tasks', 'auto', 480, 240)).toBe('summary')
    expect(faceFor('home-tasks', 'auto', 480, 400)).toBe('list')
    expect(faceFor('home-week', 'auto', 1200, 330)).toBe('summary')
    expect(faceFor('home-week', 'auto', 390, 710)).toBe('summary')
    for (const type of ['home-week','home-tasks','home-brief']) {
      expect(faceFor(type, 'auto', 780, 660)).toBe('full')
      expect(faceFor(type, 'full', 500, 350)).toBe('full')
      expect(faceFor(type, 'full', 345, 720)).toBe('narrow')
      expect(faceFor(type, 'full', 0, 0)).toBe('full')
      expect(embeddedType({type, dashMode: 'auto'}, true)).toBe(presentations.get(type)?.workspace)
      expect(embeddedType({type, dashMode: 'auto'}, false)).toBe(type)
    }
  })
  it('resolves implicit scope before changing modes, without rewriting unchanged cards', () => {
    const source = ['```view', 'type: home-tasks', '# note', 'db: work.db', '```'].join('\r\n')
    const full = withViewMode(source, 'full')
    const change = (src: string, mode: 'full' | 'summary' | 'auto') =>
      configureView(src, parseWidget(src)!.opts, mode, { db: 'work.db' })
    expect(change(full, 'full')).toBe(full)
    expect(change(source, 'summary')).toBe(source)
    expect(parseWidget(change(full, 'auto'))?.opts.view).toBe('all')
    expect(parseWidget(change(source, 'full'))?.opts.view).toBe('today')
    expect(change(full, 'summary')).toContain('# note\r\ndb: work.db')
  })
  it('round trips modes, params and comments while clearing a source explicitly', () => {
    const src = ['```view','type: home-tasks','# personal','db: books.db','src: db','title: Study','```'].join('\r\n')
    const auto = withViewMode(src, 'auto')
    const full = withViewMode(auto, 'full')
    expect(withViewMode(full, 'summary')).toBe(src)
    const updated = patchViewFields(auto, { db:'', src:'md', view:'plan' })
    expect(updated).toContain('# personal\r\ntitle: Study')
    expect(parseWidget(updated)?.opts).toEqual({type:'home-tasks', src:'md', view:'plan', title:'Study', dashMode:'auto'})
    expect(patchViewFields(src, { db: 'x\ntype: invalid' })).toBe(src)
  })
})

describe('portable home packages', () => {
  it('exports a layout without paths, private text, filters or grants and imports with new identity', async () => {
    const { describeTemplate, inspectTemplate, packageOf, instantiate } = await import('./homePortable')
    const home = homeTemplate('project', 'oldpage', {project:'Only for me',dbPath:'Private/trip.db',vaultTag:'a'.repeat(64)})
    const raw = JSON.stringify(packageOf(describeTemplate(home).map(row=>row.card)))
    for (const key of ['Private','trip.db','Only for me','oldpage','a'.repeat(64)]) expect(raw).not.toContain(key)
    const pack = await inspectTemplate(raw)
    const next = instantiate(pack)
    expect(next).not.toContain('oldpage')
    expect(next).toContain('dashUnbound: yes')
    expect(Object.keys(decodeHome(next,'New.dashboard.md',false).blocks)).toHaveLength(pack.cards.length)
    await expect(inspectTemplate(raw.replace('"version":1','"version":3'))).rejects.toThrow()
    await expect(inspectTemplate(JSON.stringify({...pack, grants:['all']}))).rejects.toThrow()
    await expect(inspectTemplate(JSON.stringify({...pack,dependencies:[]}))).rejects.toThrow()
  })
  it('checks definitions and creates new references without copying records', async () => {
    const { digest, inspectTemplate, packageOf, instantiate } = await import('./homePortable')
    const content = 'public'
    const data = packageOf([{kind:'widget',w:4,h:3,definition:{content,sha256:await digest(content)}}])
    await expect(inspectTemplate(JSON.stringify(data).replace('public','private'))).rejects.toThrow()
    expect(instantiate(data,new Map([[0,'w_new']]))).toContain('id: w_new')
    expect(instantiate(data)).toContain('home-slot')
  })
})

it('opens an empty editable note without sample text in a blank home',()=>{
 const blocks=decodeHome(homeTemplate('blank'),'Blank.dashboard.md',false).blocks
 expect(Object.keys(blocks)).toEqual(['note'])
 expect(blocks.note.content.trim()).toBe('')
})

it('only opens a listed dashboard relative to the current vault',async()=>{
  const {knownHome}=await import('./homeFile')
  const path='Boards/Today.dashboard.md'
  expect(knownHome(path,[],[path])).toBe(true)
  expect(knownHome(path,[],[])).toBe(false)
  for(const bad of ['../x.dashboard.md','/x.dashboard.md','C:/x.dashboard.md','x.md','dir\\x.dashboard.md'])
    expect(knownHome(bad,[bad])).toBe(false)
})

it('copies only explicitly included static widget content as inert vault text',async()=>{
  const {vaultCopy,digest,packageOf}=await import('./homePortable')
  const {portableWidget}=await import('../../../../tangu-agent/src/contracts/portableWidget')
  const content=portableWidget(JSON.stringify({version:1,id:'test',title:'Tasks',inputs:[],resources:[],blocks:[{kind:'text',id:'t',markdown:'Read later'}]}))
  const pack=packageOf([{kind:'widget',w:4,h:3,definition:{content,sha256:await digest(content)}},{kind:'widget',w:4,h:3}])
  const raw=await vaultCopy(JSON.stringify(pack))
  expect(raw).toContain('message: Read%20later')
  expect(raw).toContain('type: home-slot')
  expect(raw).not.toContain('link:')
  await expect(vaultCopy(JSON.stringify(pack).replace('Read later','Changed'))).rejects.toThrow()
})

it('keeps private Super Agent activity out of the live board',async()=>{
  const {homeActivity}=await import('./homeActivity')
  const items=['chat','dm','journal','draft','post','dispatched','proposal'].map((kind,i)=>({kind,from:'owner',at:i,id:kind,text:kind,to:[]}))
  const data={enabled:true,entries:[...items,{...items[4],from:'peer'},{...items[4],roomId:'private'}]} as unknown as import('../services/backendService').SuperSettings
  expect(homeActivity('owner',data)?.entries.map(e=>e.text)).toEqual(['dispatched','post'])
  expect(homeActivity('owner',{...data,enabled:false})).toBeNull()
})

it('keeps dynamic definitions live across devices without synchronizing widget records or overwriting changes', async () => {
  const {publishWidget,parseSharedWidget,serializeWidget,widgetFile}=await import('./homeWidgetSync')
  const {vaultCopy,packageOf}=await import('./homePortable')
  const files=new Map<string,string>()
  let disk:string|null=null
  const io:import('./homeWidgetSync').WidgetIO={
    readTextFile:async()=>disk,
    writeTextFile:async(path,value,opts)=>{
      if(!opts.create || files.has(path) || opts.expectedRoot!=='vault')return {ok:false}
      files.set(path,value)
      disk=value; return {ok:true}
    }
  }
  const doc={version:2,id:'goal',title:'Goal',inputs:[{id:'amount',kind:'number',label:'Amount',control:'slider',initial:4,min:1,max:10,step:1}],resources:[],blocks:[{id:'control',kind:'controls',inputIds:['amount']}]}
  const w:import('../services/widgetClient').WidgetOriginal={id:'w_example',createdAt:'2026',scope:'user',rev:1,name:'goal',entry:'widget.json',title:'Goal',content:JSON.stringify(doc),records:{status:'ok',rows:[{id:'secret',cells:{}}]}}
  const first=await publishWidget(io,'vault',w,undefined,()=>true)
  const shared=await vaultCopy(JSON.stringify(packageOf([{kind:'widget',w:6,h:3}])),new Map([[0,first.key]]))
  expect(shared).toContain('type: home-widget-file')
  expect(shared).not.toContain(w.id)
  expect(disk).not.toContain('secret')
  expect(parseSharedWidget(disk!,first.key).doc.inputs[0].initial).toBe(4)
  const next={...w,rev:2,content:JSON.stringify({...doc,title:'Progress'})}
  await expect(publishWidget(io,'vault',next,first,()=>false)).rejects.toThrow()
  const second=await publishWidget(io,'vault',next,first,()=>true)
  expect(second.key).toBe(first.key)
  const {latestRevision}=await import('./homeWidgetSync')
  expect(files.size).toBe(2)
  expect(latestRevision([...files.keys()].reverse(),first.key)).toBe(2)
  expect(parseSharedWidget(disk!,first.key).doc.title).toBe('Progress')
  expect(()=>widgetFile('../local',1)).toThrow()
  expect(()=>serializeWidget({...w,entry:'widget.html'},first.key)).toThrow()
  expect(()=>serializeWidget({...w,content:JSON.stringify({...doc,blocks:[...doc.blocks,{id:'action',kind:'actions',items:[{kind:'model',id:'send',label:'Go',prompt:'run'}]}]})},first.key)).toThrow()
  disk='external edit'
  await expect(publishWidget(io,'vault',{...next,rev:3},second,()=>true)).rejects.toThrow()
  expect(disk).toBe('external edit')
  disk=null
  await expect(publishWidget(io,'vault',{...next,rev:3},second,()=>true)).rejects.toThrow()
  expect(disk).toBeNull()
})

describe('page background', () => {
  it('does not treat a note banner as an explicit canvas background', async () => {
    const { hasExplicitBackground } = await import('./dashboardArt')
    expect(hasExplicitBackground('cover: media/banner.png')).toBe(false)
    expect(hasExplicitBackground('cover: media/banner.png\ndashboard_background: { version: 1 }')).toBe(true)
  })

  it('seeds Ink tide only on new Today dashboards and respects removal', async () => {
    const { readBackground, applyBackground } = await import('./dashboardArt')
    const { splitFm, composeFm, setForeignFm, foreignFmText } = await import('../amadeus/unified/fm')
    const file = homeTemplate('today', 'today', { calendar: false, muse: false })
    const page = decodeHome(file, 'Today.dashboard.md', false)
    const saved = readBackground(page.manifest.fmExtra!)
    expect(saved).toMatchObject({ cover: 'forsion://cover/ink-tide', fit: 'contain', x: 0, y: 0,
      fade: true, start: 20, end: 80, hidden: false, unsupported: false })
    const { fmText, body } = splitFm(file)
    const cleared = applyBackground(foreignFmText(fmText), { ...saved, cover: '' })!
    const reopened = decodeHome(composeFm(setForeignFm(fmText, cleared), body), 'Today.dashboard.md', false)
    expect(readBackground(reopened.manifest.fmExtra!).cover).toBe('')
    for (const template of ['blank', 'writing', 'clock', 'planner', 'muse'] as const) {
      expect(homeTemplate(template)).not.toMatch(/^cover:|^dashboard_background:/m)
    }
  })
  it('restores custom framing after switching between print previews', async () => {
    const { readBackground, switchFraming, applyBackground } = await import('./dashboardArt')
    const custom = { ...readBackground('cover: https://example.org/a.png'), x: 14, y: 18, start: 12, end: 68 }
    const ink = { ...custom, ...switchFraming(custom, false, true), x: 100, zoom: 121, fade: false, fit: 'crop' as const }
    const paper = { ...ink, ...switchFraming(ink, true, true), x: 72, zoom: 127 }
    const restored = { ...paper, ...switchFraming(paper, true, false) }
    expect(restored).toMatchObject(custom)
    expect(applyBackground('cover: https://example.org/a.png', restored)).not.toContain('customFrame')
    expect(switchFraming({ ...paper, customFrame: undefined }, true, false)).toMatchObject({ fit: 'cover', x: 50, fade: true })
  })

  it('round-trips local prints without an upload and keeps regular cover sources intact', async () => {
    const { readBackground, applyBackground } = await import('./dashboardArt')
    const { builtinCovers, builtinCover, builtinFraming, coverSource } = await import('../amadeus/chrome/builtinCovers')
    const { toAssetUrl } = await import('@amadeus-shared/assets')
    const extra = 'cover: media/original.png\ncover_y: 24\nother: keep\n'
    const original = readBackground(extra)
    expect(builtinCovers.map(item => item.cover)).toEqual(['forsion://cover/ink-tide', 'forsion://cover/paper-light'])
    for (const { cover, src } of builtinCovers) {
      const saved = applyBackground(extra, { ...original, cover, ...builtinFraming })!
      const restored = readBackground(saved)
      expect(restored).toMatchObject({ cover, x: 0, y: 0, zoom: 100, fade: true, start: 20, end: 80, fit: 'contain', vault: '' })
      expect(saved).toContain('cover_y: 24')
      expect(saved).not.toContain(src)
      expect(coverSource(restored.cover)).toBe(src)
      const hidden = applyBackground(saved, { ...restored, hidden: true })!
      expect(readBackground(hidden)).toMatchObject({ cover, hidden: true })
      expect(readBackground(applyBackground(saved, { ...restored, cover: '' })!).cover).toBe('')
    }
    expect(coverSource('')).toBe('')
    expect(coverSource(original.cover)).toBe(toAssetUrl(original.cover))
    expect(coverSource('https://example.org/test.webp')).toBe('https://example.org/test.webp')
    expect(builtinCover('forsion://cover/unknown')).toBeUndefined()
  })
  it('keeps the banner, layout and body when changing framing, hiding or removing', async () => {
    const { readBackground, applyBackground } = await import('./dashboardArt')
    const { splitFm, composeFm, setForeignFm, foreignFmText } = await import('../amadeus/unified/fm')
    const original = homeTemplate('writing').replace('dashboard3:', 'cover: media/image.png\ncover_y: 17\ncustom: keep\ndashboard3:')
    const {fmText,body} = splitFm(original)
    const extra = foreignFmText(fmText)
    const banner = readBackground(extra)
    expect(banner.y).toBe(17)
    const edit = applyBackground(extra, {...banner,fit:'crop',zoom:170,y:45,fade:false})!
    const roundTrip = composeFm(setForeignFm(fmText,edit),body)
    expect(splitFm(roundTrip).body).toBe(body)
    expect(decodeHome(roundTrip,'Page.dashboard.md',false).blocks).toEqual(decodeHome(original,'Page.dashboard.md',false).blocks)
    expect(edit).toContain('cover_y: 17')
    expect(edit).toContain('custom: keep')
    const current = readBackground(edit)
    expect(current).toMatchObject({fit:'crop',zoom:170,y:45,fade:false})
    expect(applyBackground(edit,{...current,hidden:true})).toContain('cover: media/image.png')
    expect(applyBackground(edit,{...current,cover:''})).not.toMatch(/^cover:|^dashboard_background:/m)
    expect(applyBackground(edit,banner)).toBeNull()
  })
  it('does not overwrite unknown settings or malformed metadata', async () => {
    const { readBackground, applyBackground } = await import('./dashboardArt')
    for (const text of ['bad: [','dashboard_background: {version: 9}', 'cover: [one, two]']) {
      expect(applyBackground(text,{...readBackground(text),cover:'new.png'})).toBeNull()
    }
  })
})

it('identifies the original planner by its exact bytes and ID across provider sets', async () => {
  const { originalPlanner } = await import('./homeFile')
  const { setFmExtraOnSource } = await import('@amadeus-shared/db/pageFrontmatter')
  for (const calendar of [false, true]) for (const muse of [false, true]) {
    const current = homeTemplate('today', 'pg_old', { calendar, muse })
    const old = setFmExtraOnSource(current, { cover: undefined, dashboard_background: undefined })
    expect(originalPlanner(old, 'pg_old')).toBe(current)
    expect(originalPlanner(old, 'pg_other')).toBeUndefined()
    expect(originalPlanner(old + 'changed', 'pg_old')).toBeUndefined()
    expect(originalPlanner(current, 'pg_old')).toBeUndefined()
  }
})

it('carries only known prints through templates and vault copies, with and without pins', async () => {
  const { templatePrint, describeTemplate, packageOf, instantiate, inspectTemplate, vaultCopy } = await import('./homePortable')
  const { readBackground } = await import('./dashboardArt')
  const source = homeTemplate('today').replace('ink-tide', 'paper-light')
  const print = templatePrint(source)!
  expect(print).toMatchObject({ id: 'paper', x: 0, y: 0, fit: 'contain' })
  const cards = describeTemplate(source).map(row => row.card)
  const frame = { ...print, hidden: true, y: 32, start: 5, end: 64 }
  for (const pin of [undefined, { row: 0, col: 0 }]) {
    const raw = JSON.stringify(packageOf([{ ...cards[0], pin }], frame))
    for (const text of [instantiate(await inspectTemplate(raw)), await vaultCopy(raw)]) expect(templatePrint(text)).toEqual(frame)
    await expect(inspectTemplate(raw.replace('"paper"', '"https://example.org/image"'))).rejects.toThrow()
  }
  expect(templatePrint(source.replace('forsion://cover/paper-light', 'media/private.png'))).toBeUndefined()
  expect(templatePrint(source.replace('forsion://cover/paper-light', 'https://example.org/private'))).toBeUndefined()
  expect(readBackground('cover: forsion://cover/ink-tide\ncover_y: 30')).toMatchObject({ fit: 'contain', x: 0, y: 30 })
  expect(templatePrint(instantiate(packageOf(cards)))).toBeUndefined()
})
