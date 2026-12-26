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
  const script = `window.FORSION_APP_VERSION=${JSON.stringify(version)};window.FORSION_CRANE=${JSON.stringify(plates)};${runtime}`
  return {
    name: 'forsion-startup-appearance',
    // The first-boot view has no preload or app entry. Use the same inline theme, artwork and animation.
    splashDocument() {
      const html = read('./index.html')
      const theme = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
        .find(([, code]) => code.includes("localStorage.getItem('forsion_theme_lang')"))?.[1]
      const style = html.match(/<style id="tangu-splash-style">[\s\S]*?<\/style>/)?.[0]
      const body = html.match(/<div id="tangu-splash"[\s\S]*?<div id="root"><\/div>/)?.[0]
      if (!theme || !style || !body) throw new Error('Missing startup splash markup')
      return `<!doctype html><meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
        <script>
          // Only the application page performs preference migrations.
          window.readSplashTheme = function (localStorage) {
            ${theme}
          };
        </script>${style}<body>${body}
        <script>
          window.paintSplash = (appearance, look) => {
            window.readSplashTheme({
              getItem: key => look && Object.prototype.hasOwnProperty.call(look, key) ? look[key] : window.localStorage.getItem(key),
              setItem: () => {},
            });
            window.tangu = { startupAppearance: { ...appearance, waitForHandoff: true, whenShown: () => new Promise(resolve => { window.splashShown = resolve }) } };
            ${script}
            return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
          };
          window.finishSplash = () => new Promise(resolve => {
            document.documentElement.style.background = 'transparent';
            document.getElementById('root').append(' ');
            const check = () => document.getElementById('tangu-splash') ? requestAnimationFrame(check) : resolve(true);
            check();
          });
        </script></body>`
    },
    transformIndexHtml(html: string) {
      // Function replacer: `$'` and friends in the runtime text must not expand to page HTML.
      return html.replace('<!-- forsion-startup-runtime -->', () => `<script>${script}</script>`)
        .replace('<!-- forsion-windows-motion -->', () => `<script>${read('./windowsMotion.js').replace('/* droplet-filter */', () => JSON.stringify(dropletFilter))}</script>`)
    },
  }
}
