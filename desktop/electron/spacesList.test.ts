/**
 * Space recipe list: an add-on's recipes carry `addon` (development copies too), and when several plugin folders
 * declare the same ID only the folder the loader runs (the first one) contributes recipes.
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readSpaceRecipes } from './spacesList'

let home: string
const recipe = (id: string) => JSON.stringify({ id, name: id, layout: { main: [{ type: 'notes' }], left: [], right: [] } })

async function pluginDir(root: string, manifest: Record<string, unknown>, spaces: string[]): Promise<void> {
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'manifest.json'), JSON.stringify({ name: 'x', version: '1.0.0', apiVersion: 1, ...manifest }))
  for (const s of spaces) {
    await mkdir(join(root, 'spaces', s), { recursive: true })
    await writeFile(join(root, 'spaces', s, 'space.json'), recipe(s))
  }
}

beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'spaces-list-')) })
afterEach(async () => { await rm(home, { recursive: true, force: true }) })

it('a development add-on copy flags its recipes as add-on recipes', async () => {
  const dev = join(home, 'dev', 'demo-addon')
  await pluginDir(dev, { id: 'demo-addon', extends: [{ id: 'base' }] }, ['addon-space'])
  const list = await readSpaceRecipes({ dev: true, addons: true }, {
    homeDir: home, appVersion: '99.0.0', devRoots: async () => [{ id: 'demo-addon', dir: dev, addon: true }],
  })
  expect(list.map((e) => ({ slug: e.slug, plugin: e.plugin, addon: e.addon }))).toEqual([{ slug: 'addon-space', plugin: 'demo-addon', addon: true }])
})

it('two folders with the same ID: only the first folder lists recipes, even when that copy is refused', async () => {
  // The first folder (in directory order) is the one the loader claims; here it declares an unsupported API version.
  await pluginDir(join(home, 'plugins', 'a-copy'), { id: 'same-id', apiVersion: 999 }, ['first-space'])
  await pluginDir(join(home, 'plugins', 'b-copy'), { id: 'same-id' }, ['second-space'])
  const refused = await readSpaceRecipes({ addons: true }, { homeDir: home, appVersion: '99.0.0' })
  expect(refused.map((e) => e.slug)).toEqual([])

  await pluginDir(join(home, 'plugins', 'a-copy'), { id: 'same-id' }, ['first-space'])
  const loaded = await readSpaceRecipes({ addons: true }, { homeDir: home, appVersion: '99.0.0' })
  expect(loaded.map((e) => e.slug)).toEqual(['first-space'])
})
