const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const suites = {
  'tangu-agent': [
    'src/llm/openaiCompat.test.ts', 'src/services/backgroundOutputCap.test.ts', 'src/services/promptSuggestion.test.ts',
    'src/channels/service.group.test.ts', 'src/channels/service.multipeer.test.ts', 'src/db/migrate.standalone.test.ts',
    'src/channels/computerPrompts.test.ts', 'src/channels/ownerNotice.test.ts', 'src/channels/agentMessages.test.ts', 'src/channels/agentMessages.delivery.test.ts', 'src/routes/channels.ownerNotice.test.ts', 'src/services/pendingPromptIndex.test.ts',
    'test/pluginModes.test.ts', 'test/pluginModesRepair.test.ts',
    'test/homeDashboards.test.ts', 'test/widgetStore.test.ts', 'test/widgetTable.test.ts',
    'test/personaMigration.test.ts', 'src/services/agentLoop.amadeusVault.test.ts',
    'src/adapters/standalone/httpBrain.tts.test.ts', 'src/adapters/standalone/httpBrain.combined.test.ts', 'src/services/dbRowMerge.test.ts',
    'test/builtinPersonas.test.ts', 'test/agentAvatarFirstAccess.test.ts', 'test/cloudAgentStore.test.ts',
    'test/agentMail.test.ts', 'test/agentHealth.test.ts', 'src/agents/museUpgrade.test.ts',
    'src/services/automationEdited.test.ts', 'src/routes/museRuleRead.test.ts',
    // 商店自动化:导出不带私密值、只读严格列表、market 来源只落 w-、换新版保留停用;共用夹具能打开
    'src/plugins/marketAutomation.test.ts', 'src/routes/special.marketAutomation.test.ts', 'test/marketTemplateFixtures.test.ts',
    'src/services/agentLoop.delivery.test.ts', 'src/services/toolModel.test.ts', 'src/services/liveInput.test.ts',
    'src/tools/documentRevisionDocx.test.ts', 'test/museScheduleDelivery.test.ts', 'src/plugins/lifecycle.test.ts',
    'src/services/delivery.test.ts', 'src/tools/documentRevision.test.ts', 'src/services/phoneScreenRetention.test.ts',
    'src/adapters/standalone/sqliteCopyCheck.test.ts', 'src/mcp/toolPages.test.ts',
    'src/services/checkpoints.changes.test.ts', 'src/tui/approvalPrompt.test.ts',
    'test/agentLoopCompaction.test.ts',
    'src/routes/memory.contentOwner.test.ts', 'src/routes/routeErrors.test.ts',
    'src/tools/noteColumns.test.ts', 'test/writeFileStale.test.ts', 'test/applyPatch.test.ts', 'test/lineEndings.test.ts',
    'src/profiles/promptSections.test.ts', 'src/services/taskProgressGuard.test.ts', 'src/services/loopNudge.test.ts', 'src/services/agentLoop.finishNudge.test.ts', 'test/hostExec.test.ts',
    'src/services/pullReview.test.ts', 'test/repoAgentsDoc.test.ts', 'src/services/thinkingCatalog.test.ts', 'src/llm/effortWire.test.ts',
    'src/tools/customHttp.security.test.ts', 'test/publicHttp.security.test.ts',
    'src/services/agentLoop.send.test.ts',
    'test/webFetch.test.ts', 'src/standalone/diagnostics.test.ts', 'src/standalone/multiAccount.test.ts', 'test/accountDelegate.test.ts',
    'test/multiAccountLeak.tickets.test.ts', 'test/confinedFs.race.test.ts',
    'src/mcp/redirects.test.ts', 'src/mcp/manager.test.ts',
    'src/standalone/main.test.ts', 'src/mcp/pluginServers.test.ts', 'test/mcpDeferredTools.test.ts',
    'src/tools/registryCancellation.test.ts', 'src/tools/registrySandbox.test.ts',
    'src/engines/toolServerHooks.test.ts', 'test/automationActions.test.ts', 'test/automationToolOwnership.test.ts',
    // 工作间命令行:真起进程去读主人的文件、连网、改写目录,都要被拒;没有沙箱就不给命令行
    'src/sandbox/workspaceSandbox.test.ts', 'src/sandbox/workspaceSandbox.selftest.test.ts',
    // 第三方沙箱:失败不退回 Docker、断不了网不跑、密钥不外传、计费的沙箱不留下
    'test/remoteSandbox.test.ts',
    // 工作间的活:副本里的 git 配置和钩子不生效,推送只推主人看过的那个提交;同一件活只做一次;模型拿不到工作间以外的工具和文件
    'src/workspace/gitCopy.test.ts', 'src/workspace/tasks.test.ts', 'src/workspace/toolSurface.test.ts',
    'src/tools/registryArgs.test.ts', 'test/taskOutcomes.test.ts',
    // Agent-facing invariants: each failure message states the rule.
    'src/llm/outboundMask.marks.test.ts', 'src/llm/outboundMask.test.ts', 'test/directModelCalls.guard.test.ts', 'test/subscriptionProviders.guard.test.ts',
    'src/llm/providerRegistry.test.ts', 'src/llm/providerQuota.test.ts', 'src/llm/providerOAuthLogin.test.ts',
    // Agent 私聊话题:改名撞车不复活旧名、手动行后台不动
    'src/services/dmTopics.test.ts',
    // 私聊收尾两道闸:插话后被跳过的动作一对一核销、文件卡兜底只挑工作区里像成品的
    'src/services/dmTurnGates.test.ts',
    // 私聊主对话只聊天和派活:哪些工具留下、派不了时工具照旧、调了收起的工具指到后台任务
    'src/tools/directChatFace.test.ts', 'src/services/agentLoop.directChat.test.ts',
    'test/childSessions.test.ts', 'src/services/superAgent.test.ts', 'src/services/superQuota.test.ts', 'src/services/compactionRuntime.test.ts', 'src/services/compactionShrink.test.ts', 'src/services/museCacheKeepalive.test.ts', 'src/services/museCacheCycle.test.ts', 'src/services/museHeartbeat.test.ts', 'src/services/museCloudCycle.test.ts', 'test/museQuotaPause.test.ts', 'test/memoryQuotaFallback.test.ts',
    'test/liveHarnessUtf8Stream.test.mjs', 'test/unitTestShards.test.mjs',
    'src/contracts/accountRoutes.test.ts',
    // 视频:只有用户在卡上点了才拍(工具、子代理、局域网设备都到不了),同一次点击只拍一次、不重发、不覆盖文件
    // 插件的视频单:只碰自己模式的会话,只在本机,不能开拍;换版本只本机、只官方
    'src/services/pluginMedia.test.ts', 'src/services/videoShootGate.test.ts', 'src/services/videoTickets.test.ts',
    // 输入框参数行:没点名的模式发给模型的内容逐字节不变,设置不越过模式给的工具
    'src/services/composerMake.test.ts', 'src/tools/builtin/videoTools.test.ts', 'src/plugins/official.test.ts',
    'src/contracts/intelligentUiSurface.test.ts', 'src/contracts/intelligentUiDraft.test.ts',
    'src/tools/intelligentUiGolden.test.ts', 'src/tools/answerForm.test.ts',
    'src/services/agentLoop.renderRepair.test.ts', 'test/iuiFormLive.test.mjs',
    'src/tools/intelligentUiInputs.test.ts', 'test/iuiInputsLive.test.mjs',
    'src/contracts/intelligentUiCatalog.test.ts', 'src/tools/webSources.test.ts',
    'src/services/agentLoop.webSources.test.ts', 'src/services/uiStateSeen.test.ts',
    'src/contracts/intelligentUiSnapshot.test.ts',
    'src/skills/authoringManuals.test.ts', 'src/skills/authoringReader.test.ts',
    'src/tools/builtin/pluginSandbox.test.ts', 'src/tools/builtin/skills.test.ts', 'test/forsionPluginCheck.test.ts', 'test/builtinUiLive.test.mjs',
    // Plugin add-ons: rebase request / reason contract shared with the renderer.
    'src/contracts/addonRebase.test.ts', 'src/routes/inbox.idempotency.test.ts', 'src/routes/inbox.pointSuggestion.test.ts', 'src/db/migrate.inbox.test.ts',
  ],
  desktop: [
    'frontend/src/components/selectionBar/splitTools.test.ts',
    'frontend/src/services/backendService.target.test.ts', 'frontend/src/components/ChannelsTab.test.tsx', 'frontend/src/amadeus/plugins/connectChannelCtx.test.ts',
    'electron/awayReminder.test.ts', 'electron/approvalDelivery.test.ts',
    'electron/backendManager.startup.test.ts', 'frontend/src/stores/appStore.target.test.ts',
    // 对话页先于引擎连上时挂载，历史要补读一次
    'frontend/src/views/useSessionHistory.test.ts',
    'frontend/src/media/runtime.test.ts',
    'frontend/src/media/resilience.test.ts',
    'frontend/src/media/playerView.test.tsx',
    // 桌面的共享和发布:请求写明库编号,查不准就不建链接
    'frontend/src/services/desktopShare.test.ts', 'frontend/src/stores/shareTarget.test.ts', 'frontend/src/components/ShareCard.stop.test.ts', 'frontend/src/amadeus/unified/embedTableShare.test.ts',
    'electron/unitRuntime.test.ts', 'frontend/src/services/sharePreview.test.ts', 'frontend/src/components/SocialShareButton.test.ts',
    'frontend/src/openFileInstall.test.ts', 'frontend/src/localFileOpen.test.ts',
    'frontend/src/components/markdownFileLinks.test.ts', 'frontend/src/components/wikiChat.test.ts', 'electron/chatDirectory.test.ts',
    // 视频确认卡:预计没算好、刚变过、按回车都开不了拍;单子画在哪条消息
    'frontend/src/views/chat2/VideoCards.test.ts', 'frontend/src/views/chat2/ModeContinue.test.ts', 'frontend/src/views/chat2/modeSide.test.ts', 'frontend/src/amadeus/plugins/mediaApi.test.ts',
    // Menu snapshots, clipboard integrity and plugin dismissal order.
    '../lcl/engine/objectMenu.test.ts', '../lcl/engine/objects.test.ts', '../lcl/engine/nativeSheetMenu.test.ts',
    'frontend/src/fileMenuTarget.test.ts', 'frontend/src/objects/note.test.ts', 'frontend/src/views/chat2/businessMenu.test.ts',
    'frontend/src/amadeus/components/videoEmbed.test.ts',
    // 从其他 AI 导入 MCP:读不出原有配置就不写,原有的 server 一个不丢
    'electron/discovery/importer.test.ts',
    'electron/engineRestart.test.ts', 'electron/engineStopReasons.test.ts', 'frontend/src/stores/appStore.connect.test.ts',
    'frontend/src/stores/appStore.boot.test.ts',
    // 插件的剪贴板:排除名单拿不准就不给,等待中的请求作废后什么也不留下
    'electron/clipboard/service.test.ts', 'electron/clipboard/watcher.test.ts',
    'electron/dictation/winDriver.test.ts', 'electron/pluginDesktopWindows.test.ts',
    'electron/hostClipboard.test.ts', 'electron/amadeus/ipc.move.test.ts', 'frontend/src/noteClipboard.test.ts',
    'frontend/src/amadeus/plugins/contextMenuSurface.test.ts', 'frontend/src/amadeus/plugins/addons/menu.test.ts',
    // 插件的聊天零件:更新不丢、随视图收干净、头像地址名单
    'frontend/src/views/chat2/parts/pluginChatParts.test.ts',
    // 文档写回原文件的条件提交 / 留底 / 文档身份 / Office 外部改动(2026-12-19,写盘协议)
    'electron/amadeus/pluginStorage.test.ts', 'electron/amadeus/fs/docCommit.test.ts', 'electron/pluginNetDownload.test.ts', 'electron/amadeus/ipc.pluginDownload.test.ts', 'electron/amadeus/fs/watcher.office.test.ts', 'frontend/src/amadeus/plugins/docCommitCtx.test.ts',
    'frontend/src/amadeus/plugins/fileTypeOverride.test.ts',
    'frontend/src/services/backendService.memberEngine.test.ts',
    // 私聊话题在手机上:原生改名 / 挪段,没接住退回网页浮层
    'frontend/src/views/chat2/DmTimeRow.native.test.ts',
    'frontend/src/services/modelPreferences.test.ts', 'frontend/src/components/DefaultModelsPage.test.ts', 'frontend/src/components/DefaultModelsPage.subagent.test.ts', 'frontend/src/components/DelegateModel.test.ts',
    'electron/localPluginZip.test.ts', 'frontend/src/services/localPluginZip.test.ts',
    'electron/unitDurability.test.ts', 'electron/unitCloudHost.test.ts',
    'electron/unitMemberAccess.test.ts', 'electron/unitModelTickets.test.ts', 'electron/unitWeb.test.ts', 'electron/unitNotesLink.test.ts', 'electron/unitNotesLinkWeb.test.ts', 'electron/clipExtension.test.ts',
    'frontend/src/views/activity/badge.test.ts',
    'frontend/src/views/activity/taskNotes.test.ts', 'frontend/src/views/activity/settle.test.ts',
    'frontend/src/views/activity/references.test.ts',
    'frontend/src/stores/activitySource.test.ts',
    'frontend/src/stores/icsCalendarStore.windows.test.ts', 'frontend/src/amadeus/plugins/pluginCalendar.test.ts',
    'frontend/src/views/activity/readAll.test.ts',
    // Muse 卡收件箱条目:动态小窗按 id 停在那封信,打不开如实退回整页
    'frontend/src/stores/inboxPeek.test.ts',
    'frontend/src/views/inbox/approvalExplanation.test.ts',
    'frontend/src/views/inbox/ApprovalSummary.test.tsx',
    'frontend/src/components/MuseView.approval.test.tsx',
    // 全部对话停下就不查电脑操作的状态文件,别的对话还在跑就继续查;堆雪人没人看时停、卸载后不再起表
    'electron/miniAutoPanel.test.ts', 'electron/miniFreeResize.test.ts', 'electron/miniForeground.test.ts',
    'frontend/src/views/chat2/attention.test.ts', 'frontend/src/views/chat2/XyraSnowman.test.tsx',
    'electron/computerUsePip.test.ts', 'frontend/src/tangu/operation.test.ts', 'frontend/src/stores/appStore.deskLive.test.ts',
    'shared/startupAppearance.test.ts', 'electron/startupTiming.test.ts', 'frontend/src/changelog.test.ts',
    'electron/startupAppearance.test.ts', 'electron/systemIcon.test.ts',
    'frontend/src/windowsType.test.ts', 'frontend/src/windowsMotion.test.ts',
    'electron/luoshu.test.ts', 'electron/builtinPlugins.test.ts', 'electron/distribution.test.ts',
    'electron/blankWindowDrag.test.ts',
    'frontend/src/theme/spaceAppearance.test.ts',
    'electron/cloudServiceRoutes.test.ts',
    'frontend/src/stores/appStore.pluginModes.test.ts', 'frontend/src/views/chatModes.test.ts', 'frontend/src/views/chat2/composerMake.test.ts', 'frontend/src/views/chat2/MakeRow.test.tsx',
    'frontend/src/views/calendarMonthAnchor.test.ts',
    'frontend/src/components/LocalPluginCheck.test.ts', 'electron/unitWeb.remoteLock.test.ts', 'frontend/src/components/PluginSettingsHost.test.ts', 'frontend/src/amadeus/plugins/pluginLifecycle.test.ts',
    'frontend/src/components/LocalMigrationCheck.test.ts', 'frontend/src/components/remarkLlmMath.test.ts', 'frontend/src/components/chatFileRefs.test.ts',
    'frontend/src/components/providerModels.test.ts', 'frontend/src/components/modelPill.test.ts', 'frontend/src/views/chat2/AttentionDot.test.ts', 'frontend/src/components/modelPillHub.test.ts', 'frontend/src/components/modelPickerHost.test.ts',
    'frontend/src/views/chat2/elementPick.test.ts',
    'frontend/src/views/chat2/pullReviewModel.test.ts', 'frontend/src/views/chat2/composerDrafts.test.ts', 'frontend/src/views/chat2/xyraSnowmanClock.test.ts', 'frontend/src/views/homeContinue.test.ts', 'frontend/src/views/homeFile.test.ts', 'frontend/src/views/homeStarter.test.ts', 'frontend/src/views/HomeWorkspace.test.tsx', 'frontend/src/views/HomeDashboardCard.test.tsx',
    'electron/humanHost.e2e.test.ts', // Requires an Extend checkout. Opt in with npm run e2e:humanhost.
    'electron/contentSyncHost.test.ts', 'electron/cloudHost.test.ts', 'frontend/src/views/artificial/recentCreations.test.ts', 'frontend/src/views/imageStudio/fromChat.test.ts', 'frontend/src/stores/imageStudioStore.test.ts', 'frontend/src/stores/imageStudioWindows.test.ts',
    'frontend/src/stores/deskMode.test.ts', 'frontend/src/views/chat2/modeDesk.test.ts', 'frontend/src/views/chat2/worksPick.test.ts', 'frontend/src/views/imageStudio/videoItems.test.ts',
    'electron/syncRecords.test.ts', 'electron/syncOwnership.test.ts', 'electron/strictSyncRoots.test.ts',
    // Legacy cutover: Q root identity, admission by path or identity, pending(account), new transactions off by default.
    'electron/legacyCutoverRoots.test.ts', 'electron/legacyCutoverHost.test.ts', 'electron/amadeus/settings.legacyCutover.test.ts',
    'electron/createContentSyncHost.legacyCutover.test.ts', 'electron/legacyRetirementFacts.test.ts',
    'frontend/src/components/SyncSettings.human.test.ts', 'frontend/src/sync/vaultSyncText.test.ts', 'frontend/src/syncSettingsHarness.smoke.test.ts',
    'frontend/src/components/SettingsModal.sync.test.ts', 'frontend/src/services/syncRunFeedback.test.ts', 'frontend/src/components/FeedbackModal.test.ts', 'frontend/src/services/syncSetup.test.ts',
    'frontend/src/sync/syncNotices.test.ts', 'frontend/src/sync/composeVaultSync.test.ts', 'frontend/src/sync/v2/v2.test.ts', 'frontend/src/sync/v2/DecideReview.test.ts',
    'frontend/src/stores/notificationWiring.sync.test.ts',
    '../lcl/engine/drawerPreview.test.ts', '../lcl/engine/layoutCoordinator.test.ts', '../lcl/engine/dockviewPositionCache.test.ts', '../lcl/engine/pinnedViews.test.ts', '../lcl/engine/ribbonPinTop.test.ts', '../lcl/engine/spaceRegistry.test.ts', '../lcl/engine/spaceTransition.test.ts',
    '../lcl/engine/layoutGeometry.test.ts', 'frontend/src/views/chat2/useSessionRows.test.ts', 'frontend/src/stores/appStore.interrupted.test.ts',
    'frontend/src/views/chat2/ApprovalTray.test.ts',
    'frontend/src/views/chat2/inquiryDrafts.test.ts',
    // Tangu 右栏缺省展开 / 升级补展开一次(改已存布局的开合,12-19)
    'frontend/src/stores/summaryBackfill.test.ts',
    'frontend/src/components/PluginToolCard.test.ts', 'frontend/src/views/chat2/chatReadingPosition.test.ts',
    'frontend/src/views/chat2/messageTap.test.ts',
    // 插件自绘组件:组件引用键、认领 / 一条回复里的排法、带目标打开 Space
    'shared/amadeus/componentRef.test.ts', 'frontend/src/amadeus/plugins/widgetFaces.test.ts', 'frontend/src/amadeus/plugins/widgetData.test.ts', 'frontend/src/amadeus/plugins/openTargets.test.ts',
    'frontend/src/views/chat2/streamReveal.test.ts', 'frontend/src/views/chat2/composer2.autosize.test.ts',
    'electron/remotesync/uploadConsistency.test.ts', 'frontend/src/services/cloudHttpBody.test.ts',
    'frontend/src/components/unitRemoteSurface.test.ts', 'frontend/src/services/cloudBridgeRecovery.test.ts', 'frontend/src/unitBridgeCatchup.test.ts',
    'frontend/src/services/cloudBridgeCas.test.ts', 'frontend/src/services/cloudBridgeVaultMoves.test.ts',
    'frontend/src/services/cloudBridgeCacheAccount.test.ts',
    'frontend/src/services/cloudLibraryNotice.test.ts',
    'frontend/src/services/cloudBridgeRefRootFallback.test.ts', 'frontend/src/services/mobileVaultExactPath.test.ts',
    'frontend/src/services/mobileDbVersion.test.ts',
    'frontend/src/views/AgentProfile.sealed.test.ts',
    'frontend/src/stores/agentVisibility.test.tsx', 'frontend/src/views/HomeDashboardCard.test.tsx',
    'frontend/src/views/HomeWorkspace.test.tsx',
    'frontend/src/views/agentProfileDock.test.ts', 'frontend/src/spaceWindowLanding.test.ts',
    'frontend/src/services/unitEntry.test.ts',
    'frontend/src/spaces.startup.test.ts', 'frontend/src/orgStart.test.ts', 'frontend/src/views/agentProfileNav.test.ts', 'frontend/src/views/agentProfileNav.drafts.test.ts',
    'frontend/src/views/workFileScope.test.ts', 'frontend/src/features/nativeFeatures.test.ts',
    'frontend/src/views/OrbitsView.test.ts', 'frontend/src/views/workspaceMode.test.ts',
    'frontend/src/amadeus/store/noteViewStore.test.ts',
    'frontend/src/amadeus/store/mdMarkStore.test.ts',
    'frontend/src/amadeus/blocks/markdown/marks.test.ts',
    'frontend/src/amadeus/blocks/markdown/slashSearch.test.ts', 'frontend/src/amadeus/blocks/markdown/slashNavigation.test.ts',
    'frontend/src/amadeus/blocks/markdown/slashSuggested.test.ts',
    'frontend/src/amadeus/blocks/markdown/wikilinkMarks.test.ts',
    'frontend/src/amadeus/blocks/markdown/WikiSuggest.appRefs.test.ts', 'frontend/src/amadeus/blocks/markdown/wikiRank.test.ts',
    'frontend/src/amadeus/lib/pageTree.test.ts', 'shared/amadeus/notebook.test.ts', 'shared/amadeus/links.property.test.ts',
    'electron/amadeus/fs/vaultIndex.property.test.ts', 'frontend/src/mobileVaultIndex.test.ts', 'frontend/src/mobileRestore.test.ts',
    'electron/amadeus/fs/vaultReads.test.ts', 'electron/amadeus/assetProtocol.test.ts', 'frontend/src/unitBridgeAssetRef.test.ts',
    'shared/amadeus/compiler/migrateSafety.test.ts',
    'shared/amadeus/rewriteNoteRefs.test.ts',
    'electron/amadeus/ipc.dbRenameRefs.test.ts', 'electron/amadeus/ipc.dbTableIdentity.test.ts', 'shared/amadeus/db/rewriteDbRefs.test.ts',
    'frontend/src/amadeus/plugins/pluginDb.test.ts', 'frontend/src/amadeus/blocks/database/dbReadOnly.test.ts',
    'frontend/src/amadeus/lib/dbViewRename.test.ts', 'frontend/src/components/WidgetTable.test.tsx', 'frontend/src/views/chat2/TableChangeCards.test.ts',
    'frontend/src/amadeus/unified/dbRefEmbedParity.test.ts',
    'shared/amadeus/db/lookup.test.ts', 'shared/amadeus/db/backlink.test.ts',
    'shared/amadeus/db/undo.test.ts', 'shared/amadeus/db/options.test.ts', 'shared/amadeus/db/convert.test.ts', 'frontend/src/amadeus/store/dbUndo.test.ts', 'shared/amadeus/db/formLogic.test.ts', 'shared/amadeus/db/formResults.test.ts', 'frontend/src/amadeus/blocks/database/formEditorLogic.test.ts', 'shared/amadeus/db/formEdits.test.ts', 'frontend/src/amadeus/blocks/database/formDrafts.test.ts', 'frontend/src/amadeus/blocks/database/ownResponse.test.ts',
    'frontend/src/services/cloudAssetsRoundtrip.test.ts', 'frontend/src/amadeus/unified/assetDelete.refs.test.ts',
    'electron/amadeus/fs/vaultIntegrity.test.ts', 'electron/amadeus/fs/trashLock.test.ts', 'electron/amadeus/fs/textWriteCas.test.ts',
    'electron/amadeus/fs/renameAtomic.test.ts', 'electron/amadeus/fs/watcher.ledger.test.ts',
    'electron/amadeus/ipc.pluginData.test.ts', 'electron/amadeus/fs/pageHistory.test.ts',
    'electron/ipcSender.test.ts', 'electron/amadeus/ipc.unitEvents.test.ts',
    'electron/platformAccounts.test.ts', 'electron/syncTargetsAuth.test.ts',
    'frontend/src/amadeus/store/fileIdentity.test.ts', 'frontend/src/amadeus/store/drawingCas.test.ts',
    'frontend/src/amadeus/blocks/database/combinedRows.test.ts',
    'frontend/src/amadeus/blocks/database/dbRowLink.test.ts',
    'frontend/src/amadeus/blocks/database/gridSelection.test.ts',
    'frontend/src/amadeus/blocks/database/gridClipboard.test.ts',
    'frontend/src/amadeus/blocks/database/dbGridSelection.test.ts',
    'frontend/src/amadeus/blocks/database/dbDraftView.test.ts', 'frontend/src/amadeus/pdf/PdfAnnotator.viewMemory.test.ts',
    'frontend/src/amadeus/store/drawingStore.test.ts', 'frontend/src/amadeus/store/dbStore.test.ts', 'frontend/src/amadeus/store/dbStore.readFailure.test.ts', 'frontend/src/amadeus/store/dbStore.online.test.ts', 'frontend/src/amadeus/store/notebookStore.test.ts', 'frontend/src/amadeus/components/askNewBoard.test.tsx',
    'frontend/src/amadeus/notebook/stripLayers.test.ts',
    'frontend/src/amadeus/store/pageStore.vaultswitch.test.ts',
    'frontend/src/amadeus/store/pageStore.filespending.test.ts', 'frontend/src/amadeus/store/pageStore.filestores.test.ts',
    'frontend/src/amadeus/unified/lifecycle.hold.test.ts', '../lcl/engine/pinnedViews.test.ts',
    'frontend/src/amadeus/unified/quitDraft.test.ts', 'frontend/src/amadeus/unified/typingDraft.test.ts',
    'frontend/src/amadeusNav.fileViewRef.test.ts', 'frontend/src/workspaceOpen.test.ts', 'frontend/src/amadeus/plugins/workspaceOpenCtx.test.ts',
    'frontend/src/services/workbookParser.test.ts', 'frontend/src/services/workbookBudget.review.test.ts', 'frontend/src/services/workbookPreview.test.ts',
    // Agent-facing invariants: each failure message states the rule.
    'frontend/src/dialogFrame.guard.test.ts', '../lcl/engine/menuAnchor.test.ts', '../lcl/engine/FloatingToc.test.ts',
    'frontend/src/reloadGuard.test.ts', 'frontend/src/scrollbarGuard.test.ts', 'frontend/src/reducedMotionGuard.test.ts',
    'frontend/src/appIdentityGuard.test.ts', 'frontend/src/bundledGitEnvGuard.test.ts', 'frontend/src/clipPortsGuard.test.ts',
    'electron/appRefHotkey.test.ts', 'electron/appRefsWin.test.ts', 'electron/appRefsWinHotkey.test.ts',
    'frontend/src/amadeus/plugins/pluginLocalData.test.ts', 'electron/spaceShortcut.test.ts', 'frontend/src/components/onboardingFlow.test.ts',
    'electron/marketInstall.test.ts', 'electron/modeDisclosure.test.ts', 'electron/modeReview.test.ts', 'frontend/src/components/modeProse.test.tsx',
    'frontend/src/components/OnboardingWizard.test.ts',
    'electron/idleInstall.test.ts', 'electron/editorQuitSave.test.ts', 'frontend/src/views/openMdEditors.test.ts',
    'electron/unitSwitch.test.ts',
    'electron/unitSwitchWindows.test.ts', 'electron/unitCompanion.test.ts',
    'electron/updater.test.ts', 'frontend/src/components/WhatsNewDialog.autoDownload.test.ts', 'shared/websiteReleases.test.ts', 'frontend/src/components/sketchWrapper.test.ts', 'frontend/src/components/sketchState.test.ts',
    'frontend/src/views/chat2/insertToNote.test.ts',
    'frontend/src/views/chat2/editorialSketch.test.ts', 'frontend/src/components/sketchReceipts.test.ts',
    'frontend/src/components/intelligentUiCarry.test.ts', 'frontend/src/components/intelligentUiReplay.test.ts',
    'frontend/src/components/intelligentUiCommands.test.ts', 'frontend/src/components/intelligentUiCloudTodos.test.ts',
    'frontend/src/components/intelligentUiInputs.test.ts', 'frontend/src/components/intelligentUiPersist.test.ts',
    'frontend/src/components/intelligentUiSnapshot.test.ts',
    'frontend/src/components/intelligentUiData.test.ts', 'frontend/src/components/SubChatsTab.test.ts',
    'frontend/src/services/cascadeCall.test.ts', 'frontend/src/services/cascadeCall.stream.test.ts',
    'frontend/src/services/realtimeModel.voiceCallMode.test.ts', 'frontend/src/mini/VoiceCallView.test.tsx',
    'frontend/src/components/VoiceSettingsPage.test.ts',
    'frontend/src/services/speechChunker.test.ts', 'frontend/src/services/voiceProgress.test.ts', 'frontend/src/services/voiceStopWords.test.ts',
    'frontend/src/stores/appStore.continue.test.ts', 'frontend/src/stores/appStore.stop.test.ts', 'frontend/src/stores/appStore.queue.test.ts',
    'frontend/src/services/agentRunService.renew.test.ts', 'frontend/src/services/agentRunService.stop.test.ts', 'frontend/src/stores/appStore.streamBatch.test.ts',
    'frontend/src/services/uiRendererCapabilities.test.ts', 'frontend/src/services/agentRunService.client.test.ts',
    'frontend/src/stores/appStore.clientCmd.test.ts',
    // Plugin add-ons: no stale package runs during a swap, records restored without overwriting user choices,
    // inbox letters not re-sent while the first request is pending, account checked before writing a subscription,
    // samples never released on an unknown data choice.
    'frontend/src/amadeus/plugins/hostContext.test.ts', 'frontend/src/amadeus/plugins/contractDocs.test.ts', 'frontend/src/amadeus/plugins/partsSurface.test.ts',
    'electron/pluginHostIdentity.test.ts', 'electron/pluginHostUsage.test.ts',
    // Websites the user allows: one plugin's permission never serves another, unreadable answers allow nothing.
    'electron/pluginNet.test.ts', 'electron/pluginSites/pluginSites.test.ts', 'frontend/src/amadeus/plugins/videoPlayerSurface.test.ts',
    'frontend/src/components/AmadeusPluginsTab.host.test.ts', 'frontend/src/amadeus/bridgeShell.test.ts',
    'frontend/src/amadeus/plugins/agentSpaceSource.test.ts',
    'shared/amadeus/addonGate.test.ts', 'electron/marketplaceUpgrade.test.ts', 'electron/marketPluginUpdates.test.ts',
    'frontend/src/amadeus/plugins/addons/builtinBase.test.ts', 'frontend/src/amadeus/plugins/addons/builtinUi.test.ts',
    'frontend/src/amadeus/plugins/addons/builtinSurfaces.test.ts', 'frontend/src/components/AmadeusPluginsTab.builtin.test.tsx',
    'frontend/src/amadeus/plugins/addons/surface.test.ts', 'frontend/src/amadeus/plugins/addons/state.test.ts',
    'frontend/src/amadeus/plugins/addons/summary.test.ts', 'electron/addonRebase.test.ts',
    'frontend/src/amadeus/plugins/addons/points.test.ts', 'frontend/src/amadeus/plugins/addons/pointSuggestions.test.ts',
    'frontend/src/amadeus/plugins/addons/commands.test.ts', 'frontend/src/amadeus/plugins/addons/signals.test.ts',
    'frontend/src/amadeus/plugins/addons/swap.test.ts', 'frontend/src/amadeus/plugins/addons/absorbs.test.ts',
    'electron/addonExamples.test.ts', 'electron/amadeus/ipc.addons.test.ts', 'frontend/src/amadeus/plugins/addons/data.test.ts',
    'electron/dirIdentity.test.ts',
    // Plugin install identity: a Store folder whose manifest id no longer matches the host's install record never hands out code.
    'electron/amadeus/ipc.installIdentity.test.ts',
    'frontend/src/amadeus/plugins/addons/rebase.test.ts', 'frontend/src/amadeus/plugins/addons/rebase.store.test.ts',
    'frontend/src/amadeus/plugins/addons/upgrade.test.ts', 'frontend/src/amadeus/plugins/addons/samples.test.ts',
    'electron/addonDeepHost.test.ts', 'frontend/src/components/PluginAddonDeep.test.tsx',
    'electron/addonDeepTrial.test.ts', 'electron/pluginSandbox.test.ts', 'electron/sandboxChild.test.ts', 'frontend/src/sandbox/sandboxSampleStep.test.ts',
    'frontend/src/components/PluginAddonsSection.actions.test.ts', 'frontend/src/components/PluginAddonsSection.data.test.ts',
    'frontend/src/views/inbox/AddonProposalCard.test.ts', 'frontend/src/views/inbox/AddonPointSuggestionCard.test.ts',
    // Plugin add-ons (G-ui): no main-process English original in a toast, letters with an inbox deadline and a retry,
    // a thrown read of the noted data choices is not "nothing noted", an untouched "Your call" row stays undecided.
    'frontend/src/amadeus/plugins/addons/failureText.test.ts', 'frontend/src/amadeus/plugins/addons/rebase.notify.test.ts',
    'frontend/src/amadeus/plugins/addons/preswap.test.ts', 'frontend/src/services/marketSubscriptions.test.ts',
    'frontend/src/services/marketSubscriptions.grants.test.ts', 'electron/addonDataAccess.test.ts', 'frontend/src/amadeus/plugins/addons/dataAccess.test.ts',
    'frontend/src/components/MarketAddons.subscribe.test.ts',
    // 插件拓展第 5 期第 5 步(12-18):沙箱安装拓展的源 / 目标闸、撤开发副本授权、重装后重扫再点名
    'electron/sandboxAddonInstall.test.ts', 'electron/devLoadStore.test.ts', 'frontend/src/amadeus/plugins/addons/engineHalf.test.ts',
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
}
if (process.argv[2] === '--list-files') {
  const project = process.argv[3];
  if (!Object.hasOwn(suites, project)) throw new Error(`Unknown contract suite: ${project}`);
  const paths = suites[project].map(file => path.resolve(root, project, file));
  const invalid = paths.find(file => /[\r\n]|\s$/.test(file));
  if (invalid) throw new Error(`Invalid contract path: ${JSON.stringify(invalid)}`);
  for (const file of new Set(paths)) console.log(file);
} else if (!process.argv.includes('--list')) {
  run('desktop', ['--test', 'build/runtime-policy.test.cjs', 'scripts/dependency-security.test.cjs', 'scripts/release-security.test.cjs',
    'scripts/find-release-candidate.test.cjs', 'scripts/detach-dmg.test.cjs', 'scripts/start-release-candidate.test.cjs']);
  run('desktop', ['--test', 'scripts/lib/intelligent-ui-probes.test.cjs', 'scripts/lib/palette-axes.test.cjs', 'scripts/lib/color-role.test.cjs',
    'scripts/lib/penzor-fixture.test.cjs', 'scripts/lib/addon-adapter-steps.test.cjs', 'scripts/lib/addon-final-table.test.cjs']);
}
