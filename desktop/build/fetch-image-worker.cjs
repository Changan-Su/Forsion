/**
 * Build the Rust image worker before an agent-backed desktop package is made.
 * The output stays beside the engine sources so electron-builder can copy only
 * the release executable into resources/tangu-server.
 */
const { execFileSync } = require('node:child_process')
const { chmodSync, existsSync, statSync } = require('node:fs')
const { join, resolve } = require('node:path')

const root = resolve(__dirname, '..', '..')
const manifest = join(root, 'tangu-agent', 'native', 'image-worker', 'Cargo.toml')

function executableName(platformName = process.platform) {
  return platformName === 'win32' ? 'forsion-image-worker.exe' : 'forsion-image-worker'
}

function imageWorkerPath(platformName = process.platform) {
  return join(root, 'tangu-agent', 'native', 'image-worker', 'target', 'release', executableName(platformName))
}

function normalizeArch(value) {
  if (value === 'arm' || value === 'armv7l') return 'armv7l'
  if (value === 'x64' || value === 'arm64' || value === 'ia32') return value
  throw new Error(`[fetch-image-worker] unsupported architecture ${value}`)
}

function assertTargetMatchesRunner(platformName, archName) {
  if (platformName !== process.platform) {
    throw new Error(`[fetch-image-worker] cross-platform Rust builds are not supported (${process.platform} -> ${platformName}); run on the destination runner`)
  }
  const target = normalizeArch(archName)
  const runner = normalizeArch(process.arch)
  if (target !== runner) {
    throw new Error(`[fetch-image-worker] target architecture ${archName} does not match runner architecture ${process.arch}; run the package on a matching runner`)
  }
}

function buildImageWorker({ platformName = process.platform, archName = process.arch } = {}) {
  if (!existsSync(manifest)) throw new Error(`[fetch-image-worker] Rust manifest missing: ${manifest}`)
  assertTargetMatchesRunner(platformName, archName)
  console.log(`[fetch-image-worker] cargo build --release (${platformName}:${archName})`)
  execFileSync('cargo', ['build', '--release', '--manifest-path', manifest], { cwd: root, stdio: 'inherit' })
  const output = imageWorkerPath(platformName)
  if (!existsSync(output) || !statSync(output).isFile()) throw new Error(`[fetch-image-worker] Rust worker output missing: ${output}`)
  if (platformName !== 'win32') chmodSync(output, 0o755)
  console.log(`[fetch-image-worker] ✓ ${output}`)
  return output
}

if (require.main === module) {
  buildImageWorker({ platformName: process.argv[2] || process.platform, archName: process.argv[3] || process.arch })
}

module.exports = { assertTargetMatchesRunner, buildImageWorker, executableName, imageWorkerPath, normalizeArch }
