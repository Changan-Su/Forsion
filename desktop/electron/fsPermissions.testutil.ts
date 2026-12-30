import { execFileSync } from 'node:child_process'
import { chmodSync, statSync } from 'node:fs'

/** Deny reads on a disposable test file or an entire test directory. */
export function denyFixtureReads(target: string): () => void {
  const original = statSync(target)
  if (process.platform !== 'win32') {
    chmodSync(target, 0o000)
    return () => chmodSync(target, original.mode & 0o7777)
  }
  const account = execFileSync(`${process.env.SystemRoot}\\System32\\whoami.exe`, ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true })
  const sid = account.match(/\bS-1-[\d-]+\b/)?.[0]
  if (!sid) throw new Error('Could not determine the Windows test account SID')
  const rights = original.isDirectory() ? '(OI)(CI)(RX)' : '(RX)'
  execFileSync('icacls.exe', [target, '/deny', `*${sid}:${rights}`], { windowsHide: true })
  return () => { execFileSync('icacls.exe', [target, '/remove:d', `*${sid}`], { windowsHide: true }) }
}
