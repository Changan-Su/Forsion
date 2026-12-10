// Index the exact archive passed to makensis, after PE signing and packaging.
const { execFileSync, spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { copyFileSync, writeFileSync } = require('node:fs')
const path = require('node:path')
const { crc32 } = require('node:zlib')
const { getPath7za } = require('app-builder-lib/out/toolsets/7zip.js')

async function main(archive, output) {
  const seven = await getPath7za()
  const listing = execFileSync(seven, ['l', '-ba', '-slt', '-sccUTF-8', archive], {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true,
  })
  const lines = []
  const files = []
  const empty = createHash('sha256').digest('base64')
  for (const entry of listing.trim().split(/\r?\n\r?\n/)) {
    const name = /^Path = (.+)$/m.exec(entry)?.[1]?.replaceAll('/', '\\')
    const size = Number(/^Size = (\d+)$/m.exec(entry)?.[1])
    if (!name || !Number.isSafeInteger(size) || /[\x00-\x1f]/.test(name)) throw new Error('Invalid archive entry')
    if (/^Attributes = D/m.test(entry)) lines.push('D\t' + name)
    else if (size === 0) lines.push(empty + '\t' + name)
    else files.push({ name, size, crc: /^CRC = ([A-F0-9]{8})$/m.exec(entry)?.[1] })
  }

  // One sequential decode on the build host. Refuse any listing/stream order
  // mismatch before the index can be shipped.
  const child = spawn(seven, ['x', '-so', '--', archive], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] })
  const done = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', code => code === 0 ? resolve() : reject(new Error('7za exit ' + code)))
  })
  let i = 0, consumed = 0, crc = 0, hash = createHash('sha256')
  async function consume() {
    try {
      for await (const chunk of child.stdout) {
        for (let start = 0; start < chunk.length;) {
          const file = files[i]
          if (!file) throw new Error('Unexpected data after the last archive entry')
          const end = Math.min(chunk.length, start + file.size - consumed)
          const bytes = chunk.subarray(start, end)
          hash.update(bytes)
          crc = crc32(bytes, crc)
          consumed += bytes.length
          start = end
          if (consumed === file.size) {
            if (crc !== parseInt(file.crc, 16)) throw new Error('Archive CRC mismatch for ' + file.name)
            // Only large entries benefit from starting extraction ahead of verification.
            const sizeField = file.size >= 4 * 1024 * 1024 ? file.size + '\t' : ''
            lines.push(hash.digest('base64') + '\t' + sizeField + file.name)
            i++
            consumed = 0
            crc = 0
            hash = createHash('sha256')
          }
        }
      }
      if (i !== files.length) throw new Error('Incomplete archive stream')
    } finally { if (i !== files.length) child.kill() }
  }
  await Promise.all([consume(), done])
  writeFileSync(output, lines.join('\n'), 'utf8')
  const dir = path.dirname(output)
  copyFileSync(seven, path.join(dir, '7za.exe'))
  for (const name of ['LICENSE.txt', 'COPYING']) {
    copyFileSync(path.join(path.dirname(seven), '..', name), path.join(dir, name))
  }
}
main(...process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1 })
