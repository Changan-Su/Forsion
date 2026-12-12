/** Resolve a retired Space window before loading the workspace stores. Keep the
 * original window identity for the host and isolate its old layout from the replacement. */
const query = typeof location === 'undefined' ? null : new URLSearchParams(location.search)
export const requestedWindowSpace = query?.get('window') === 'detached' ? query.get('space') || null : null
let target = requestedWindowSpace

export function setWindowSpaceTarget(id: string): void {
  if (requestedWindowSpace) target = id
}

export const windowSpaceTarget = () => target
export const windowLayoutKey = (key: string): string =>
  target === requestedWindowSpace ? key : `${key}:${requestedWindowSpace}:${target}`
