/** 读 Unit 文件夹里的标记文件(forsion-unit.json)。单独一个文件:localUnits.ts 和它依赖的 clearDataPaths.ts 都要读。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { LOCAL_UNIT_MARKER, parseLocalUnitMarker, type LocalUnitMarker } from '../shared/localUnits'

export type LocalUnitMarkerRead =
  | { state: 'missing' }
  | { state: 'valid'; marker: LocalUnitMarker }
  | { state: 'unreadable'; error: string }

/** 标记文件:不存在(含文件夹不在了)= missing;读得出且结构对 = valid;别的(没权限、坏 JSON、结构不对)= unreadable。 */
export function readLocalUnitMarkerState(dir: string): LocalUnitMarkerRead {
  let raw: string
  try { raw = readFileSync(join(dir, LOCAL_UNIT_MARKER), 'utf8') } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { state: 'missing' }
    return { state: 'unreadable', error: (e as Error).message }
  }
  let json: unknown
  try { json = JSON.parse(raw) } catch (e) { return { state: 'unreadable', error: `invalid JSON: ${(e as Error).message}` } }
  const marker = parseLocalUnitMarker(json)
  return marker ? { state: 'valid', marker } : { state: 'unreadable', error: 'unexpected marker shape' }
}
