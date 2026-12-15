import { lstat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'

// Only ENOENT means the name is free. The writer still has to check the
// destination against sync roots and create exclusively after the dialog.
export async function pickRecoveryDestination(name: string, show: (defaultPath: string) =>
  Promise<{ canceled: boolean; filePath: string }>): Promise<string | null> {
  const defaultName = typeof name === 'string' && /^[\w.-]+\.(?:db|md)$/i.test(name) ? name : 'original'
  const { canceled, filePath } = await show(defaultName)
  if (canceled || !filePath) return null
  if (!isAbsolute(filePath)) throw Error('invalid_destination')
  try { await lstat(filePath) } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return filePath
    throw Error('invalid_destination')
  }
  throw Error('destination_exists')
}
