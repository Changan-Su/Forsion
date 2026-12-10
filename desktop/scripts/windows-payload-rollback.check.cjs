// Induce a failure at the last replacement. Even files already
// enlisted for deletion/replacement must survive when the transaction aborts.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')

module.exports = async function checkRollback(dir, seven, compiler) {
  const probe = path.join(dir, 'transaction')
  const old = path.join(probe, 'installed'), next = path.join(probe, 'next')
  const stage = path.join(probe, 'stage')
  for (const folder of [old, next, stage]) fs.mkdirSync(folder, { recursive: true })
  const name = 'Uninstall fixture.exe'
  const previous = { [name]: 'uninstaller A', 'edit.txt': 'older bytes', 'large.bin': 'short', 'removed.txt': 'keep on rollback' }
  const target = { 'edit.txt': 'newer bytes', '新增.txt': 'new bytes', 'large.bin': 'x'.repeat(16 * 1024 * 1024) }
  for (const [file, value] of Object.entries(previous)) fs.writeFileSync(path.join(old, file), value)
  for (const [file, value] of Object.entries(target)) fs.writeFileSync(path.join(next, file), value)
  const run = (exe, args, options = {}) => execFileSync(exe, args, { cwd: probe, windowsHide: true, timeout: 60000, ...options })
  const archive = path.join(probe, 'next.7z'), index = path.join(probe, 'index.txt')
  run(seven, ['a', archive, '.'], { cwd: next })
  run(process.execPath, [require.resolve('../build/windows-payload-index.cjs'), archive, index])
  const helper = path.join(probe, 'update.exe')
  run(compiler, ['/nologo', '/optimize+', '/platform:x64', '/out:' + helper, path.resolve(__dirname, '../native/WindowsPayloadUpdate.cs')])
  // The helper itself is inside probe. Even when its basename differs from
  // the app, an active process in the install tree must use builder's check.
  assert.throws(() => run(helper, ['--idle', probe, 'Another application.exe']), e => e.status === 1)
  const args = [archive, old, stage, name, index]
  // The incoming uninstaller is deliberately absent until after this attempt.
  assert.throws(() => run(helper, args), e => e.status === 1)
  assert.equal(fs.existsSync(path.join(stage, 'committed')), false)
  assert.deepEqual(fs.readdirSync(old).sort(), Object.keys(previous).sort())
  for (const [file, value] of Object.entries(previous)) assert.equal(fs.readFileSync(path.join(old, file), 'utf8'), value)
  fs.writeFileSync(path.join(probe, 'payload-uninstall.exe'), 'uninstaller B')
  // A size mismatch in the large file starts staging while equal-length
  // edits are still being checked. Both groups must verify before commit.
  const badIndex = path.join(probe, 'bad-index.txt')
  const indexText = fs.readFileSync(index, 'utf8')
  const damagedIndex = indexText.replace(/^\S+\t(\d+\tlarge\.bin)$/m, 'bad-digest\t$1')
  assert.notEqual(damagedIndex, indexText)
  fs.writeFileSync(badIndex, damagedIndex)
  assert.throws(() => run(helper, [...args.slice(0, -1), badIndex]), e => e.status === 1)
  assert.equal(fs.existsSync(path.join(stage, 'committed')), false)
  for (const [file, value] of Object.entries(previous)) assert.equal(fs.readFileSync(path.join(old, file), 'utf8'), value)
  // NTFS can preserve an open reader's snapshot across a replacement. Systems
  // which refuse the move must leave the complete old tree available to retry.
  const lock = [
    "$ErrorActionPreference = 'Stop'",
    "$handle = [IO.File]::Open((Join-Path $pwd 'installed/Uninstall fixture.exe'), 'Open', 'Read', 'Read')",
    "try { & ./update.exe next.7z installed stage 'Uninstall fixture.exe' index.txt; $code = $LASTEXITCODE; $reader = New-Object IO.StreamReader($handle); if ($reader.ReadToEnd() -ne 'uninstaller A') { throw 'Partial replacement' }; exit $code } finally { $handle.Dispose() }",
  ].join('\n')
  try { run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', lock]) }
  catch (error) {
    assert.equal(error.status, 1)
    assert.equal(fs.existsSync(path.join(stage, 'committed')), false)
    for (const [file, value] of Object.entries(previous)) assert.equal(fs.readFileSync(path.join(old, file), 'utf8'), value)
    run(helper, args)
  }
  assert.ok(fs.existsSync(path.join(stage, 'committed')))
  assert.equal(fs.existsSync(path.join(old, 'removed.txt')), false)
  assert.equal(fs.readFileSync(path.join(old, name), 'utf8'), 'uninstaller B')
  for (const [file, value] of Object.entries(target)) assert.equal(fs.readFileSync(path.join(old, file), 'utf8'), value)
  console.log('Late replacement failure rolled back every file; retry installed B and respected the open A reader')
}
