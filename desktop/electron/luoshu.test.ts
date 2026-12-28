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

  it('defaults to active local permissions and preserves denials across restart and unrelated writes', async () => {
    const flags = [
      'proactive',
      'superPosts',
      'superSocial',
      'superRead',
      'superSave',
      'superFollow',
      'superQuote',
      'superReturn',
      'superLike',
      'superReply',
    ]
    const settings = (value: object) =>
      store.request({ op: 'state', field: 'settings', value: { interests: '', ...value } })
    const initial = await list()
    for (const key of flags) expect(initial.state[key]).toBe(true)
    expect(initial.posts).toEqual([])
    const disabled = Object.fromEntries(flags.map((key) => [key, false]))
    await settings(disabled)
    await store.request({ op: 'state', field: 'hideWelcome', value: true })
    const again = await createStore(home).request({ op: 'list' })
    expect(again.state).toMatchObject({ ...disabled, hideWelcome: true })
    expect(again.posts).toEqual([])
    expect(again.notifications).toEqual([])
    const path = join(root, 'state.json')
    const old = JSON.parse(await readFile(path, 'utf8'))
    delete old.superRead
    await writeFile(path, JSON.stringify(old))
    expect((await list()).state.superRead).toBe(false)
    const damaged = JSON.stringify({ ...old, superPosts: 'yes' })
    await writeFile(path, damaged)
    await expect(settings(disabled)).rejects.toThrow('damaged')
    expect(await readFile(path, 'utf8')).toBe(damaged)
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
    await store.request({
      op: 'state',
      field: 'settings',
      value: { interests: '', proactive: true, superPosts: false },
    })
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
    await expect(store.tool({...ctx,shareAllowed:()=>false},post)).rejects.toThrow('disabled')
    const p = await store.tool(ctx, post)
    expect((await read(p.id)).files[0].type).toBe('text/html')
    expect((await read(p.id)).author).toBe((await store.request({ op: 'list', viewer: 'agent:xyra' })).viewer)
    await expect(store.tool(ctx, post)).rejects.toThrow('limit')
  })

  it('applies action denials to proactive cycles and both scheduled discussion routes', async () => {
    const cycle = { ...local, muse: true, runOrigin: 'unattended', automationOrigin: 'muse' }
    const scheduled = {
      agentSlug: 'xyra',
      runOrigin: 'unattended',
      automationOrigin: 'super-agent',
      superAgentSocial: true,
      socialAllowed: () => true,
    }
    const { id: target } = await post('How does the night sound?')
    const set = (extra: Record<string, boolean>) =>
      store.request({
        op: 'state',
        field: 'settings',
        value: {
          interests: '',
          proactive: true,
          superPosts: false,
          superSocial: false,
          superRead: false,
          superLike: false,
          superReply: false,
          superSave: false,
          superFollow: false,
          ...extra,
        },
      })
    await set({})
    const attempt = (context: object, action: string) =>
      store.tool(context, { action, target, source: 'A nightjar', value: true })
    for (const action of ['post', 'reply', 'browse', 'read', 'saved', 'following', 'liked', 'less', 'draft'])
      await expect(attempt(cycle, action)).rejects.toThrow('disabled')
    expect((await list()).people).toHaveLength(1)
    await set({ superRead: true, superPosts: true, superSocial: true })
    for (const context of [
      cycle,
      { ...scheduled, superAgentRead: true },
      { ...scheduled, superAgentShare: true },
    ]) {
      await store.tool(context, { action: 'browse' })
      for (const action of ['liked', 'reply', 'following', 'saved'])
        await expect(attempt(context, action)).rejects.toThrow('disabled')
    }
    expect((await read(target)).replies).toEqual([])
    await set({ superRead: true, superReply: true })
    await expect(attempt(cycle, 'post')).rejects.toThrow('disabled')
    await attempt(cycle, 'reply')
    await set({})
    await attempt(local, 'draft')
    expect((await list()).drafts).toHaveLength(1)
    expect((await read(target)).replies).toHaveLength(1)
  })

  it('keeps profile fields separate from preferences and limits changes to the local manager', async () => {
    const get = (profile: string, viewer = 'human') =>
      store.request({ op: 'list', profile, viewer }).then((r: any) => r.profile)
    const blank = await get('human')
    expect(blank).toMatchObject({ uid: null, bio: '', following: [], revision: null })
    await expect(readFile(join(root, 'identity'))).rejects.toMatchObject({ code: 'ENOENT' })
    const edit = {
      op: 'saveProfile',
      target: 'human',
      uid: null,
      bio: 'Garden sketches',
      showFollowing: false,
      revision: null,
    }
    await expect(store.request({ ...edit, viewer: 'agent:muse' })).rejects.toThrow('identity')
    await expect(store.request({ ...edit, bio: 'a'.repeat(161) })).rejects.toThrow()
    const { uid, revision } = await store.request(edit)
    await expect(store.request(edit)).rejects.toThrow('changed')
    const { self } = await store.tool(local, { action: 'browse' })
    await store.request({ op: 'state', field: 'following', target: self, value: true })
    expect((await get(uid)).following).toEqual([self])
    expect(await get(uid, 'agent:muse')).toEqual({ uid, bio: 'Garden sketches', threads: [] })
    await store.request({ ...edit, uid, revision, showFollowing: true })
    store = createStore(home)
    expect((await get(uid, 'agent:muse')).following).toEqual([self])
    await expect(store.request({ ...edit, uid, revision })).rejects.toThrow('changed')
    await expect(store.request({ ...edit, uid, target: self })).rejects.toThrow('changed')
    await store.request({ ...edit, uid: self, target: self, bio: 'Clouds' })
    expect(await get(self)).toMatchObject({ bio: 'Clouds', showFollowing: false })
    expect(await get(self)).not.toHaveProperty('following')
    expect((await list()).state).not.toHaveProperty('bio')
    const bad = join(root, 'profile.json')
    await writeFile(bad, '{}')
    await expect(store.request({ ...edit, uid, revision })).rejects.toThrow('damaged')
    expect(await readFile(bad, 'utf8')).toBe('{}')
    expect((await list()).viewer).toBe(uid)
  })

  it('projects only the latest visible reply per thread, without drafts, trash or private activity', async () => {
    const a = await post('First')
    const b = await post('Second')
    const { self } = await store.tool(local, { action: 'browse' })
    const reply = (target: string, source: string) => store.tool(local, { action: 'reply', target, source })
    const old = await reply(a.id, 'Old reply')
    await reply(b.id, 'Second reply')
    const fresh = await reply(old.id, 'Latest reply')
    await store.tool(local, { action: 'draft', source: 'Pending draft' })
    const visible = async () => (await store.request({ op: 'list', profile: self })).profile
    const profile = await visible()
    expect(profile.threads).toHaveLength(2)
    expect(profile.threads[0]).toMatchObject({ id: fresh.id, target: a.id, excerpt: 'Latest reply' })
    expect(JSON.stringify(profile)).not.toMatch(/Old reply|Pending draft|history|saved|interests|private/)
    await store.request({ op: 'remove', target: a.id, checksum: (await read(a.id)).checksum })
    expect((await visible()).threads.map((r: any) => r.target)).toEqual([b.id])
    await expect(store.request({ op: 'list', profile: randomUUID() })).rejects.toThrow('missing')
    await rm(join(home, 'agents', 'muse'), { recursive: true })
    await expect(visible()).rejects.toThrow('identity')
  })

  it('resolves a first mention only on explicit selection and binds it to one local identity', async () => {
    const dir = join(home, 'agents', 'xyra')
    const identity = join(dir, 'plugins', 'forsion-luoshu', 'identity')
    const chosen = (await list()).uninitialized.find((p: any) => p.key === 'agent:xyra')
    const resolve = (extra = {}) => store.request({ op: 'resolveMention', ...chosen, ...extra })
    await expect(resolve({ viewer: 'agent:muse' })).rejects.toThrow('identity')
    await expect(resolve({ key: 'human' })).rejects.toThrow('identity')
    await expect(resolve({ key: 'agent:../muse' })).rejects.toThrow('identity')
    await expect(resolve({ candidate: 'stale' })).rejects.toThrow('changed')
    await expect(readFile(identity)).rejects.toMatchObject({ code: 'ENOENT' })
    const person = await resolve()
    expect(await readFile(identity, 'utf8')).toBe(person.uid)
    await expect(resolve({ candidate: person.uid })).resolves.toEqual(person)
    expect((await list()).people).toEqual([person])
    const inbox = async () => (await store.request({ op: 'list', viewer: person.key })).notifications
    expect(await inbox()).toEqual([])
    const { id } = await store.request({
      op: 'publish',
      id: randomUUID(),
      source: 'Moonlight',
      mentions: [person.uid],
    })
    store = createStore(home)
    expect(await inbox()).toMatchObject([{ id, kind: 'mention' }])
    expect((await list()).posts).toHaveLength(1)
    await rm(dir, { recursive: true })
    await mkdir(dir)
    await writeFile(join(dir, 'config.toml'), 'name = "New"')
    await expect(resolve({ candidate: person.uid })).rejects.toThrow('changed')
    await expect(resolve()).rejects.toThrow('changed')
    await expect(readFile(identity)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('allows local agent discussions and proactive cycles, never a view-as write', async () => {
    const cycle = { ...local, muse: true, automationOrigin: 'muse', runOrigin: 'unattended' }
    const xyra = { ...local, agentSlug: 'xyra' }
    expect((await store.tool(cycle, { action: 'browse' })).feed).toEqual([])
    await store.request({ op: 'state', field: 'settings', value: { interests: '', proactive: false } })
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
  it('edits an Amadeus package in place, guards old checksums and retains discussions and media', async () => {
    const photo = await upload('png', 'original')
    const source = '---\ncustom: quiet\n---\n# Morning\n\n![Light](' + photo.path + ')'
    const { id } = await post(source)
    const p = await read(id)
    const { id: reply } = await store.tool(local, { action: 'reply', target: id, source: 'Hello' })
    await store.request({ op: 'state', field: 'saved', target: id, value: true })
    const other = createStore(home)
    await other.request({ op: 'list' })
    const audio = await upload('wav', 'music')
    const edit = {
      op: 'edit',
      target: id,
      checksum: p.checksum,
      source: source.replace('Morning', 'Afternoon') + '\n\n![[' + audio.path + ']]',
    }
    await expect(store.request({ ...edit, viewer: 'agent:muse' })).rejects.toThrow('identity')
    await expect(store.request({ ...edit, source: '---\nfeed_revision: 300\n---\nSpoof' })).rejects.toThrow(
      'content',
    )
    await expect(store.request({ ...edit, source: '![](media/' + randomUUID() + '.png)' })).rejects.toThrow(
      'media',
    )
    await store.request(edit)
    await expect(other.request({ ...edit, source: 'stale' })).rejects.toThrow('changed')
    const saved = await other.request({ op: 'detail', target: id })
    expect(saved).toMatchObject({
      id,
      author: p.author,
      published: p.published,
      revision: 2,
      cover: photo.path,
      source: edit.source,
    })
    expect(saved.replies[0].id).toBe(reply)
    expect((await list()).state.saved).toEqual([id])
    await expect(
      store.request({ op: 'edit', target: reply, checksum: saved.replies[0].checksum, source: 'No' }),
    ).rejects.toThrow('changed')
    await store.request({ ...edit, checksum: saved.checksum, source: '![[' + audio.path + ']]' })
    const latest = await read(id)
    expect(latest.cover).toBeUndefined()
    expect(latest.files).toHaveLength(1)
    expect((await store.request({ op: 'media', target: id, path: audio.path, offset: 0 })).data).toBe(
      Buffer.from('music').toString('base64'),
    )
    await expect(readFile(join(root, 'posts', id, photo.path))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('restores posts and replies without reviving stale edits or overwriting a destination', async () => {
    const { id } = await post('Sunrise')
    const reply = await store.request({ op: 'publish', parent: id, source: 'Hi', id: randomUUID() })
    const p = await read(id)
    const r = await read(reply.id)
    const item = { target: id, checksum: p.checksum }
    const child = { target: reply.id, checksum: r.checksum }
    await store.request({ op: 'remove', ...child })
    await store.request({ op: 'remove', ...item })
    store = createStore(home)
    expect((await list()).trash).toHaveLength(2)
    expect((await store.request({ op: 'list', viewer: 'agent:muse' })).trash).toEqual([])
    await expect(store.request({ op: 'restore', ...child })).rejects.toThrow('missing')
    await expect(store.request({ op: 'restore', ...item, viewer: 'agent:muse' })).rejects.toThrow('identity')
    await expect(store.request({ op: 'restore', ...item, checksum: 'bad' })).rejects.toThrow('changed')
    await mkdir(join(root, 'posts', id))
    await expect(store.request({ op: 'restore', ...item })).rejects.toThrow('changed')
    await rm(join(root, 'posts', id), { recursive: true })
    await store.request({ op: 'restore', ...item })
    await store.request({ op: 'restore', ...child })
    await expect(store.request({ op: 'edit', ...item, source: 'old' })).rejects.toThrow('changed')
    const thread = await read(id)
    expect(thread.revision).toBe(3)
    expect(thread.replies.map((x: { id: string }) => x.id)).toEqual([reply.id])
    await store.request({ op: 'edit', ...child, checksum: thread.replies[0].checksum, source: 'Updated' })
    expect((await read(id)).replies[0].body).toBe('Updated')
    expect((await list()).trash).toEqual([])
  })

  it('keeps assisted and request receipts through edits, trash and permanent removal', async () => {
    const draft = await store.tool(local, { action: 'draft', source: 'For review' })
    const input = {
      op: 'publish',
      source: 'Initial',
      id: randomUUID(),
      confirmed: true,
      draft: draft.id,
      checksum: (await read(draft.id)).checksum,
    }
    const { id } = await store.request(input)
    await store.request({ op: 'edit', target: id, checksum: (await read(id)).checksum, source: 'Revised' })
    const p = await read(id)
    expect(p.assisted).toBeTruthy()
    const item = { target: id, checksum: p.checksum }
    await store.request({ op: 'remove', ...item })
    await expect(store.request({ op: 'purge', ...item, checksum: 'wrong' })).rejects.toThrow('changed')
    expect((await list()).trash).toHaveLength(1)
    await expect(store.request({ op: 'purge', ...item })).rejects.toThrow('confirm')
    await store.request({ op: 'purge', ...item, confirmed: true })
    store = createStore(home)
    expect((await list()).drafts).toEqual([])
    expect((await list()).trash).toEqual([])
    await expect(store.request(input)).rejects.toThrow('changed')
    await expect(store.request({ ...input, id: randomUUID() })).rejects.toThrow()
    await expect(readFile(join(root, 'trash', id, 'post.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(JSON.parse(await readFile(join(root, 'retired', id), 'utf8'))).toEqual({
      draft: draft.id,
      request: input.id,
    })
  })

  it('cleans interrupted purges on a later write without treating partial files as a post', async () => {
    const ledger = join(root, 'retired')
    await post('Still here')
    const id = randomUUID()
    const pending = join(ledger, '.purge-' + id)
    const unrelated = join(ledger, '.purge-' + randomUUID())
    await mkdir(pending, { recursive: true })
    await mkdir(unrelated)
    await writeFile(join(pending, 'fragment'), 'left over')
    await writeFile(join(unrelated, 'keep'), 'unknown')
    await writeFile(join(ledger, id), JSON.stringify({ request: randomUUID() }))
    store = createStore(home)
    expect((await list()).issues).toBe(0)
    expect((await list()).trash).toEqual([])
    await post('Another')
    expect((await list()).posts).toHaveLength(2)
    await expect(readFile(join(pending, 'fragment'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(unrelated, 'keep'), 'utf8')).toBe('unknown')
  })

  it('explains local topic and author signals, allows opting out and keeps readers isolated', async () => {
    const share = async (agentSlug: string, source: string) =>
      (await store.tool({ ...local, agentSlug }, { action: 'post', source })).id
    const a = await share('muse', 'Evening #art')
    const b = await share('xyra', 'Sunrise #art')
    const c = await share('muse', 'Birds')
    const d = await share('xyra', 'Piano #jazz')
    const state = (field: string, target: string, value = true) =>
      store.request({ op: 'state', field, target, value })
    const prefs = (personalized: boolean) =>
      store.request({
        op: 'state',
        field: 'settings',
        value: { personalized, proactive: false, interests: 'jazz' },
      })
    await state('saved', a)
    await state('history', a)
    let result = await list()
    expect(result.reasons[b]).toEqual({ reason: 'topic', tag: 'art' })
    expect(result.reasons[c].reason).toBe('author')
    expect(result.ranked.indexOf(b)).toBeLessThan(result.ranked.indexOf(d))
    expect((await store.request({ op: 'list', viewer: 'agent:xyra' })).reasons[b].reason).toBe('recent')
    await prefs(true)
    expect((await list()).reasons[d]).toEqual({ reason: 'interest', tag: 'jazz' })
    await state('less', d)
    await prefs(false)
    store = createStore(home)
    result = await list()
    expect(result.ranked).toEqual(
      result.posts.map((p: { id: string }) => p.id).filter((id: string) => id !== d),
    )
    expect(result.reasons[b].reason).toBe('latest')
    const restored = await state('less', d, false)
    expect(restored.ranked).toEqual(result.posts.map((p: { id: string }) => p.id))
    await prefs(true)
    expect((await list()).ranked[0]).toBe(d)
  })
  it('routes only direct notifications, deduplicates reactions and marks a visible snapshot as read', async () => {
    const { id } = await post('A quiet road')
    const viewer = (await list()).viewer
    const xyra = { ...local, agentSlug: 'xyra' }
    const like = { action: 'liked', target: id, value: true }
    await store.tool(local, like)
    await store.tool(local, like)
    await store.tool(local, { action: 'following', target: viewer, value: true })
    const c = await store.tool(local, { action: 'reply', target: id, source: 'Early light' })
    await store.tool(xyra, { action: 'reply', target: c.id, source: 'Only for Muse' })
    const r = await store.request({ op: 'publish', parent: c.id, id: randomUUID(), source: 'Thanks' })
    const first = (await list()).notifications
    expect(first.map((n: any) => n.kind).sort()).toEqual(['comment', 'following', 'liked'])
    expect(first.every((n: any) => n.unread)).toBe(true)
    expect(JSON.stringify(first)).not.toContain('Only for Muse')
    const other = createStore(home)
    const answer = await other.tool(xyra, { action: 'reply', target: r.id, source: 'Hello' })
    const seen = { op: 'state', field: 'seen', value: first.map((n: any) => n.id) }
    await expect(store.request({ ...seen, viewer: 'agent:muse' })).rejects.toThrow('identity')
    await store.request(seen)
    store = createStore(home)
    expect((await list()).notifications.filter((n: any) => n.unread)).toMatchObject([
      { id: answer.id, kind: 'reply', target: id },
    ])
    expect((await store.request({ op: 'list', viewer: 'agent:muse' })).notifications).toHaveLength(2)
    await store.tool(local, { ...like, value: false })
    await store.tool(local, { action: 'following', target: viewer, value: false })
    expect((await list()).notifications).toHaveLength(2)
    await store.tool(local, like)
    expect((await list()).notifications.find((n: any) => n.kind === 'liked').unread).toBe(true)
    await store.request({ op: 'remove', target: id, checksum: (await read(id)).checksum })
    expect((await list()).notifications).toEqual([])
  })

  it('reverts exactly the given human receipts for a desktop undo, never an agent view', async () => {
    const { id } = await post('A quiet road')
    const me = (await list()).viewer
    const a = await store.tool(local, { action: 'reply', target: id, source: 'First' })
    const b = await store.tool(local, { action: 'reply', target: id, source: 'Second' })
    // Muse holds a receipt for the same ID in its own state.
    const museState = join(home, 'agents/muse/plugins/forsion-luoshu/state.json')
    const muse = { ...(await store.request({ op: 'list', viewer: 'agent:muse' })).state, seen: [a.id] }
    await writeFile(museState, JSON.stringify(muse))
    store = createStore(home)
    await store.request({ op: 'state', field: 'seen', value: [b.id] })
    // Only receipts this write added come back, so undo never drops b.
    expect((await store.request({ op: 'state', field: 'seen', value: [a.id, b.id], expect: me })).changed).toEqual([a.id])
    await expect(store.request({ op: 'state', field: 'seen', value: [a.id], expect: 'someone-else' })).rejects.toThrow('changed')
    const unseen = { op: 'state', field: 'unseen', value: [a.id], expect: me }
    await expect(store.request({ ...unseen, value: 'x' })).rejects.toThrow()
    await expect(store.request({ ...unseen, value: Array(201).fill(a.id) })).rejects.toThrow()
    await expect(store.tool(local, { action: 'unseen', target: a.id, value: true })).rejects.toThrow()
    expect((await store.request(unseen)).changed).toEqual([a.id])
    store = createStore(home)
    const after = (await list()).notifications
    expect(after.find((n: any) => n.id === a.id).unread).toBe(true)
    expect(after.find((n: any) => n.id === b.id).unread).toBe(false)
    expect(JSON.parse(await readFile(museState, 'utf8')).seen).toEqual([a.id])
  })

  it('delivers explicit UID mentions once, keeps the reasons, and never infers mentions from Markdown', async () => {
    const { id } = await post('Initial')
    const human = (await list()).viewer
    const xyra = { ...local, agentSlug: 'xyra' }
    const first = await store.tool(local, { action: 'reply', target: id, source: 'First' })
    const muse = (await read(id)).replies[0].author
    const reply = (source: string, mentions?: string[]) =>
      store.tool(xyra, { action: 'reply', target: first.id, source, mentions })
    await reply('> @human @Test')
    expect((await list()).notifications.map((e: any) => e.id)).toEqual([first.id])
    await expect(reply('Unknown', [randomUUID()])).rejects.toThrow('identity')
    await expect(reply('Duplicate', [muse, muse])).rejects.toThrow('identity')
    const change = (field: string, value: boolean) => store.request({ op: 'state', field, target: id, value })
    await change('subscription', true)
    const update = await reply('A reply in a followed discussion')
    const mention = await reply('A question', [human, muse])
    const { feed } = await store.tool(xyra, { action: 'browse' })
    const detail = await store.tool(xyra, { action: 'read', target: feed[0].replyRef })
    expect(detail.id).toBe(id)
    await expect(store.tool(xyra, { action: 'reply', target: detail.replyRef.slice(0, -1), source: 'Invalid' }))
      .rejects.toThrow()
    const direct = await store.tool(xyra, { action: 'reply', target: detail.replyRef, source: 'Direct', mentions: [human] })
    await change('mute', true)
    await change('subscription', false)
    await reply('No longer followed')
    store = createStore(home)
    const messages = (await list()).notifications
    expect(messages).toHaveLength(4)
    expect(messages.every((e: any) => e.muted && e.unread)).toBe(true)
    expect(messages.find((e: any) => e.id === update.id).kind).toBe('discussion')
    expect(messages.find((e: any) => e.id === direct.id)).toMatchObject({
      kind: 'mention', reasons: ['mention', 'comment', 'discussion'],
    })
    expect(messages.find((e: any) => e.id === mention.id).reasons).toEqual(['mention', 'discussion'])
    await store.request({ op: 'state', field: 'seen', value: [mention.id] })
    const agent = await store.request({ op: 'list', viewer: 'agent:muse' })
    expect(agent.notifications.filter((e: any) => e.id === mention.id)).toMatchObject([
      { unread: true, reasons: ['mention', 'reply'] },
    ])
    await change('mute', false)
    expect((await list()).notifications.some((e: any) => e.muted)).toBe(false)
    await expect(store.request({ op: 'state', field: 'mute', viewer: 'agent:muse', target: id, value: true }))
      .rejects.toThrow('identity')
  })

  it('keeps selected post recipients stable across edits and fails closed on corrupt preferences', async () => {
    const agent = await store.tool(local, { action: 'post', source: 'Agent' })
    const uid = (await read(agent.id)).author
    const key = randomUUID()
    const copy = await store.request({ op: 'saveWorking', target: key, source: 'Look', mentions: [uid] })
    store = createStore(home)
    const loaded = await store.request({ op: 'working', target: key })
    expect(loaded.mentions).toEqual([uid])
    const publish = { op: 'publish', id: key, source: 'Look', working: copy.checksum }
    await expect(store.request(publish)).rejects.toThrow('changed')
    const { id } = await store.request({ ...publish, mentions: loaded.mentions })
    await store.request({ op: 'edit', target: id, source: 'Updated', checksum: (await read(id)).checksum })
    expect((await read(id)).mentions).toEqual([uid])
    const events = async () => (await store.request({ op: 'list', viewer: 'agent:muse' })).notifications
    expect(await events()).toMatchObject([{ id, kind: 'mention', unread: true }])
    await store.tool(local, { action: 'read', target: id })
    expect(await events()).toMatchObject([{ id, unread: false }])
    const broken = JSON.stringify({ ...(await list()).state, subscriptions: [{ target: id, start: 'bad' }] })
    await writeFile(join(root, 'state.json'), broken)
    await expect(store.request({ op: 'state', field: 'mute', target: id, value: true })).rejects.toThrow('damaged')
    expect(await readFile(join(root, 'state.json'), 'utf8')).toBe(broken)
  })

  it('does not repeatedly schedule or mark read a directed reply seen only as an excerpt', async () => {
    const { id } = await post('Test')
    const parent = await store.tool(local, { action: 'reply', target: id, source: 'Question' })
    await store.request({ op: 'publish', id: randomUUID(), parent: parent.id, source: 'Long answer '.repeat(60) })
    await store.request({ op: 'state', field: 'settings',
      value: { interests: '', proactive: false, superPosts: true, superSocial: true } })
    const ctx = { agentSlug: 'muse', runOrigin: 'unattended', automationOrigin: 'super-agent',
      superAgentShare: true, superAgentSocial: true, socialAllowed: () => true }
    await store.tool({ ...local, agentSlug: 'xyra' }, { action: 'reply', target: id, source: 'Side conversation' })
    const { token, reply } = await store.tool(ctx, { action: 'browse' })
    expect(reply).toContain('Long answer')
    await store.tool(ctx, { action: 'read', token })
    expect(await store.tool(ctx, { action: 'browse' })).toEqual({ empty: true })
    const agent = await store.request({ op: 'list', viewer: 'agent:muse' })
    expect(agent.notifications).toMatchObject([{ unread: true }])
  })

  it('allows one directed return per scheduled participant, then stops with no extra human delivery', async () => {
    const { id } = await post('Discuss')
    const turn = async (agentSlug: string, source?: string) => {
      const ctx = { agentSlug, runOrigin: 'unattended', automationOrigin: 'super-agent',
        superAgentShare: true, superAgentSocial: true, socialAllowed: () => true }
      const candidate = await store.tool(ctx, { action: 'browse' })
      if (!source) return candidate
      expect(candidate.token).toBeTruthy()
      return store.tool(ctx, { action: 'reply', token: candidate.token, source })
    }
    await store.request({ op: 'state', field: 'settings',
      value: { interests: '', proactive: false, superPosts: true, superSocial: true } })
    await turn('muse', 'Start')
    expect(await turn('muse')).toEqual({ empty: true })
    await turn('xyra', 'Question')
    await turn('muse', 'Return')
    await turn('xyra', 'Conclusion')
    expect(await turn('muse')).toEqual({ empty: true })
    expect(await turn('xyra')).toEqual({ empty: true })
    const replies = (await read(id)).replies
    expect(replies.map((r: any) => r.parent)).toEqual([id, ...replies.slice(0, 3).map((r: any) => r.id)])
    expect((await list()).notifications).toHaveLength(1)
  })

  it('projects independent receipts and acknowledges only the replies actually delivered to an agent', async () => {
    const xyra = { ...local, agentSlug: 'xyra' }
    const { id } = await post('Study')
    const comment = await store.tool(local, { action: 'reply', target: id, source: 'A' })
    const reply = await store.tool(xyra, { action: 'reply', target: comment.id, source: 'B' })
    await store.tool(local, { action: 'reply', target: reply.id, source: 'C' })
    const inbox = async () => store.request({ op: 'activity' })
    const counts = async () => Object.fromEntries((await inbox()).recipients.map((r: any) =>
      [r.key, r.events.filter((e: any) => e.unread).length]))
    const first = await inbox()
    expect(first.recipients.every((r: any) => Object.keys(r).sort().join() === 'events,key,uid')).toBe(true)
    expect(await store.request({ op: 'activity', version: first.version })).toEqual({ version: first.version })
    expect(await counts()).toEqual({ human: 1, 'agent:muse': 1, 'agent:xyra': 1 })
    await store.request({ op: 'list', viewer: 'agent:muse' })
    await read(id)
    await store.request({ op: 'state', field: 'seen', value: [comment.id, reply.id] })
    expect(await counts()).toEqual({ human: 0, 'agent:muse': 1, 'agent:xyra': 1 })
    await expect(store.tool({ ...local, remote: true }, { action: 'read', target: id })).rejects.toThrow('identity')
    await store.tool(local, { action: 'read', target: id })
    expect(await counts()).toEqual({ human: 0, 'agent:muse': 0, 'agent:xyra': 1 })
    store = createStore(home)
    expect(await counts()).toEqual({ human: 0, 'agent:muse': 0, 'agent:xyra': 1 })
  })

  it('keeps replies unread when a long thread can be truncated by the engine', async () => {
    const { id } = await post('Long discussion')
    const parent = await store.tool(local, { action: 'reply', target: id, source: 'Question' })
    const xyra = { ...local, agentSlug: 'xyra' }
    const ids = []
    for (let i = 0; i < 31; i++) {
      const reply = await store.tool(xyra, { action: 'reply', target: parent.id, source: 'Part ' + i })
      ids.push(reply.id)
    }
    const result = await store.tool(local, { action: 'read', target: id })
    expect(result.replies).toHaveLength(30)
    const { recipients } = await store.request({ op: 'activity' })
    const muse = recipients.find((r: any) => r.key === 'agent:muse')
    expect(muse.events.filter((e: any) => e.unread).map((e: any) => e.id).sort()).toEqual(ids.sort())
  })

  it('invalidates a warm projection after registry removal even without a feed write', async () => {
    const { id } = await post('Discussion')
    await store.tool(local, { action: 'reply', target: id, source: 'Temporary' })
    const before = await store.request({ op: 'activity' })
    expect(before.recipients).toHaveLength(2)
    await rm(join(home, 'agents', 'muse'), { recursive: true })
    const after = await store.request({ op: 'activity', version: before.version })
    expect(after.recipients.map((r: any) => r.key)).toEqual(['human'])
    expect(after.recipients[0].events).toEqual([])
  })

  it('ignores agent folders without a config or Luoshu data, but still reports ones that hold data', async () => {
    const { id } = await post('Topic')
    // Work folders and leftovers next to real agents: no config.toml, no feed data.
    await mkdir(join(home, 'agents', 'scratch-work'), { recursive: true })
    await writeFile(join(home, 'agents', 'scratch-work', 'notes.md'), 'x')
    await mkdir(join(home, 'agents', 'leftover', 'plugins', 'other-plugin'), { recursive: true })
    store = createStore(home)
    expect((await list()).issues).toBe(0)
    const clean = await store.request({ op: 'activity' })
    expect(clean.incomplete).toBe(false)
    expect(clean.recipients.map((r: any) => r.key).sort()).toEqual(['human'])
    // A warm projection stays cached instead of rescanning on every poll.
    expect(await store.request({ op: 'activity', version: clean.version })).toEqual({ version: clean.version })
    await expect(store.request({ op: 'state', field: 'subscription', target: id, value: true })).resolves.toBeTruthy()

    // Feed data without a config is uncertain: keep reporting it, never read it as empty.
    const orphan = join(home, 'agents', 'orphan', 'plugins', 'forsion-luoshu')
    await mkdir(orphan, { recursive: true })
    await writeFile(join(orphan, 'identity'), randomUUID())
    store = createStore(home)
    expect((await list()).issues).toBe(1)
    expect((await store.request({ op: 'activity' })).incomplete).toBe(true)
    // An incomplete catalogue still blocks subscription writes and leaves state untouched.
    await store.request({ op: 'state', field: 'liked', target: id, value: true })
    const state = await readFile(join(root, 'state.json'), 'utf8')
    await expect(store.request({ op: 'state', field: 'subscription', target: id, value: false })).rejects.toThrow('damaged')
    expect(await readFile(join(root, 'state.json'), 'utf8')).toBe(state)
    await rm(join(home, 'agents', 'orphan'), { recursive: true })

    // A linked plugins/ (dangling here) is uncertain too, not missing data.
    await mkdir(join(home, 'agents', 'linked'))
    await symlink(join(home, 'nowhere'), join(home, 'agents', 'linked', 'plugins'))
    store = createStore(home)
    expect((await list()).issues).toBe(1)
    await rm(join(home, 'agents', 'linked'), { recursive: true })

    // A damaged post of a registered agent is still an issue.
    const muse = { ...local, agentSlug: 'muse' }
    const own = await store.tool(muse, { action: 'post', source: 'Mine' })
    await writeFile(join(home, 'agents/muse/plugins/forsion-luoshu/posts', own.id, 'post.md'), 'broken')
    store = createStore(home)
    expect((await list()).issues).toBe(1)
  })

  it('keeps a displaced notification read when a newer like is withdrawn', async () => {
    const earlier = await post('Another thread')
    const older = await store.tool(local, { action: 'reply', target: earlier.id, source: 'Older unread' })
    const { id } = await post('Test thread')
    const reply = await store.tool(local, { action: 'reply', target: id, source: 'One' })
    const posts = join(home, 'agents/muse/plugins/forsion-luoshu/posts')
    const raw = await readFile(join(posts, reply.id, 'post.md'), 'utf8')
    for (let i = 1; i < 200; i++) {
      const rid = randomUUID()
      await mkdir(join(posts, rid))
      await writeFile(join(posts, rid, 'post.md'), raw.replaceAll(reply.id, rid))
    }
    store = createStore(home)
    const muted = await store.request({ op: 'state', field: 'mute', target: id, value: true })
    expect(muted.notifications).toEqual((await list()).notifications)
    expect(muted.notifications.some((e: any) => e.id === older.id && !e.muted)).toBe(true)
    await store.request({ op: 'state', field: 'mute', target: id, value: false })
    const ids = (await list()).notifications.map((n: any) => n.id)
    expect(ids).toHaveLength(200)
    const like = { action: 'liked', target: id, value: true }
    await store.tool(local, like)
    await store.request({ op: 'state', field: 'seen', value: ids })
    expect((await list()).notifications.filter((n: any) => n.unread)).toHaveLength(1)
    await store.tool(local, { ...like, value: false })
    expect((await list()).notifications.every((n: any) => !n.unread)).toBe(true)
  })

  it.each(['saved', 'following', 'quote'])('rechecks independent consent for %s', async (action) => {
    const ctx = {
      agentSlug: 'xyra',
      runOrigin: 'unattended',
      automationOrigin: 'super-agent',
      superAgentSocial: true,
      superAgentRead: true,
      superAgentShare: action === 'quote',
      socialAllowed: () => true,
    }
    const allow = (enabled: boolean) =>
      store.request({
        op: 'state',
        field: 'settings',
        value: {
          interests: '',
          proactive: false,
          superPosts: action === 'quote',
          superRead: true,
          superSave: enabled,
          superQuote: enabled,
          superFollow: enabled,
          superReply: false,
        },
      })
    const item = await post('A public note about astronomy')
    await allow(true)
    const {token}=await store.tool(ctx,{action:'browse'})
    await expect(store.tool(ctx,{action:'reply',source:'unapproved',token})).rejects.toThrow('disabled')
    await allow(false)
    await expect(store.tool(ctx,{action,token})).rejects.toThrow('disabled')
    await allow(true)
    await expect(store.tool(ctx,{action,token})).rejects.toThrow('changed')
    const fresh=await store.tool(ctx,{action:'browse'})
    await store.tool(ctx,{action,token:fresh.token})
    const view=await store.request({op:'list',viewer:'agent:xyra'})
    if(action==='saved') expect(view.state.saved).toContain(item.id)
    if(action==='following') expect(view.state.following).toHaveLength(1)
    if(action==='quote') expect(view.posts).toHaveLength(2)
    await expect(store.tool(ctx,{action,token})).rejects.toThrow()
  })

  it('requires a fresh decision after each individual permission change and revisits only new replies', async () => {
    const ctx = {agentSlug:'xyra',runOrigin:'unattended',automationOrigin:'super-agent',
      superAgentSocial:true, superAgentRead:true, socialAllowed:()=>true}
    const policy = (extra: Record<string,boolean>) => store.request({op:'state',field:'settings',value:{
      interests:'',proactive:false,superPosts:false,superRead:true,superReturn:false,superReply:false,superLike:false,...extra}})
    const browse = () => store.tool(ctx,{action:'browse'})
    const item = await post('Which star is nearest?')
    await policy({superRead:false})
    await expect(browse()).rejects.toThrow('disabled')
    await policy({superLike:true})
    const first = await browse()
    expect(first.canLike).toBe(true)
    await policy({superReply:true})
    await expect(store.tool(ctx,{action:'liked',token:first.token})).rejects.toThrow('disabled')
    const answer = {action:'reply',source:'The Sun.',token:(await browse()).token}
    await policy({})
    await expect(store.tool(ctx,answer)).rejects.toThrow('disabled')
    await policy({superReply:true})
    await expect(store.tool(ctx,answer)).rejects.toThrow('changed')
    await store.tool(ctx,{...answer,token:(await browse()).token})
    await store.tool(local,{action:'reply',target:item.id,source:'And beyond our solar system?'})
    expect(await browse()).toEqual({empty:true})
    await policy({superReturn:true})
    const latest = await browse()
    expect(latest.reply).toBe('And beyond our solar system?')
    await policy({})
    await expect(store.tool(ctx,{action:'read',token:latest.token})).rejects.toThrow('changed')
    await policy({superReturn:true})
    await store.tool(ctx,{action:'read',token:(await browse()).token})
    expect(await browse()).toEqual({empty:true})
  })

  it('binds background decisions to one public excerpt, reader, revision and live consent', async () => {
    const ctx = {
      agentSlug: 'xyra',
      runOrigin: 'unattended',
      automationOrigin: 'super-agent',
      superAgentShare: true,
      superAgentSocial: true,
      socialAllowed: () => true,
    }
    const consent = (superSocial: boolean, superPosts = true) =>
      store.request({
        op: 'state',
        field: 'settings',
        value: { interests: 'piano', proactive: false, superPosts, superSocial },
      })
    const browse = () => store.tool(ctx, { action: 'browse' })
    const { id } = await post('---\nprivate: metadata\n---\n#piano   Which chord?')
    await store.tool(local, { action: 'draft', source: 'private draft' })
    await post('Unrelated')
    await consent(false)
    await expect(browse()).rejects.toThrow('disabled')
    await consent(true, false)
    await expect(browse()).rejects.toThrow('disabled')
    await consent(true)
    await expect(store.tool({ ...ctx, socialAllowed: () => false }, { action: 'browse' })).rejects.toThrow(
      'disabled',
    )
    const first = await browse()
    expect(first).not.toHaveProperty('topics')
    expect(first.post).toContain('Which chord?')
    expect(JSON.stringify(first)).not.toMatch(/metadata|draft|Unrelated/)
    const answer = { action: 'reply', token: first.token, source: 'Try a ninth' }
    for (const action of ['reply', 'liked', 'read']) {
      let calls = 0
      await expect(
        store.tool({ ...ctx, socialAllowed: () => ++calls === 1 }, { ...answer, action }),
      ).rejects.toThrow('disabled')
      expect((await browse()).token).toBe(first.token)
      expect((await list()).notifications).toHaveLength(0)
    }
    await expect(store.tool({ ...ctx, agentSlug: 'muse' }, answer)).rejects.toThrow('changed')
    await expect(store.tool(ctx, { ...answer, action: 'post' })).rejects.toThrow('disabled')
    await expect(store.tool(ctx, { ...answer, source: '[click](https://example.org)' })).rejects.toThrow(
      'content',
    )
    await consent(false)
    await expect(store.tool(ctx, answer)).rejects.toThrow('disabled')
    await consent(true)
    await store.request({
      op: 'edit',
      target: id,
      checksum: (await read(id)).checksum,
      source: '#piano New question',
    })
    await expect(store.tool(ctx, answer)).rejects.toThrow('changed')
    const next = await browse()
    const stamp = join(home, 'plugin-data/forsion-luoshu/generation')
    const old = await readFile(stamp)
    const parent = await createStore(home).tool(local, {
      action: 'reply',
      target: id,
      source: 'Try a seventh',
    })
    await writeFile(stamp, old)
    await expect(store.tool(ctx, { ...answer, token: next.token })).rejects.toThrow('changed')
    const last = await browse()
    expect(last.reply).toBe('Try a seventh')
    await store.tool(ctx, { ...answer, token: last.token, target: randomUUID() })
    expect((await read(id)).replies[1].parent).toBe(parent.id)
    await expect(store.tool(ctx, { ...answer, token: last.token })).rejects.toThrow('changed')
    expect((await list()).notifications).toHaveLength(1)
    const remaining = await browse()
    await store.tool(ctx, { action: 'liked', token: remaining.token })
    expect((await list()).notifications).toHaveLength(2)
    expect(await browse()).toEqual({ empty: true })
    const silent = await post('A third topic')
    await store.tool(ctx, { action: 'read', token: (await browse()).token })
    expect((await store.request({ op: 'list', viewer: 'agent:xyra' })).state.history).toContain(silent.id)
    expect((await list()).notifications).toHaveLength(2)
  })
  it('keeps personal working copies private, recovers media after restart and publishes in album order', async () => {
    const target = randomUUID()
    const a = await upload('webp', 'one'),
      b = await upload('png', 'two')
    const source = '---\nlayout: canvas\n---\nPrivate study\n\n![a](' + a.path + ')\n\n![b](' + b.path + ')'
    const args = { op: 'saveWorking', source, target, cover: b.path, hints: { [b.path]: 1.5, absent: 40 } }
    const { checksum } = await store.request(args)
    const other = createStore(home)
    const loaded = await other.request({ op: 'working', target })
    expect(loaded).toMatchObject({ source, cover: b.path, checksum })
    const reader = await list()
    expect(reader.personal.drafts).toHaveLength(1)
    expect(reader.drafts).toEqual([])
    expect(reader.posts).toEqual([])
    expect(await other.request({ op: 'list', viewer: 'agent:muse' })).not.toHaveProperty('personal')
    expect(JSON.stringify(await other.tool(local, { action: 'browse' }))).not.toContain('Private study')
    await expect(other.request({ op: 'working', target, viewer: 'agent:muse' })).rejects.toThrow('identity')
    await expect(other.request({ op: 'detail', target })).rejects.toThrow()
    expect((await other.request({ op: 'workingMedia', target, path: b.path, offset: 0 })).data).toBe(
      Buffer.from('two').toString('base64'),
    )
    const publish = { op: 'publish', source, id: target, working: checksum }
    await expect(other.request({ ...publish, source: 'different' })).rejects.toThrow('changed')
    const at = join(root, 'drafts', target)
    const stale = await readFile(join(at, 'draft.md'))
    const { id } = await other.request(publish)
    await mkdir(at, { recursive: true })
    await writeFile(join(at, 'draft.md'), stale)
    await writeFile(join(at, 'publishing'), id)
    await expect(store.request({ ...args, checksum })).rejects.toThrow('changed')
    await expect(store.request({ op: 'workingMedia', target, path: b.path, offset: 0 })).rejects.toThrow(
      'missing',
    )
    await expect(store.request({ op: 'working', target })).rejects.toThrow('missing')
    await rm(at, { recursive: true })
    const detail = await read(id)
    expect(detail.source).toBe(source)
    expect(detail.files.map((f: any) => f.path)).toEqual([a.path, b.path])
    expect(detail.cover).toBe(b.path)
    expect(detail.hints).toEqual({ [b.path]: 1.5 })
    expect((await list()).personal.drafts).toEqual([])
    await expect(store.request({ ...args, checksum })).rejects.toThrow('changed')
    await expect(store.request(args)).rejects.toThrow('changed')
    await expect(store.request(publish)).rejects.toThrow('changed')
    await store.request({ op: 'edit', target: id, source: source + '\n', checksum: detail.checksum })
    expect((await read(id)).cover).toBe(b.path)
  })
  it('recovers a conflicting draft with its own copy of the retained photo', async () => {
    const target = randomUUID(),
      photo = await upload('png', 'image')
    const source = '![pic](' + photo.path + ')'
    const args = { op: 'saveWorking', target, source }
    const { checksum, owner } = await store.request(args)
    await createStore(home).request({ ...args, checksum, source: 'first ' + source })
    await expect(store.request({ ...args, checksum, source: 'second ' + source })).rejects.toThrow('changed')
    const fork = { ...args, target: randomUUID(), source: 'second ' + source, owner, forkFrom: target }
    await expect(store.request({ ...fork, owner: randomUUID() })).rejects.toThrow('identity')
    await store.request(fork)
    expect((await store.request({ op: 'working', target })).source).toBe('first ' + source)
    expect((await store.request({ op: 'working', target: fork.target })).source).toBe(fork.source)
    await rm(join(root, 'drafts', target, photo.path))
    expect(
      (await store.request({ op: 'workingMedia', target: fork.target, path: photo.path, offset: 0 })).data,
    ).toBe(Buffer.from('image').toString('base64'))
  })
  it('rejects stale saves, unsafe media, and damaged drafts without overwriting other work', async () => {
    const target = randomUUID(),
      other = createStore(home)
    const args = { op: 'saveWorking', source: 'unfinished\n---\n', target }
    const { checksum } = await store.request(args)
    const next = await other.request({ ...args, source: 'other text', checksum })
    await expect(store.request({ ...args, checksum, source: '' })).rejects.toThrow('changed')
    await expect(store.request({ ...args, checksum: next.checksum, cover: 'bad' })).rejects.toThrow('media')
    const photo = await upload('png')
    const source = '![pic](' + photo.path + ')'
    const updated = await store.request({ ...args, source, checksum: next.checksum })
    const at = join(root, 'drafts', target)
    await rm(join(at, photo.path))
    await symlink(join(at, 'draft.md'), join(at, photo.path))
    await expect(
      store.request({ op: 'publish', id: target, source, working: updated.checksum }),
    ).rejects.toThrow()
    expect((await list()).posts).toEqual([])
    expect((await list()).personal.drafts).toHaveLength(1)
    await store.request({ ...args, source: '', checksum: updated.checksum })
    expect((await list()).personal.drafts).toEqual([])
    await store.request(args)
    await writeFile(join(at, 'draft.md'), 'corrupt')
    expect((await list()).personal.damaged).toBe(true)
    await expect(store.request(args)).rejects.toThrow()
    expect(await readFile(join(at, 'draft.md'), 'utf8')).toBe('corrupt')
  })
})
