import type { PluginContext, PluginHost } from './types'

// A projection, never a second implementation. Keep this list explicit so new private
// context fields cannot become public host capabilities by accident.
export const hostMembers = {
  commands: ['registerCommand', 'registerTranslationEngine', 'registerTemplateProcessor', 'registerNoteBirth'],
  signals: ['getLocale', 'subscribeLocale', 'achievements', 'activity', 'automation'],
  data: [
    'registerAgentSettings', 'account', 'net', 'sites', 'secrets', 'clipboard', 'files', 'assets', 'translation', 'app', 'loadData', 'saveData', 'storage',
    'tangu', 'agent', 'system', 'calendar', 'databases', 'noteTasks', 'wallpaper', 'inbox',
  ],
  ui: [
    'registerNoteRenderer', 'registerTheme', 'registerAppearance', 'registerFont', 'registerPanel', 'registerStatusItem',
    'registerView', 'registerFileType', 'registerEmbedRenderer', 'registerToolResultRenderer', 'registerWidget', 'registerToolLabel',
    'openView', 'viewLocations', 'closeView', 'replaceView', 'openFloatingPanel', 'openMiniPanel', 'workspace',
    'registerListSource', 'registerDatabaseSource', 'listCapabilities', 'notify', 'i18n', 'addStyle', 'registerSetting', 'registerSettingsView',
    'registerSettingsPage', 'registerStoreView', 'registerReadiness', 'registerEngineHarness', 'registerEditorExtension',
    'dashboard', 'registerPropertyType', 'guide', 'widgets', 'home', 'tts', 'desk', 'summary', 'table', 'spaces', 'stage', 'media', 'handoff',
  ],
  menu: ['registerSlashItem', 'registerSelectionAction', 'registerFileCreator'],
} as const satisfies Record<string, readonly (keyof PluginContext)[]>

export const appSignals = ['onVaultEvent', 'subscribePage', 'watchFile', 'watchAccountName', 'subscribeMotion'] as const

function project(target: object, source: object | undefined, key: string, alias = key): void {
  if (!source || !(key in source)) return
  const desc = Object.getOwnPropertyDescriptor(source, key)
  Object.defineProperty(target, alias, {
    enumerable: true,
    ...(desc?.get ? { get: () => Reflect.get(source, key) } : { value: Reflect.get(source, key) }),
  })
}

/** Run after add-on decoration and the registration lifetime guards. */
export function attachHost(ctx: PluginContext): PluginContext {
  const groups = { commands: {}, signals: {}, data: {}, ui: {}, menu: {} }
  for (const group of Object.keys(groups) as Array<keyof typeof groups>) {
    for (const key of hostMembers[group]) project(groups[group], ctx, key)
  }
  project(groups.commands, ctx.app, 'runCommand')
  for (const key of appSignals) project(groups.signals, ctx.app, key)
  project(groups.ui, ctx, 'ui', 'surface')
  for (const key of Object.keys(ctx.ui ?? {})) project(groups.ui, ctx.ui, key)
  project(groups.menu, ctx.ui, 'contextMenu')
  project(groups.menu, ctx.spaces, 'contextMenu', 'spaceContextMenu')
  for (const group of Object.values(groups)) Object.freeze(group)
  return withHost(ctx, Object.freeze(groups) as PluginHost)
}

export function withHost(ctx: PluginContext, host: PluginHost | undefined): PluginContext {
  if (host) Object.defineProperty(ctx, 'host', { value: host, enumerable: false, writable: false, configurable: false })
  return ctx
}
