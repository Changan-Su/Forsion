const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const suites = {
  'tangu-agent': [
    'test/personaMigration.test.ts',
    'src/services/dbRowMerge.test.ts',
    'test/agentMail.test.ts',
    'src/services/agentLoop.delivery.test.ts', 'src/tools/documentRevisionDocx.test.ts', 'test/museScheduleDelivery.test.ts', 'src/plugins/lifecycle.test.ts',
    'src/services/delivery.test.ts', 'src/tools/documentRevision.test.ts',
    'src/adapters/standalone/sqliteCopyCheck.test.ts', 'src/mcp/toolPages.test.ts',
    'src/services/checkpoints.changes.test.ts', 'src/tui/approvalPrompt.test.ts',
    'src/routes/memory.contentOwner.test.ts',
    'src/tools/noteColumns.test.ts', 'test/writeFileStale.test.ts',
    'src/profiles/promptSections.test.ts', 'src/services/taskProgressGuard.test.ts', 'src/services/agentLoop.finishNudge.test.ts', 'test/hostExec.test.ts',
    'src/services/pullReview.test.ts', 'test/repoAgentsDoc.test.ts', 'src/services/thinkingCatalog.test.ts', 'src/llm/effortWire.test.ts',
    'src/tools/customHttp.security.test.ts', 'test/publicHttp.security.test.ts',
    'test/webFetch.test.ts', 'src/standalone/diagnostics.test.ts',
    'src/mcp/redirects.test.ts', 'src/mcp/manager.test.ts',
    'src/tools/registryCancellation.test.ts', 'src/tools/registrySandbox.test.ts',
    'src/tools/registryArgs.test.ts', 'test/taskOutcomes.test.ts',
    // Agent-facing invariants: each failure message states the rule.
    'src/llm/outboundMask.marks.test.ts', 'test/directModelCalls.guard.test.ts', 'test/subscriptionProviders.guard.test.ts',
    'test/childSessions.test.ts', 'src/services/superAgent.test.ts', 'src/services/museCacheKeepalive.test.ts', 'src/services/museCacheCycle.test.ts',
    'test/liveHarnessUtf8Stream.test.mjs',
    'src/contracts/intelligentUiSurface.test.ts', 'src/contracts/intelligentUiDraft.test.ts',
    'src/tools/intelligentUiGolden.test.ts', 'src/tools/answerForm.test.ts',
    'src/services/agentLoop.renderRepair.test.ts', 'test/iuiFormLive.test.mjs',
    'src/tools/intelligentUiInputs.test.ts', 'test/iuiInputsLive.test.mjs',
    'src/contracts/intelligentUiCatalog.test.ts', 'src/tools/webSources.test.ts',
    'src/services/agentLoop.webSources.test.ts', 'src/services/uiStateSeen.test.ts',
    'src/contracts/intelligentUiSnapshot.test.ts',
    // Plugin add-ons: rebase request / reason contract shared with the renderer.
    'src/contracts/addonRebase.test.ts', 'src/routes/inbox.idempotency.test.ts', 'src/db/migrate.inbox.test.ts',
  ],
  desktop: [
    'electron/unitWeb.test.ts', 'electron/clipExtension.test.ts',
    'frontend/src/views/activity/badge.test.ts',
    'frontend/src/views/activity/references.test.ts',
    'frontend/src/stores/activitySource.test.ts',
    'electron/computerUsePip.test.ts', 'frontend/src/tangu/operation.test.ts', 'frontend/src/stores/appStore.deskLive.test.ts',
    'shared/startupAppearance.test.ts', 'frontend/src/changelog.test.ts',
    'frontend/src/windowsType.test.ts',
    'electron/luoshu.test.ts',
    'electron/blankWindowDrag.test.ts',
    'frontend/src/theme/spaceAppearance.test.ts',
    'electron/cloudServiceRoutes.test.ts',
    'frontend/src/components/LocalPluginCheck.test.ts', 'electron/unitWeb.remoteLock.test.ts', 'frontend/src/components/PluginSettingsHost.test.ts', 'frontend/src/amadeus/plugins/pluginLifecycle.test.ts',
    'frontend/src/components/LocalMigrationCheck.test.ts', 'frontend/src/components/remarkLlmMath.test.ts',
    'frontend/src/components/providerModels.test.ts', 'frontend/src/components/modelPill.test.ts', 'frontend/src/components/modelPickerHost.test.ts',
    'frontend/src/views/chat2/elementPick.test.ts',
    'frontend/src/views/chat2/pullReviewModel.test.ts', 'frontend/src/views/chat2/composerDrafts.test.ts', 'frontend/src/views/homeContinue.test.ts', 'frontend/src/views/homeFile.test.ts', 'frontend/src/views/HomeWorkspace.test.tsx', 'frontend/src/views/HomeDashboardCard.test.tsx',
    'electron/humanHost.e2e.test.ts', // Requires an Extend checkout. Opt in with npm run e2e:humanhost.
    'electron/contentSyncHost.test.ts', 'electron/cloudHost.test.ts', 'frontend/src/views/artificial/recentCreations.test.ts', 'frontend/src/views/imageStudio/fromChat.test.ts',
    'electron/syncOwnership.test.ts', 'electron/strictSyncRoots.test.ts',
    // Legacy cutover: Q root identity, admission by path or identity, pending(account), new transactions off by default.
    'electron/legacyCutoverRoots.test.ts', 'electron/legacyCutoverHost.test.ts', 'electron/amadeus/settings.legacyCutover.test.ts',
    'electron/createContentSyncHost.legacyCutover.test.ts', 'electron/legacyRetirementFacts.test.ts',
    'frontend/src/components/SyncSettings.human.test.ts', 'frontend/src/sync/vaultSyncText.test.ts', 'frontend/src/syncSettingsHarness.smoke.test.ts',
    'frontend/src/components/SettingsModal.sync.test.ts', 'frontend/src/services/syncRunFeedback.test.ts', 'frontend/src/services/syncSetup.test.ts',
    'frontend/src/sync/syncNotices.test.ts', 'frontend/src/sync/composeVaultSync.test.ts', 'frontend/src/sync/v2/v2.test.ts',
    'frontend/src/stores/notificationWiring.sync.test.ts',
    '../lcl/engine/layoutCoordinator.test.ts', '../lcl/engine/pinnedViews.test.ts', '../lcl/engine/spaceRegistry.test.ts', '../lcl/engine/spaceTransition.test.ts',
    'frontend/src/views/chat2/ApprovalTray.test.ts',
    'frontend/src/views/chat2/streamReveal.test.ts', 'frontend/src/views/chat2/composer2.autosize.test.ts',
    'electron/remotesync/uploadConsistency.test.ts', 'frontend/src/services/cloudHttpBody.test.ts',
    'frontend/src/services/cloudBridgeCas.test.ts',
    'frontend/src/views/AgentProfile.sealed.test.ts',
    'frontend/src/views/agentProfileDock.test.ts', 'frontend/src/spaceWindowLanding.test.ts',
    'frontend/src/spaces.startup.test.ts', 'frontend/src/views/agentProfileNav.test.ts',
    'frontend/src/views/workFileScope.test.ts', 'frontend/src/features/nativeFeatures.test.ts',
    'frontend/src/views/OrbitsView.test.ts', 'frontend/src/views/workspaceMode.test.ts',
    'frontend/src/amadeus/store/noteViewStore.test.ts',
    'frontend/src/amadeus/blocks/markdown/marks.test.ts',
    'frontend/src/amadeus/blocks/markdown/wikilinkMarks.test.ts',
    'frontend/src/amadeus/blocks/markdown/WikiSuggest.appRefs.test.ts', 'frontend/src/amadeus/blocks/markdown/wikiRank.test.ts',
    'frontend/src/amadeus/lib/pageTree.test.ts', 'shared/amadeus/links.property.test.ts',
    'electron/amadeus/fs/vaultIndex.property.test.ts', 'frontend/src/mobileVaultIndex.test.ts',
    'electron/amadeus/fs/vaultReads.test.ts',
    'shared/amadeus/compiler/migrateSafety.test.ts',
    'electron/amadeus/ipc.dbRenameRefs.test.ts', 'shared/amadeus/db/rewriteDbRefs.test.ts',
    'frontend/src/amadeus/unified/dbRefEmbedParity.test.ts',
    'shared/amadeus/db/lookup.test.ts', 'shared/amadeus/db/backlink.test.ts',
    'frontend/src/services/cloudAssetsRoundtrip.test.ts', 'frontend/src/amadeus/unified/assetDelete.refs.test.ts',
    'electron/amadeus/fs/vaultIntegrity.test.ts', 'electron/amadeus/fs/trashLock.test.ts', 'electron/amadeus/fs/textWriteCas.test.ts',
    'electron/amadeus/fs/renameAtomic.test.ts', 'electron/amadeus/fs/watcher.ledger.test.ts',
    'electron/amadeus/ipc.unitEvents.test.ts',
    'frontend/src/amadeus/store/fileIdentity.test.ts', 'frontend/src/amadeus/store/drawingCas.test.ts',
    'frontend/src/amadeus/blocks/database/combinedRows.test.ts',
    'frontend/src/amadeus/store/drawingStore.test.ts', 'frontend/src/amadeus/store/dbStore.test.ts', 'frontend/src/amadeus/store/dbStore.readFailure.test.ts',
    'frontend/src/amadeus/store/pageStore.vaultswitch.test.ts',
    'frontend/src/amadeus/store/pageStore.filespending.test.ts',
    'frontend/src/amadeus/unified/lifecycle.hold.test.ts', '../lcl/engine/pinnedViews.test.ts',
    'frontend/src/amadeusNav.fileViewRef.test.ts', 'frontend/src/workspaceOpen.test.ts', 'frontend/src/amadeus/plugins/workspaceOpenCtx.test.ts',
    'frontend/src/services/workbookParser.test.ts', 'frontend/src/services/workbookBudget.review.test.ts', 'frontend/src/services/workbookPreview.test.ts',
    // Agent-facing invariants: each failure message states the rule.
    'frontend/src/reloadGuard.test.ts', 'frontend/src/scrollbarGuard.test.ts', 'frontend/src/reducedMotionGuard.test.ts',
    'frontend/src/appIdentityGuard.test.ts', 'frontend/src/bundledGitEnvGuard.test.ts', 'frontend/src/clipPortsGuard.test.ts',
    'frontend/src/amadeus/plugins/pluginLocalData.test.ts', 'electron/spaceShortcut.test.ts', 'frontend/src/components/onboardingFlow.test.ts',
    'frontend/src/components/OnboardingWizard.test.ts',
    'electron/updater.test.ts', 'frontend/src/components/WhatsNewDialog.autoDownload.test.ts', 'shared/websiteReleases.test.ts', 'frontend/src/components/sketchWrapper.test.ts',
    'frontend/src/components/intelligentUiCarry.test.ts', 'frontend/src/components/intelligentUiReplay.test.ts',
    'frontend/src/components/intelligentUiCommands.test.ts', 'frontend/src/components/intelligentUiCloudTodos.test.ts',
    'frontend/src/components/intelligentUiInputs.test.ts', 'frontend/src/components/intelligentUiPersist.test.ts',
    'frontend/src/components/intelligentUiSnapshot.test.ts',
    'frontend/src/components/intelligentUiData.test.ts', 'frontend/src/components/SubChatsTab.test.ts',
    'frontend/src/stores/appStore.continue.test.ts',
    'frontend/src/services/agentRunService.renew.test.ts', 'frontend/src/stores/appStore.streamBatch.test.ts',
    'frontend/src/services/uiRendererCapabilities.test.ts', 'frontend/src/services/agentRunService.client.test.ts',
    // Plugin add-ons: no stale package runs during a swap, records restored without overwriting user choices,
    // inbox letters not re-sent while the first request is pending, account checked before writing a subscription,
    // samples never released on an unknown data choice.
    'frontend/src/amadeus/plugins/hostContext.test.ts', 'frontend/src/amadeus/plugins/contractDocs.test.ts', 'frontend/src/amadeus/plugins/partsSurface.test.ts',
    'electron/pluginHostIdentity.test.ts', 'electron/pluginHostUsage.test.ts',
    'frontend/src/components/AmadeusPluginsTab.host.test.ts', 'frontend/src/amadeus/bridgeShell.test.ts',
    'frontend/src/amadeus/plugins/agentSpaceSource.test.ts',
    'frontend/src/amadeus/plugins/addons/swap.test.ts', 'frontend/src/amadeus/plugins/addons/absorbs.test.ts',
    'electron/addonExamples.test.ts', 'electron/amadeus/ipc.addons.test.ts', 'frontend/src/amadeus/plugins/addons/data.test.ts',
    'electron/dirIdentity.test.ts',
    'frontend/src/amadeus/plugins/addons/rebase.test.ts', 'frontend/src/amadeus/plugins/addons/rebase.store.test.ts',
    'frontend/src/amadeus/plugins/addons/upgrade.test.ts', 'frontend/src/amadeus/plugins/addons/samples.test.ts',
    'frontend/src/components/PluginAddonsSection.actions.test.ts', 'frontend/src/components/PluginAddonsSection.data.test.ts',
    'frontend/src/views/inbox/AddonProposalCard.test.ts',
    // Plugin add-ons (G-ui): no main-process English original in a toast, letters with an inbox deadline and a retry,
    // a thrown read of the noted data choices is not "nothing noted", an untouched "Your call" row stays undecided.
    'frontend/src/amadeus/plugins/addons/failureText.test.ts', 'frontend/src/amadeus/plugins/addons/rebase.notify.test.ts',
    'frontend/src/amadeus/plugins/addons/preswap.test.ts', 'frontend/src/services/marketSubscriptions.test.ts',
    'frontend/src/services/marketSubscriptions.grants.test.ts', 'electron/addonDataAccess.test.ts', 'frontend/src/amadeus/plugins/addons/dataAccess.test.ts',
    'frontend/src/components/MarketAddons.subscribe.test.ts',
    'frontend/src/components/MarketCollections.test.ts', 'frontend/src/services/marketService.test.ts',
  ],
};
function run(project, args) {
  const result = spawnSync(process.execPath, args, { cwd: path.join(root, project), stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
for (const [project, files] of Object.entries(suites)) {
  for (const file of files) if (!fs.existsSync(path.join(root, project, file))) throw new Error(`Missing required contract: ${project}/${file}`);
  if (process.argv.includes('--list')) console.log(project, files);
  else run(project, ['node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=2', ...files]);
}
if (!process.argv.includes('--list')) {
  run('desktop', ['--test', 'build/runtime-policy.test.cjs', 'scripts/dependency-security.test.cjs', 'scripts/release-security.test.cjs']);
  run('desktop', ['--test', 'scripts/lib/intelligent-ui-probes.test.cjs']);
}
