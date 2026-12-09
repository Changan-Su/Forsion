/** Install the exact Xuan runtime shipped with this frontend (web also invokes this entry). */
const fs = require('node:fs')
const path = require('node:path')
const root = path.dirname(require.resolve('@forsion/xuan/manifest.json', { paths: [process.cwd(), __dirname] }))
const flag = process.argv.indexOf('--out')
const out = flag < 0 ? path.join(__dirname, '../frontend/public/excalidraw') : path.resolve(process.argv[flag + 1])
const assets = path.join(root, 'assets')
fs.cpSync(assets, out, { recursive: true })
