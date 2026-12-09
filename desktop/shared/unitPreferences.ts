/** One whitelist for desktop device projection, standalone Unit and account preferences. */
export const UNIT_PREFERENCE_KEYS = [
  'modelId', 'asrModelId', 'visionModelId', 'visionMode', 'backgroundModelId',
  'agentDeskEnabled', 'summaryOpenIn', 'ttsModelId', 'ttsVoice', 'ttsSpeed', 'ttsAutoSpeak', 'asrBackend',
  'lastApprovalMode', 'lastThinkingLevel', 'lastChatThinkingLevel',
  'notesAttachmentMode', 'notesAttachmentFolder', 'notesImportPreview', 'notesDailyFolder',
  'notesWikiIncludeFiles', 'notesUpgradeV4',
] as const
/** The most a Unit stores in one account write (preferences or one plugin's data), counted as the request body is sent:
 *  UTF-8 JSON. The Unit answers 413 with `limitBytes` above it; the page checks first so an oversized copy is never uploaded. */
export const UNIT_ACCOUNT_DATA_LIMIT_BYTES = 1024 * 1024
export function pickUnitPreferences(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(UNIT_PREFERENCE_KEYS.filter((key) => Object.hasOwn(input, key)).map((key) => [key, input[key]]))
}
