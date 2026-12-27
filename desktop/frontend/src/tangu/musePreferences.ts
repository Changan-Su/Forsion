import type { TanguHost } from '../amadeus/plugins/tanguSeam'

export type MuseGroup='heart'|'activity'|'permissions'|'records'
export let MusePreferences:TanguHost['MusePreferences']
export let MuseManagedModel:TanguHost['MuseManagedModel']
export function installMusePreferences(host:TanguHost) {
  MusePreferences=host.MusePreferences
  MuseManagedModel=host.MuseManagedModel
}
