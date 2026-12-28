// All windows publish their root configuration in this main process. Never
// admit an export across an in-flight filesystem operation (including a
// rename already submitted to the worker pool).
let publishing = 0
let revision = 0
let committing: Promise<void> | undefined

export async function publishSyncRootConfig<T>(publish: () => Promise<T> | T): Promise<T> {
  while (committing) await committing
  publishing++
  revision++
  try { return await publish() }
  finally { publishing-- }
}

export function syncRootRevision(): number {
  if (publishing) throw Error('state_unreadable')
  return revision
}

// Extend awaits the final snapshot under its binding admission lock, then
// checks the directories, creates exclusively and writes synchronously in
// the same promise chain. Keep host writers out through that entire turn.
// Release before the next I/O turn so a preliminary snapshot cannot block
// the subsequent async reads of the config queues.
export function admitSyncRootSnapshot(expected: number): void {
  if (syncRootRevision() !== expected) throw Error('state_unreadable')
  committing ??= new Promise<void>(resolve => setImmediate(() => {
    committing = undefined
    resolve()
  }))
}
