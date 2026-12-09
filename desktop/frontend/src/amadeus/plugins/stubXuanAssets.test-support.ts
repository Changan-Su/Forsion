import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
const requirePackage = createRequire(import.meta.url)
export function stubXuanAssets(engine: object) {
  return { async loadXuanAsset(url: string) {
    if (url.endsWith('/renderer.js')) {
      const root = dirname(requirePackage.resolve('@forsion/xuan/manifest.json'))
      new Function(readFileSync(join(root, 'assets/renderer.js'), 'utf8'))()
    }
    if (url.endsWith('/excalidraw.js')) Object.assign(globalThis, { ExcalidrawLib: engine, __forsionPenPatch: 5, __forsionTextPatch: 1 })
  } }
}
