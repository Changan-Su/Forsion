import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { latestReleasedVersion, parseChangelog } from './src/changelogParse'
import { dropletFilter } from '../../lcl/engine/dropletFilter'

const localPath = (file: string) => fileURLToPath(new URL(file, import.meta.url))
const read = (file: string) => readFileSync(localPath(file), 'utf8')

/** Inline at build/dev time so the first painted frame never waits for a module or plugin. */
export function startupAppearanceHtml() {
  const runtime = read('./startupAppearance.js')
  // These two small transparent plates must also work offline and in the sandboxed preview.
  const plates = ['light', 'dark'].map(mode =>
    readFileSync(localPath(`./src/assets/crane-${mode}.webp`)).toString('base64'))
  // Same parser as APP_VERSION (src/changelog.ts itself needs Vite's `?raw` and cannot load in a config).
  const version = latestReleasedVersion(parseChangelog(read('../CHANGELOG.md')))
  return {
    name: 'forsion-startup-appearance',
    transformIndexHtml(html: string) {
      // Function replacer: `$'` and friends in the runtime text must not expand to page HTML.
      return html.replace('<!-- forsion-startup-runtime -->', () => `<script>window.FORSION_APP_VERSION=${JSON.stringify(version)};window.FORSION_CRANE=${JSON.stringify(plates)};${runtime}</script>`)
        .replace('<!-- forsion-windows-motion -->', () => `<script>${read('./windowsMotion.js').replace('/* droplet-filter */', () => JSON.stringify(dropletFilter))}</script>`)
    },
  }
}
