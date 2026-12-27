import type { TanguHost } from '../amadeus/plugins/tanguSeam'

export type MuseGroup='heart'|'activity'|'permissions'|'records'
export let MusePreferences:TanguHost['MusePreferences']
export function installMusePreferences(host:TanguHost) {
  MusePreferences=host.MusePreferences
}
