// 生成文件,别手改:cd desktop && node scripts/build-tangu-ui.mjs --write-table(界面热更新 4a)。
// Tangu 界面包在打包版里向宿主要的全部模块(键 = 包里 require 的参数);宿主这里逐个 import,
// 不静态引 Tangu 时它们也还在宿主产物里。共享规则见 scripts/build-tangu-ui.mjs 文件头。
/* eslint-disable */
import * as m0 from 'framer-motion'
import * as m1 from '@/achievements/store'
import * as m2 from '@/agentName'
import * as m3 from '@amadeus/blocks/sketch/format'
import * as m4 from '@amadeus/boardAgent/cardHost'
import * as m5 from '@amadeus/chatCardHost'
import * as m6 from '@amadeus/chrome/pageChrome'
import * as m7 from '@amadeus/components/Dialogs'
import * as m8 from '@amadeus/components/askString'
import * as m9 from '@amadeus/components/icons'
import * as m10 from '@amadeus/freshNote'
import * as m11 from '@amadeus/lib/fuzzy'
import * as m12 from '@amadeus/lib/treeIndent'
import * as m13 from '@amadeus/plugins/deskCompanion'
import * as m14 from '@amadeus/plugins/display'
import * as m15 from '@amadeus/plugins/pluginStore'
import * as m16 from '@amadeus/plugins/summaryCards'
import * as m17 from '@amadeus/plugins/tanguSeam'
import * as m18 from '@amadeus/store/pageStore'
import * as m19 from '@amadeus/unified/canvasKit/index'
import * as m20 from '@amadeus/unified/lifecycle'
import * as m21 from '@/amadeusNav'
import * as m22 from '@/amadeusPlugins'
import * as m23 from '@/builtins/index'
import * as m24 from '@/builtins/runCommand'
import * as m25 from '@/chatWaitDetails'
import * as m26 from '@/components/AgentAvatar'
import * as m27 from '@/components/AgentHarnessPanel'
import * as m28 from '@/components/AgentLogPanel'
import * as m29 from '@/components/AgentMemoryModal'
import * as m30 from '@/components/AgentMemoryPanel'
import * as m31 from '@/components/AnimatedUI'
import * as m32 from '@/components/BrandLogo'
import * as m33 from '@/components/CapabilityMenu'
import * as m34 from '@/components/ChatWikiLink'
import * as m35 from '@/components/ComposerMenuSurface'
import * as m36 from '@/components/CtxMenuButtons'
import * as m37 from '@/components/DiffView'
import * as m38 from '@/components/EngineIcon'
import * as m39 from '@/components/ErrorBoundary'
import * as m40 from '@/components/ExternalImport'
import * as m41 from '@/components/FloatingPanelFrame'
import * as m42 from '@/components/GitAddRemoteDialog'
import * as m43 from '@/components/ImageViewer'
import * as m44 from '@/components/InlineFiles'
import * as m45 from '@/components/IntelligentUiData'
import * as m46 from '@/components/Markdown'
import * as m47 from '@/components/MarketPluginCards'
import * as m48 from '@/components/MemoryLayers'
import * as m49 from '@/components/ModelGroupList'
import * as m50 from '@/components/ModelPill'
import * as m51 from '@/components/ModelSelect'
import * as m52 from '@/components/MuseView'
import * as m53 from '@/components/OnboardingWizard'
import * as m54 from '@/components/PluginLogo'
import * as m55 from '@/components/ResetCardCeremony'
import * as m56 from '@/components/RightPanel'
import * as m57 from '@/components/SelectField'
import * as m58 from '@/components/SidebarRow'
import * as m59 from '@/components/SketchCard'
import * as m60 from '@/components/TierBadge'
import * as m61 from '@/components/UninstallDialog'
import * as m62 from '@/components/WebCard'
import * as m63 from '@/components/WidgetHost'
import * as m64 from '@/components/WorkspaceFilePreview'
import * as m65 from '@/components/agentInitial'
import * as m66 from '@/components/appRefs'
import * as m67 from '@/components/approvalText'
import * as m68 from '@/components/builtinAgentDescriptions'
import * as m69 from '@/components/capsuleTabs'
import * as m70 from '@/components/chatDragRef'
import * as m71 from '@/components/chatbox/index'
import * as m72 from '@/components/intelligentUiCommands'
import * as m73 from '@/components/phoneList'
import * as m74 from '@/components/selectionBar/ViewSelectionBar'
import * as m75 from '@/components/thinkingLabel'
import * as m76 from '@/components/wikiChat'
import * as m77 from '@/features/runtime'
import * as m78 from '@/format/repeat'
import * as m79 from '@/format/time'
import * as m80 from '@/hooks/useVoiceInput'
import * as m81 from '@/hoverTip'
import * as m82 from '@/i18n'
import * as m83 from '@/modelPickerPreferences'
import * as m84 from '@/recentViews'
import * as m85 from '@/sandbox/sandboxInstall'
import * as m86 from '@/services/accountQuota'
import * as m87 from '@/services/agentRunService'
import * as m88 from '@/services/backendService'
import * as m89 from '@/services/deviceMarks'
import * as m90 from '@/services/deviceStatus'
import * as m91 from '@/services/engine/health'
import * as m92 from '@/services/engine/messages'
import * as m93 from '@/services/engine/targetCaps'
import * as m94 from '@/services/engine/targets'
import * as m95 from '@/services/fileKinds'
import * as m96 from '@/services/harnessUpdates'
import * as m97 from '@/services/humanCollaboration'
import * as m98 from '@/services/intelligentCardCatalog'
import * as m99 from '@/services/localOnly'
import * as m100 from '@/services/mathNormalize'
import * as m101 from '@/services/platform'
import * as m102 from '@/services/realtimeCall'
import * as m103 from '@/services/realtimeModel'
import * as m104 from '@/services/recordJump'
import * as m105 from '@/services/runLocation'
import * as m106 from '@/services/runOnDevice'
import * as m107 from '@/services/selfUpdates'
import * as m108 from '@/services/ttsService'
import * as m109 from '@/services/uploads'
import * as m110 from '@/services/widgetClient'
import * as m111 from '@/services/widgetPlaces'
import * as m112 from '@/sessionNav'
import * as m113 from '@/sessionTitle'
import * as m114 from '@/stores/appStore'
import * as m115 from '@/stores/attentionStore'
import * as m116 from '@/stores/automationStore'
import * as m117 from '@/stores/channelsStore'
import * as m118 from '@/stores/childChatStore'
import * as m119 from '@/stores/codeStudioStore'
import * as m120 from '@/stores/deskPlan'
import * as m121 from '@/stores/deviceSessionsStore'
import * as m122 from '@/stores/inboxStore'
import * as m123 from '@/stores/notificationStore'
import * as m124 from '@/stores/notificationWiring'
import * as m125 from '@/stores/projectSettings'
import * as m126 from '@/stores/runLocationStore'
import * as m127 from '@/stores/runStats'
import * as m128 from '@/stores/summaryHost'
import '@/styles/sidebar2.css'
import * as m130 from '@/touch'
import * as m131 from '@/types'
import * as m132 from '@/views/ProjectGitRemotes'
import * as m133 from '@/views/WsFileView'
import '@/views/agentProfile.css'
import * as m135 from '@/views/agentProfileMessages'
import * as m136 from '@/views/agentProfileNav'
import * as m137 from '@/views/automation/lib'
import * as m138 from '@/views/coding/studioMessages'
import * as m139 from '@/views/coding/studioModel'
import * as m140 from '@/views/inbox/InboxBody'
import * as m141 from '@/views/itemSelect'
import * as m142 from '@/views/streamingWrite'
import * as m143 from '@/views/tanguPageNav'
import * as m144 from '@/views/wsFileNav'
import * as m145 from '@/windowKind'
import * as m146 from '@amadeus-shared/excalidraw/format'
import * as m147 from '../../../shared/appRefs'
import * as m148 from '@lcl/components/index'
import * as m149 from '@lcl/engine/index'
import * as m150 from 'react'
import * as m151 from 'react-dom'
import * as m152 from 'react/jsx-runtime'
import * as m153 from 'zustand'
import * as m154 from 'zustand/react/shallow'

export const SHARED_MODULES: Record<string, object> = {
  'framer-motion': m0,
  'host:desktop/frontend/src/achievements/store.ts': m1,
  'host:desktop/frontend/src/agentName.ts': m2,
  'host:desktop/frontend/src/amadeus/blocks/sketch/format.ts': m3,
  'host:desktop/frontend/src/amadeus/boardAgent/cardHost.ts': m4,
  'host:desktop/frontend/src/amadeus/chatCardHost.ts': m5,
  'host:desktop/frontend/src/amadeus/chrome/pageChrome.tsx': m6,
  'host:desktop/frontend/src/amadeus/components/Dialogs.tsx': m7,
  'host:desktop/frontend/src/amadeus/components/askString.tsx': m8,
  'host:desktop/frontend/src/amadeus/components/icons.tsx': m9,
  'host:desktop/frontend/src/amadeus/freshNote.ts': m10,
  'host:desktop/frontend/src/amadeus/lib/fuzzy.ts': m11,
  'host:desktop/frontend/src/amadeus/lib/treeIndent.ts': m12,
  'host:desktop/frontend/src/amadeus/plugins/deskCompanion.ts': m13,
  'host:desktop/frontend/src/amadeus/plugins/display.ts': m14,
  'host:desktop/frontend/src/amadeus/plugins/pluginStore.ts': m15,
  'host:desktop/frontend/src/amadeus/plugins/summaryCards.ts': m16,
  'host:desktop/frontend/src/amadeus/plugins/tanguSeam.ts': m17,
  'host:desktop/frontend/src/amadeus/store/pageStore.ts': m18,
  'host:desktop/frontend/src/amadeus/unified/canvasKit/index.ts': m19,
  'host:desktop/frontend/src/amadeus/unified/lifecycle.ts': m20,
  'host:desktop/frontend/src/amadeusNav.ts': m21,
  'host:desktop/frontend/src/amadeusPlugins.ts': m22,
  'host:desktop/frontend/src/builtins/index.tsx': m23,
  'host:desktop/frontend/src/builtins/runCommand.ts': m24,
  'host:desktop/frontend/src/chatWaitDetails.ts': m25,
  'host:desktop/frontend/src/components/AgentAvatar.tsx': m26,
  'host:desktop/frontend/src/components/AgentHarnessPanel.tsx': m27,
  'host:desktop/frontend/src/components/AgentLogPanel.tsx': m28,
  'host:desktop/frontend/src/components/AgentMemoryModal.tsx': m29,
  'host:desktop/frontend/src/components/AgentMemoryPanel.tsx': m30,
  'host:desktop/frontend/src/components/AnimatedUI.tsx': m31,
  'host:desktop/frontend/src/components/BrandLogo.tsx': m32,
  'host:desktop/frontend/src/components/CapabilityMenu.tsx': m33,
  'host:desktop/frontend/src/components/ChatWikiLink.tsx': m34,
  'host:desktop/frontend/src/components/ComposerMenuSurface.tsx': m35,
  'host:desktop/frontend/src/components/CtxMenuButtons.tsx': m36,
  'host:desktop/frontend/src/components/DiffView.tsx': m37,
  'host:desktop/frontend/src/components/EngineIcon.tsx': m38,
  'host:desktop/frontend/src/components/ErrorBoundary.tsx': m39,
  'host:desktop/frontend/src/components/ExternalImport.tsx': m40,
  'host:desktop/frontend/src/components/FloatingPanelFrame.tsx': m41,
  'host:desktop/frontend/src/components/GitAddRemoteDialog.tsx': m42,
  'host:desktop/frontend/src/components/ImageViewer.tsx': m43,
  'host:desktop/frontend/src/components/InlineFiles.tsx': m44,
  'host:desktop/frontend/src/components/IntelligentUiData.tsx': m45,
  'host:desktop/frontend/src/components/Markdown.tsx': m46,
  'host:desktop/frontend/src/components/MarketPluginCards.tsx': m47,
  'host:desktop/frontend/src/components/MemoryLayers.tsx': m48,
  'host:desktop/frontend/src/components/ModelGroupList.tsx': m49,
  'host:desktop/frontend/src/components/ModelPill.tsx': m50,
  'host:desktop/frontend/src/components/ModelSelect.tsx': m51,
  'host:desktop/frontend/src/components/MuseView.tsx': m52,
  'host:desktop/frontend/src/components/OnboardingWizard.tsx': m53,
  'host:desktop/frontend/src/components/PluginLogo.tsx': m54,
  'host:desktop/frontend/src/components/ResetCardCeremony.tsx': m55,
  'host:desktop/frontend/src/components/RightPanel.tsx': m56,
  'host:desktop/frontend/src/components/SelectField.tsx': m57,
  'host:desktop/frontend/src/components/SidebarRow.tsx': m58,
  'host:desktop/frontend/src/components/SketchCard.tsx': m59,
  'host:desktop/frontend/src/components/TierBadge.tsx': m60,
  'host:desktop/frontend/src/components/UninstallDialog.tsx': m61,
  'host:desktop/frontend/src/components/WebCard.tsx': m62,
  'host:desktop/frontend/src/components/WidgetHost.tsx': m63,
  'host:desktop/frontend/src/components/WorkspaceFilePreview.tsx': m64,
  'host:desktop/frontend/src/components/agentInitial.ts': m65,
  'host:desktop/frontend/src/components/appRefs.tsx': m66,
  'host:desktop/frontend/src/components/approvalText.ts': m67,
  'host:desktop/frontend/src/components/builtinAgentDescriptions.ts': m68,
  'host:desktop/frontend/src/components/capsuleTabs.ts': m69,
  'host:desktop/frontend/src/components/chatDragRef.ts': m70,
  'host:desktop/frontend/src/components/chatbox/index.tsx': m71,
  'host:desktop/frontend/src/components/intelligentUiCommands.ts': m72,
  'host:desktop/frontend/src/components/phoneList.tsx': m73,
  'host:desktop/frontend/src/components/selectionBar/ViewSelectionBar.tsx': m74,
  'host:desktop/frontend/src/components/thinkingLabel.ts': m75,
  'host:desktop/frontend/src/components/wikiChat.ts': m76,
  'host:desktop/frontend/src/features/runtime.ts': m77,
  'host:desktop/frontend/src/format/repeat.ts': m78,
  'host:desktop/frontend/src/format/time.ts': m79,
  'host:desktop/frontend/src/hooks/useVoiceInput.ts': m80,
  'host:desktop/frontend/src/hoverTip.tsx': m81,
  'host:desktop/frontend/src/i18n.tsx': m82,
  'host:desktop/frontend/src/modelPickerPreferences.ts': m83,
  'host:desktop/frontend/src/recentViews.ts': m84,
  'host:desktop/frontend/src/sandbox/sandboxInstall.ts': m85,
  'host:desktop/frontend/src/services/accountQuota.ts': m86,
  'host:desktop/frontend/src/services/agentRunService.ts': m87,
  'host:desktop/frontend/src/services/backendService.ts': m88,
  'host:desktop/frontend/src/services/deviceMarks.ts': m89,
  'host:desktop/frontend/src/services/deviceStatus.ts': m90,
  'host:desktop/frontend/src/services/engine/health.ts': m91,
  'host:desktop/frontend/src/services/engine/messages.ts': m92,
  'host:desktop/frontend/src/services/engine/targetCaps.ts': m93,
  'host:desktop/frontend/src/services/engine/targets.ts': m94,
  'host:desktop/frontend/src/services/fileKinds.ts': m95,
  'host:desktop/frontend/src/services/harnessUpdates.ts': m96,
  'host:desktop/frontend/src/services/humanCollaboration.ts': m97,
  'host:desktop/frontend/src/services/intelligentCardCatalog.ts': m98,
  'host:desktop/frontend/src/services/localOnly.ts': m99,
  'host:desktop/frontend/src/services/mathNormalize.ts': m100,
  'host:desktop/frontend/src/services/platform.ts': m101,
  'host:desktop/frontend/src/services/realtimeCall.ts': m102,
  'host:desktop/frontend/src/services/realtimeModel.ts': m103,
  'host:desktop/frontend/src/services/recordJump.ts': m104,
  'host:desktop/frontend/src/services/runLocation.ts': m105,
  'host:desktop/frontend/src/services/runOnDevice.ts': m106,
  'host:desktop/frontend/src/services/selfUpdates.ts': m107,
  'host:desktop/frontend/src/services/ttsService.ts': m108,
  'host:desktop/frontend/src/services/uploads.ts': m109,
  'host:desktop/frontend/src/services/widgetClient.ts': m110,
  'host:desktop/frontend/src/services/widgetPlaces.ts': m111,
  'host:desktop/frontend/src/sessionNav.ts': m112,
  'host:desktop/frontend/src/sessionTitle.ts': m113,
  'host:desktop/frontend/src/stores/appStore.ts': m114,
  'host:desktop/frontend/src/stores/attentionStore.ts': m115,
  'host:desktop/frontend/src/stores/automationStore.ts': m116,
  'host:desktop/frontend/src/stores/channelsStore.ts': m117,
  'host:desktop/frontend/src/stores/childChatStore.ts': m118,
  'host:desktop/frontend/src/stores/codeStudioStore.ts': m119,
  'host:desktop/frontend/src/stores/deskPlan.ts': m120,
  'host:desktop/frontend/src/stores/deviceSessionsStore.ts': m121,
  'host:desktop/frontend/src/stores/inboxStore.ts': m122,
  'host:desktop/frontend/src/stores/notificationStore.ts': m123,
  'host:desktop/frontend/src/stores/notificationWiring.ts': m124,
  'host:desktop/frontend/src/stores/projectSettings.ts': m125,
  'host:desktop/frontend/src/stores/runLocationStore.ts': m126,
  'host:desktop/frontend/src/stores/runStats.ts': m127,
  'host:desktop/frontend/src/stores/summaryHost.ts': m128,
  'host:desktop/frontend/src/styles/sidebar2.css': {},
  'host:desktop/frontend/src/touch.ts': m130,
  'host:desktop/frontend/src/types.ts': m131,
  'host:desktop/frontend/src/views/ProjectGitRemotes.tsx': m132,
  'host:desktop/frontend/src/views/WsFileView.tsx': m133,
  'host:desktop/frontend/src/views/agentProfile.css': {},
  'host:desktop/frontend/src/views/agentProfileMessages.ts': m135,
  'host:desktop/frontend/src/views/agentProfileNav.ts': m136,
  'host:desktop/frontend/src/views/automation/lib.ts': m137,
  'host:desktop/frontend/src/views/coding/studioMessages.ts': m138,
  'host:desktop/frontend/src/views/coding/studioModel.ts': m139,
  'host:desktop/frontend/src/views/inbox/InboxBody.tsx': m140,
  'host:desktop/frontend/src/views/itemSelect.ts': m141,
  'host:desktop/frontend/src/views/streamingWrite.ts': m142,
  'host:desktop/frontend/src/views/tanguPageNav.ts': m143,
  'host:desktop/frontend/src/views/wsFileNav.ts': m144,
  'host:desktop/frontend/src/windowKind.ts': m145,
  'host:desktop/shared/amadeus/excalidraw/format.ts': m146,
  'host:desktop/shared/appRefs.ts': m147,
  'host:lcl/components/index.ts': m148,
  'host:lcl/engine/index.ts': m149,
  'react': m150,
  'react-dom': m151,
  'react/jsx-runtime': m152,
  'zustand': m153,
  'zustand/react/shallow': m154,
}
