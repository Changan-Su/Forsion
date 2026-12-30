#!/usr/bin/env node
/** Exercise the Rust image worker from an installed package resource tree. */
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { deflateSync } = require('node:zlib')
const assert = require('node:assert/strict')

function crc32(buf) {
  let crc = 0xffffffff
  for (const byte of buf) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}
function chunk(type, body) {
  const name = Buffer.from(type, 'ascii')
  const out = Buffer.alloc(12 + body.length)
  out.writeUInt32BE(body.length, 0)
  name.copy(out, 4)
  body.copy(out, 8)
  out.writeUInt32BE(crc32(Buffer.concat([name, body])), 8 + body.length)
  return out
}
function noisyPng(width = 400, height = 400) {
  const raw = Buffer.alloc((width * 4 + 1) * height)
  let seed = 0x12345678
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1)
    raw[row] = 0
    for (let x = 0; x < width; x++) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      const p = row + 1 + x * 4
      raw[p] = seed >>> 24
      raw[p + 1] = (seed >>> 16) & 0xff
      raw[p + 2] = (seed >>> 8) & 0xff
      raw[p + 3] = 255
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  header[10] = 0
  header[11] = 0
  header[12] = 0
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'binary'), chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))])
}
function workerPath(resources) {
  const name = process.platform === 'win32' ? 'forsion-image-worker.exe' : 'forsion-image-worker'
  return path.join(resources, 'tangu-server', 'native', 'image-worker', 'target', 'release', name)
}
function smokeImageWorker(resources) {
  const binary = workerPath(resources)
  assert.ok(fs.existsSync(binary), `Installed Rust image worker missing: ${binary}`)
  const stat = fs.statSync(binary)
  if (process.platform !== 'win32') assert.ok((stat.mode & 0o111) !== 0, 'Installed Rust image worker is not executable')
  const bytes = fs.readFileSync(binary)
  if (process.platform === 'win32') assert.equal(bytes.subarray(0, 2).toString('ascii'), 'MZ', 'Installed worker is not a Windows executable')
  else if (process.platform === 'linux') assert.equal(bytes.subarray(0, 4).toString('ascii'), '\x7fELF', 'Installed worker is not an ELF executable')
  else assert.ok(['cffaedfe', 'cefaedfe', 'feedfacf', 'feedface'].includes(bytes.subarray(0, 4).toString('hex')), 'Installed worker is not a Mach-O executable')

  const input = noisyPng()
  const request = JSON.stringify({ id: 'installed-smoke', op: 'fit_image', imageBase64: input.toString('base64') }) + '\n'
  const result = spawnSync(binary, [], { input: request, encoding: 'utf8', timeout: 30_000, windowsHide: true })
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr || 'Rust image worker exited unsuccessfully')
  const response = JSON.parse(result.stdout.trim())
  assert.equal(response.id, 'installed-smoke')
  assert.equal(response.ok, true, response.error || 'Rust image worker rejected fit_image')
  if (response.unchanged !== true) {
    assert.equal(response.mime, 'image/jpeg')
    assert.match(response.imageBase64, /^[A-Za-z0-9+/]+={0,2}$/)
    assert.ok(Number.isInteger(response.width) && response.width > 0)
    assert.ok(Number.isInteger(response.height) && response.height > 0)
    assert.equal(Buffer.from(response.imageBase64, 'base64').subarray(0, 2).toString('hex'), 'ffd8')
  }
  console.log(`Installed Rust image worker smoke passed: ${binary}`)
  return response
}

if (require.main === module) smokeImageWorker(path.resolve(process.argv[2] || path.join(__dirname, '..', 'dist', 'resources')))
module.exports = { smokeImageWorker, workerPath }
