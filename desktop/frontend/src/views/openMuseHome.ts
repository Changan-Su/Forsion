import { IS_VIEW_WINDOW } from '@lcl/engine/uiMode'
import { getView, spaceOpensElsewhere, useSpaceStore, useWorkspace } from '@lcl/engine'
import { claimedHostView } from '../../../shared/corePlugins'

// Keep the current default intact. In a detached window or a third-party
// homepage, use the registered dashboard view instead of changing that home.
export async function openMuseHome() {
  const [{ selectMuseHome }, { launchSpace }, { usePluginStore }] = await Promise.all([
    import('./HomeWorkspace'),
    import('../objects/space'),
    import('@amadeus/plugins/pluginStore'),
  ])
  if (!getView('muse-library')) return
  if (
    !IS_VIEW_WINDOW &&
    useSpaceStore.getState().spaces.some((s) => s.id === 'home') &&
    !spaceOpensElsewhere('home') &&
    !claimedHostView(usePluginStore.getState(), 'homepage')
  ) {
    void selectMuseHome()
    launchSpace('home')
  } else useWorkspace.getState().openView('muse-library', {}, 'main', { newTab: true })
}
