import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { normalizePath, type Plugin, type HtmlTagDescriptor } from 'vite'

// Only the spare page uses these hints. The main window keeps its static entry,
// startup scripts and styles in their original order.
export function standbyHtml(): Plugin {
  const html = readFileSync(resolve('frontend/index.html'), 'utf8')
  const policy = html.match(/<meta http-equiv="Content-Security-Policy"[^>]*>/)?.[0]
  if (!policy) throw new Error('Missing desktop content policy')
  return {
    name: 'desktop-window-standby',
    transformIndexHtml(html, { bundle, path }) {
      if (path !== '/standby.html') return
      const tags: HtmlTagDescriptor[] = []
      for (const chunk of Object.values(bundle ?? {})) {
        if (chunk.type !== 'chunk') continue
        if (normalizePath(resolve('frontend/src/main.tsx')) in chunk.modules) {
          for (const file of [chunk.fileName, ...chunk.imports]) {
            tags.push({ tag: 'meta', attrs: { name: 'desktop-module', content: './' + file }, injectTo: 'head' })
          }
          for (const file of [...chunk.imports, chunk.fileName]) {
            const dep = bundle?.[file]
            if (dep?.type !== 'chunk') continue
            for (const css of dep.viteMetadata?.importedCss ?? []) {
              tags.push({ tag: 'link', attrs: { rel: 'stylesheet', crossorigin: true, href: './' + css }, injectTo: 'head' })
            }
          }
        }
        if (normalizePath(resolve('frontend/src/coreTangu/sharedModules.generated.ts')) in chunk.modules) {
          for (const file of [chunk.fileName, ...chunk.imports]) {
            tags.push({ tag: 'meta', attrs: { name: 'desktop-shared-module', content: './' + file }, injectTo: 'head' })
          }
        }
        if (chunk.facadeModuleId === normalizePath(resolve('frontend/src/features/tangu.tsx'))) {
          tags.push({ tag: 'meta', attrs: { name: 'desktop-tangu-module', content: './' + chunk.fileName }, injectTo: 'head' })
        }
      }
      return { html: html.replace('<!-- desktop-csp -->', () => policy), tags }
    },
  }
}
