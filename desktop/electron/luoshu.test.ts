import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { compileV4, parseV4Source } from '../shared/amadeus/compiler/v4'
import { renderPublicMarkdown } from '../shared/amadeus/publishing/publicMarkdown'
import { isCorePlugin } from '../shared/corePlugins'
import { builtinPluginIds, seedBuiltinBundles, sourceBundles } from './builtinPlugins'

const appPath = resolve(__dirname, '..')
const options = { isPackaged: false, appPath, resourcesPath: '/resources', agentBackend: true }
const [bundle] = sourceBundles(options)
const engine = join(bundle.dir, 'tangu-plugins/luoshu/store.mjs')
const { createStore, localRevision } = await import(/* @vite-ignore */ engine)
const local = { agentSlug: 'muse', runOrigin: 'local' }
let home: string, root: string, store: ReturnType<typeof createStore>
const list = () => store.request({ op: 'list' })
const post = (source: string) => store.request({ op: 'publish', source, id: randomUUID() })
const read = (target: string) => store.request({ op: 'detail', target })
const file = (pid: string) => join(root, 'posts', pid, 'post.md')
async function upload(ext: string, data = 'media') {
  const buf = Buffer.from(data)
  return store.request({ op: 'upload', ext, data: buf.toString('base64'), total: buf.length, offset: 0 })
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'luoshu-'))
  root = join(home, 'human/plugins/forsion-luoshu')
  for (const slug of ['muse', 'xyra']) {
    const agent = join(home, 'agents', slug)
    await mkdir(agent, { recursive: true })
    await writeFile(join(agent, 'config.toml'), 'name = "Test"')
  }
  store = createStore(home)
})
afterEach(() => rm(home, { recursive: true, force: true }))

describe('Luoshu local bundle', () => {
  it('seeds the two halves and one Space only on a local agent product', async () => {
    expect(sourceBundles({ ...options, agentBackend: false })).toEqual([])
    expect(sourceBundles({ ...options, isPackaged: true })[0].dir).toBe(
      join('/resources', 'bundled-plugins', bundle.id),
    )
    expect(isCorePlugin({ id: bundle.id })).toBe(false)
    const dir = join(home, 'plugins')
    expect((await seedBuiltinBundles(dir, [bundle])).installed).toEqual([bundle.id])
    expect(isCorePlugin({ id: bundle.id, preinstalled: builtinPluginIds().has(bundle.id) })).toBe(true)
    const at = join(dir, bundle.id)
    const space = JSON.parse(await readFile(join(at, 'spaces/luoshu/space.json'), 'utf8'))
    expect(space.layout.main[0].type).toBe('plugin:forsion-luoshu:feed')
    expect(space.layout.left[0].type).toBe('plugin:forsion-luoshu:sidebar')
    expect(await readFile(join(at, 'main.js'), 'utf8')).toContain('mountMarkdownEditor')
    expect(await readFile(join(at, 'tangu-plugins/luoshu/index.mjs'), 'utf8')).toContain('local_feed')
  })
  it('round trips Amadeus layouts, anchors, canvas, user properties and titled media through a cold start', async () => {
    const photo = await upload('webp'),
      music = await upload('flac'),
      video = await upload('mp4'),
      web = await upload('html', '<b>Offline</b>')
    const source = compileV4({
      fmExtra: 'custom: preserved',
      layout: {
        v: 4,
        rows: [
          {
            columns: [
              { refs: ['a1'], width: 0.5 },
              { refs: ['a2'], width: 0.5 },
            ],
          },
        ],
      },
      canvas: '{"v":1,"nested":{"other":true}}',
      body:
        '<!-- a a1 -->\n\n# Window\n\n![river](' +
        photo.path +
        ' "A walk")\n\n<!-- a a2 -->\n\n![[' +
        music.path +
        ']]\n\n![[' +
        video.path +
        ']]\n\n![[' +
        web.path +
        ']]\n',
    })
    const { id } = await post(source)
    const raw = await readFile(file(id), 'utf8')
    const page = parseV4Source(raw)
    expect(page.anchors).toEqual(['a1', 'a2'])
    expect(page.canvas).toEqual(parseV4Source(source).canvas)
    expect(page.layout).toEqual(parseV4Source(source).layout)
    expect(compileV4(page)).toContain('custom: preserved')
    expect(page.fmExtra).toContain('feed_id: "' + id + '"')
    expect(renderPublicMarkdown(raw).html).toContain(photo.path)
    expect(renderPublicMarkdown(raw).html).toContain('data-amadeus-media')
    store = createStore(home)
    const data = await read(id)
    expect(data.source).toEqual(source)
    expect(data.files).toHaveLength(4)
    for (const f of data.files) {
      const b = await store.request({ op: 'media', target: id, path: f.path, offset: 0 })
      expect(Buffer.from(b.data, 'base64').toString()).toEqual(
        f.path === web.path ? '<b>Offline</b>' : 'media',
      )
    }
    expect(localRevision(data)).not.toHaveProperty('source')
    expect(localRevision(data).visibility).toBe('local')
    await expect(
      store.request({ op: 'media', target: id, path: '../../identity', offset: 0 }),
    ).rejects.toThrow()
  })
  it('keeps drafts out of all timelines, binds confirmation to the original and consumes it once', async () => {
    const { id } = await store.tool(local, { action: 'draft', source: 'A private proposal', author: 'human' })
    expect((await list()).posts).toHaveLength(0)
    expect((await store.tool({ ...local, agentSlug: 'xyra' }, { action: 'browse' })).feed).toEqual([])
    const draft = await read(id)
    expect(draft.source).toBe('A private proposal')
    expect(() => localRevision(draft)).toThrow()
    const input = {
      op: 'publish',
      id: randomUUID(),
      source: 'Approved text',
      draft: id,
      checksum: draft.checksum,
    }
    await expect(store.request(input)).rejects.toThrow('confirm')
    await expect(store.request({ ...input, confirmed: true, checksum: 'stale' })).rejects.toThrow('changed')
    const results = await Promise.allSettled(
      [store, createStore(home)].map((s) => s.request({ ...input, confirmed: true })),
    )
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    const feed = await list()
    expect(feed.drafts).toEqual([])
    expect(feed.posts[0]).toMatchObject({
      author: feed.viewer,
      assisted: draft.author,
      summary: 'Approved text',
    })
    await expect(store.request({ ...input, id: randomUUID(), confirmed: true })).rejects.toThrow()
  })
  it('does not replay a committed proposal when a writer exits before notifying readers', async () => {
    const draft = await store.tool(local, { action: 'draft', source: 'For review' })
    await store.request({ op: 'state', field: 'layout', value: 'A' })
    const second = createStore(home)
    const [{ checksum }] = (await second.request({ op: 'list' })).drafts
    const stamp = join(home, 'plugin-data/forsion-luoshu/generation')
    const before = await readFile(stamp)
    const request = {
      op: 'publish',
      source: 'Approved',
      draft: draft.id,
      checksum,
      id: randomUUID(),
      confirmed: true,
    }
    const published = await store.request(request)
    // Simulate the crash window between rename(post) and updating generation.
    await writeFile(stamp, before)
    await expect(second.request(request)).rejects.toThrow('changed')
    await expect(second.request({ ...request, id: randomUUID() })).rejects.toThrow()
    const data = await read(published.id)
    await store.request({ op: 'remove', target: published.id, checksum: data.checksum })
    expect((await second.request({ op: 'list' })).drafts).toEqual([])
    await expect(second.request(request)).rejects.toThrow('changed')
  })
  it('packages current image outputs and inline works in order under the real author across restarts', async () => {
    const name = 'image-abc-1.png'
    const path = join(home, 'generated', name)
    await mkdir(join(home, 'generated'))
    const bytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    )
    await writeFile(path, bytes)
    const output = {
      name,
      path,
      source: 'generate_image',
      mime: 'image/png',
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }
    const context = { ...local, cwd: home, currentImageOutputs: () => [output] }
    const html = '<p>Morning</p>'
    // Six milliseconds of PCM and a single 16x16 H.264 frame.
    const wav =
      'UklGRoQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YWAAAAAiAT8FSAq2DcEPxA8MDo8K5wV/ABH7MfZ/8mPwIfC/8Q31pfn+/nYEZwk7DX4P7Q96DlAL0AaCAQb8A/cP86TwCfBS8Vf0vPj//X0DkwiiDDkP+g/kDvoLvQd3AhD9vfc='
    const mp4 =
      'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAAIZnJlZQAAAB9tZGF0AAAAE2WIhAAr//7Y5/MsfH5qvDfMMC0AAAMUbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAACgAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAj90cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAACgAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAAoAAAAAAABAAAAAAG3bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAyAAAAAgBVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABYm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAASJzdGJsAAAAvnN0c2QAAAAAAAAAAQAAAK5hdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABFUxhdmM2Mi4xMS4xMDAgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANGF2Y0MBZAAK/+EAF2dkAAqs2V7ARAAAAwAEAAADAMg8SJZYAQAGaOvjyyLA/fj4AAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAABH4AAAAAAAAABhzdHRzAAAAAAAAAAEAAAABAAACAAAAABxzdHNjAAAAAAAAAAEAAAABAAAAAQAAAAEAAAAUc3RzegAAAAAAAAAXAAAAAQAAABRzdGNvAAAAAAAAAAEAAAAwAAAAYXVkdGEAAABZbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAsaWxzdAAAACSpdG9vAAAAHGRhdGEAAAABAAAAAExhdmY2Mi4zLjEwMA=='
    const attachments = [{ image: name }, { ext: 'wav', base64: wav }, { ext: 'mp4', base64: mp4 }, { html }]
    const args = { action: 'post', source: '---\ncustom: works\n---\n# Morning', attachments }
    const { id } = await store.tool(context, args)
    await expect(
      store.tool({ ...local, cwd: home, listDisplayFiles: async () => [output] }, args),
    ).rejects.toThrow('media')
    await writeFile(path, 'modified')
    await expect(store.tool(context, args)).rejects.toThrow('media')
    for (const [ext, encoded] of [
      ['wav', wav],
      ['mp4', mp4],
    ]) {
      const truncated = Buffer.from(encoded, 'base64').subarray(0, -1).toString('base64')
      await expect(
        store.tool(context, { action: 'post', attachments: [{ ext, base64: truncated }] }),
      ).rejects.toThrow('media')
    }
    await rm(path)
    await symlink(join(home, 'agents/muse/config.toml'), path)
    await expect(store.tool(context, args)).rejects.toThrow('unsafe')
    store = createStore(home)
    const data = await read(id)
    expect(data.files.map((f: { type: string }) => f.type)).toEqual([
      'image/png',
      'audio/wav',
      'video/mp4',
      'text/html',
    ])
    expect(data.cover).toBe(data.files[0].path)
    const raw = await readFile(join(home, 'agents/muse/plugins/forsion-luoshu/posts', id, 'post.md'), 'utf8')
    expect(raw).toContain(args.source.slice(4))
    expect(raw).not.toContain(name)
    expect(raw).not.toContain(html)
    expect(raw).toContain('![[' + data.files[3].path + ']]')
    for (const [i, file] of data.files.entries()) {
      const result = await store.request({ op: 'media', target: id, path: file.path, offset: 0 })
      expect(result.data).toBe([bytes.toString('base64'), wav, mp4, Buffer.from(html).toString('base64')][i])
    }
    expect((await list()).posts).toHaveLength(1)
  })

  it('rejects mixed or unowned attachments atomically, including on assisted or human writes', async () => {
    const args = { action: 'post', attachments: [{ html: '<p>Card</p>' }] }
    const name = 'edit-abc-1.png'
    const output = { name, source: 'edit_image', mime: 'image/png', dataUrl: 'data:image/png;base64,YQ==' }
    const ctx = { ...local, currentImageOutputs: () => [output] }
    for (const invalid of [
      { image: '../' + name },
      { image: name, html: 'x' },
      { path: '/file.png' },
      { url: 'https://example.org' },
      { ext: 'html', base64: 'YQ==' },
      { ext: 'exe', base64: 'YQ==' },
      { ext: 'mp3', base64: 'A==' },
      { html: '   ' },
      { html: 'a'.repeat(131073) },
      { ext: 'ogg', base64: Buffer.alloc(131073).toString('base64') },
    ])
      await expect(store.tool(ctx, { ...args, attachments: [...args.attachments, invalid] })).rejects.toThrow(
        'media',
      )
    await expect(
      store.tool(ctx, { ...args, attachments: Array(17).fill(args.attachments[0]) }),
    ).rejects.toThrow('limit')
    for (const action of ['draft', 'reply', 'browse'])
      await expect(store.tool(ctx, { ...args, action })).rejects.toThrow('media')
    await expect(store.request({ ...args, op: 'publish', id: randomUUID(), source: 'text' })).rejects.toThrow(
      'media',
    )
    const human = await upload('png')
    await expect(store.tool(ctx, { ...args, source: '![](' + human.path + ')' })).rejects.toThrow('media')
    expect((await list()).posts).toEqual([])
    expect((await list()).drafts).toEqual([])
    const created = await store.tool(ctx, { action: 'post', attachments: [{ image: name }] })
    expect((await read(created.id)).files).toHaveLength(1)
    expect((await post('![](' + human.path + ')')).kind).toBe('post')
  })

  it('gates autonomous posts on both settings, keeps the real author and enforces the hourly cap', async () => {
    const ctx = {
      agentSlug: 'xyra',
      runOrigin: 'unattended',
      automationOrigin: 'super-agent',
      superAgentShare: true,
    }
    const post = {
      action: 'post',
      source: 'Light and shadow',
      author: 'human',
      attachments: [{ html: '<p>Light</p>' }],
    }
    await expect(store.tool(ctx, post)).rejects.toThrow('disabled')
    await store.request({ op: 'state', field: 'settings', value: { interests: '', proactive: true } })
    await expect(store.tool(ctx, post)).rejects.toThrow('disabled')
    await store.request({
      op: 'state',
      field: 'settings',
      value: { interests: '', proactive: false, superPosts: true },
    })
    await expect(store.tool({ ...ctx, superAgentShare: false }, post)).rejects.toThrow('identity')
    await expect(store.tool({ ...ctx, remote: {} }, post)).rejects.toThrow('identity')
    await expect(store.tool(ctx, { action: 'browse' })).rejects.toThrow('disabled')
    const p = await store.tool(ctx, post)
    expect((await read(p.id)).files[0].type).toBe('text/html')
    expect((await read(p.id)).author).toBe((await store.request({ op: 'list', viewer: 'agent:xyra' })).viewer)
    await expect(store.tool(ctx, post)).rejects.toThrow('limit')
  })

  it('allows local agent discussions and opt-in proactive Muse only, never a view-as write', async () => {
    const cycle = { ...local, muse: true, automationOrigin: 'muse', runOrigin: 'unattended' }
    const xyra = { ...local, agentSlug: 'xyra' }
    await expect(store.tool(cycle, { action: 'browse' })).rejects.toThrow('disabled')
    for (const c of [
      { ...cycle, agentSlug: 'xyra' },
      { ...local, runOrigin: 'unattended' },
      { ...local, remote: {} },
      { ...local, channelSession: true },
      { ...local, ephemeral: true },
      { ...local, standIn: true },
      { ...local, agentSlug: '../human' },
    ]) {
      await expect(store.tool(c, { action: 'post', source: 'Denied' })).rejects.toThrow('identity')
    }
    await store.request({ op: 'state', field: 'settings', value: { interests: 'jazz', proactive: true } })
    expect((await store.tool(cycle, { action: 'browse' })).suggestedTopics).toEqual(['jazz'])
    const p = await store.tool(cycle, { action: 'post', source: 'First #jazz', author: 'human' })
    await expect(store.tool(cycle, { action: 'post', source: 'Second' })).rejects.toThrow('limit')
    const r = await store.tool(xyra, { action: 'reply', target: p.id, source: 'Reply' })
    await store.tool(local, { action: 'reply', target: r.id, source: 'Another' })
    const thread = await read(p.id)
    expect(thread.replies).toHaveLength(2)
    expect(thread.replies[1]).toMatchObject({ root: p.id, parent: r.id, author: thread.author })
    expect(thread.author).not.toBe((await list()).viewer)
    expect((await list()).posts).toHaveLength(1)
    await expect(
      store.request({ op: 'publish', viewer: 'agent:muse', source: 'no', id: randomUUID() }),
    ).rejects.toThrow('identity')
    await expect(store.request({ op: 'remove', target: p.id, checksum: thread.checksum })).rejects.toThrow(
      'changed',
    )
  })
  it('defaults to B and merges changes by independent engines without mixing reader histories', async () => {
    expect((await list()).state.layout).toBe('B')
    const { id } = await post('Read #piano')
    const other = createStore(home)
    await Promise.all([
      store.request({ op: 'state', field: 'layout', value: 'A' }),
      other.request({ op: 'state', field: 'liked', target: id, value: true }),
    ])
    await Promise.all([
      store.tool(local, { action: 'read', target: id }),
      other.tool(local, { action: 'saved', target: id, value: true }),
    ])
    store = createStore(home)
    expect((await list()).state).toMatchObject({ layout: 'A', liked: [id], history: [], saved: [] })
    expect((await store.request({ op: 'list', viewer: 'agent:muse' })).state).toMatchObject({
      layout: 'B',
      history: [id],
      saved: [id],
      liked: [],
    })
    await store.request({ op: 'state', field: 'less', target: id, value: true })
    expect((await list()).ranked).toEqual([])
    expect((await list()).posts).toHaveLength(1)
  })
  it('fails closed on malformed data, partial uploads, duplicate intents, and stale deletion', async () => {
    const partial = await store.request({ op: 'upload', ext: 'mp4', data: 'YQ==', total: 2, offset: 0 })
    await expect(post('![[' + partial.path + ']]')).rejects.toThrow('media')
    await expect(post('---\nfeed_author: "bad"\n---\nbody')).rejects.toThrow('content')
    expect((await list()).posts).toEqual([])
    const intent = { op: 'publish', id: randomUUID(), source: 'Once' }
    const { id } = await store.request(intent)
    expect(id).not.toBe(intent.id)
    await expect(store.request(intent)).rejects.toThrow('changed')
    const { checksum } = await read(id)
    const state = join(root, 'state.json')
    await writeFile(state, '{')
    await expect(store.request({ op: 'state', field: 'layout', value: 'A' })).rejects.toThrow()
    expect(await readFile(state, 'utf8')).toBe('{')
    await writeFile(file(id), 'new edits')
    await expect(store.request({ op: 'remove', target: id, checksum })).rejects.toThrow('changed')
    expect(await readFile(file(id), 'utf8')).toBe('new edits')
  })
  it('retires a whole revision into its author’s trash without erasing a different author’s reply', async () => {
    const { id } = await post('First')
    const reply = await store.tool(local, { action: 'reply', target: id, source: 'Mine' })
    const { checksum } = await read(id)
    expect(await store.request({ op: 'remove', target: id, checksum })).toMatchObject({
      deleted: true,
      revision: 2,
      id,
    })
    expect(await readFile(join(root, 'trash', id, 'post.md'), 'utf8')).toContain('First')
    expect(
      await readFile(join(home, 'agents/muse/plugins/forsion-luoshu/posts', reply.id, 'post.md'), 'utf8'),
    ).toContain('Mine')
    store = createStore(home)
    expect((await list()).posts).toEqual([])
    await expect(read(id)).rejects.toThrow('missing')
  })
  it('does not write through a substituted plugin folder', async () => {
    await mkdir(join(home, 'human'))
    await symlink(
      join(home, 'agents'),
      join(home, 'human/plugins'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    await expect(post('No')).rejects.toThrow('unsafe')
    await expect(readFile(join(home, 'agents/forsion-luoshu/identity'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })
})
