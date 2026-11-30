import { execFileSync } from 'node:child_process'
import { chmodSync } from 'node:fs'

/** Deny reads on a disposable test directory and its children. */
export function denyFixtureReads(dir: string): () => void {
  if (process.platform !== 'win32') {
    chmodSync(dir, 0o000)
    return () => chmodSync(dir, 0o755)
  }
  const account = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' })
  const sid = account.match(/\bS-1-[\d-]+\b/)?.[0]
  if (!sid) throw new Error('Could not determine the Windows test account SID')
  execFileSync('icacls.exe', [dir, '/deny', `*${sid}:(OI)(CI)(RX)`])
  return () => { execFileSync('icacls.exe', [dir, '/remove:d', `*${sid}`]) }
}
