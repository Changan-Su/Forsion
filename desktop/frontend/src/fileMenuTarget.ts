import { FILE_VIEW_PARAM } from './viewFileMatch'
import { isSafeVaultPath } from './deepLinkPlan'

/** Only identity parameters count. Preview tokens and display names carry no filesystem authority. */
export function fileMenuTarget(type: string, params: Record<string, unknown>) {
  if (type === 'wsfile' && params.tkey) return
  const key = type === 'amadeus-editor' ? 'notePath'
    : type === 'amadeus-media' || type === 'wsfile' ? 'path' : FILE_VIEW_PARAM[type]
  const path = key ? params[key] : undefined
  if (typeof path !== 'string' || !path || path.includes('\0')) return
  if (/^(?:\/|[a-z]:[\\/]|\\\\)/i.test(path)) return { kind: 'host' as const, path }
  if (type !== 'wsfile' && isSafeVaultPath(path)) return { kind: 'vault' as const, path }
}
