import { describe, expect, it } from 'vitest'
import { useApp } from '../../stores/appStore'
import './standalone' // 测试不走 activateTangu:自己装 Tangu 的 store 半身(界面热更新 3c)

// 核心插件化第 2a 步把 appStore 拆成宿主半边 + Tangu 半边(tangu/store/tanguSlice.ts),仍拼成同一个 useApp。
// 这张表是拆之前 main 上的完整键集合:拆分 / 往返搬家时悄悄丢了一个成员(或两边各写了一个同名的),这里第一个报红。
// 新增成员时把名字加进来;删成员要能说清是谁不再用它。
const EXPECTED = [
  'achievementsOpen', 'activeId', 'activeSpecial', 'activeWorkspaceKey', 'addCloudProject', 'addLocalWorkspace',
  'adoptSession', 'agentAvatars', 'agentDefs', 'answerInquiry', 'appendRefs', 'archiveSession', 'archivedSessions', 'attachSessionRuns',
  'authAsked', 'authInfo', 'boot', 'branchFromMessage', 'cfg', 'cfgLoaded', 'channelWorkspaces', 'clearDraftRefs',
  'clearJumpTarget', 'clearPendingChatQuote', 'clearSteerRestore', 'clearUnread', 'cloneGitProject', 'closeAchievements',
  'closeFeedback', 'closeMarket', 'closeSettings', 'cloudProjects', 'compact', 'compactingBySession',
  'configBySession', 'connMessage', 'connState', 'connect', 'connectOnce', 'continueRun', 'createInWorkspace', 'ctxInfoBySession',
  'decideApproval', 'defaultAgentSlug', 'defaultWorkspace', 'defaultWsDir', 'deleteSession', 'deskAct', 'deskAutoShow',
  'deskBySession', 'deskLiveClear', 'deskLiveSync', 'deskPresent', 'deskShowFile', 'deskShowMode', 'desktopConfig', 'desktopMode',
  'detailWsKey', 'discardFailed', 'dismissUpdate', 'draftRefs', 'editUserMessage', 'engineCaps', 'engineNoticesBySession', 'engines', 'ensureEngineCaps',
  'ensureHistoryDepth', 'ensureProjectSettings', 'ensureSoloSession', 'ensureTeamSession', 'failedBySession', 'feedbackDraft', 'feedbackOpen', 'filePreview',
  'focusDirs', 'focusModelId', 'groupVoting', 'handleAuthExpired', 'historyLoading', 'historyTail', 'homeDir', 'humanDeskAct', 'humanDeskBySession', 'hydrateTeamWork',
  'jumpTarget', 'llmRetryBySession', 'loadProjectIcon', 'loadSessionHistory', 'marketOpen', 'marketTarget',
  'mergeBackgroundSubChats', 'messagesBySession', 'modelsFailed', 'modelsResp', 'moveSessionToProject', 'newChatCfg', 'newChatModel',
  'newChatWs', 'newModeSession', 'newSession', 'onPluginInstalled', 'onboarding', 'onboardingUpdate', 'openAchievements',
  'openFeedback', 'openMarket', 'openSettings', 'openWorkspaceKeys', 'patchConfig', 'patchDesk', 'patchMessage',
  'patchSessionConfig', 'pendingChatQuote', 'pendingDraft', 'pendingShare', 'pluginModes', 'pollSession', 'projectIconUrls',
  'projectSettingsByPath', 'pushNotice', 'readTranscriptPage', 'reduceEvent', 'refreshAgents', 'refreshCloudProjects', 'refreshPluginModes', 'refreshSessions',
  'refreshSpecialEnabled', 'refreshTeams', 'refreshVoiceMode', 'regenerate', 'rememberProjectSettings',
  'removeAgent', 'removeWorkspace', 'renameSession', 'renameWorkspace', 'retry', 'retryFailed', 'rewindTo', 'rotateSoloSession',
  'runControlBySession', 'runStatsBySession', 'runningBySession', 'seedOnceBySession', 'selectNewChatAgent', 'selectSessionAgent', 'send',
  'sendNow', 'sessionMode', 'sessions', 'setActiveId', 'setActiveSpecial', 'setActiveWorkspaceKey',
  'setDefaultModel', 'setDeskSide', 'setDetailWsKey', 'setExecConfig', 'setFilePreview', 'setJumpTarget', 'setModelContextWindow',
  'setNewChatCfg', 'setNewChatModel', 'setNewChatWs', 'setOnboarding', 'setPendingChatQuote', 'setPendingDraft',
  'setPendingShare', 'setSeedOnce', 'setSessionEmoji', 'setSessionEngine', 'setSessionEngineModel',
  'setSessionFast', 'setSessionGroup', 'setSessionMaxIterations', 'setSessionMode', 'setSessionModel', 'setSessionNoChildSessions', 'setSessionPlanMode',
  'setSessionThinking', 'setTr', 'setUpdateAvailable', 'setVoiceMode', 'settingsNonce', 'settingsOpen',
  'settingsSkillKey', 'settingsTab', 'skillsList', 'specialEnabled', 'steerNow', 'steerPendingBySession',
  'steerRestoreBySession', 'steerSentBySession', 'stop', 'stoppingBySession', 'subChatsBySession', 'subscribeRun',
  'takePendingShare', 'teamAvatars', 'teamWorkBySession', 'teams', 'toast', 'toggleOpenWorkspace', 'tr',
  'truncateAndResend', 'uiRunCheckBySession', 'unread', 'updateAvailable', 'updateDismissed', 'usageBySession', 'voiceOnByAgent',
  'voiceRunParams', 'withdrawSteer', 'workspaces',
]

describe('useApp 的键集合', () => {
  it('宿主半边 + Tangu 半边拼起来与拆分前逐个相同', () => {
    expect(Object.keys(useApp.getState()).sort()).toEqual(EXPECTED)
  })
})
