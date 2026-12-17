import type { CloudHost } from './cloudHost'
import {
  agentContentHooks, contentSyncOwnedStrict, contentSyncOwnership, contentSyncOwnershipV2, contentSyncRoots,
  CONTENT_MERGE_FAMILIES, CONTENT_SETTINGS_PARTITION, mergeSyncContent, MIRROR_RETIRE, recoverHumanRows,
  tanguEngineCaller, verifyHumanReleaseFence, withContentWriteLock, type ContentSyncOwnershipHost,
} from './contentSyncHost'
import { createLegacyCutoverHost, type LegacyCutoverEngine } from './legacyCutoverHost'
import { validLegacyCutoverTxId } from './legacyCutoverRoots'
import { readLegacyRetirementFacts, RETIREMENT_FACTS_UNREADABLE, type LegacyRetirementFactsInput } from './legacyRetirementFacts'
import { gateLegacyContentSync, type LegacyHumanGate } from './legacyHumanGate'
import { cloudVaultDir } from './amadeus/cloudPaths'
import {
  bumpSyncOwnershipHumanGeneration, foldLegacySyncOwnership, patchSyncOwnershipMirrorRetired, readConfig,
  readSyncOwnershipV2, writeSyncOwnershipV2,
} from './amadeus/settings'
import { syncVaultRoot } from './amadeus/vaultList'

export const CONTENT_LIBRARY_KINDS = ['human'] as const
/** New legacy cutover transactions stay off: the capability flag and the host refusal read the same value. */
const LEGACY_CUTOVER_ALLOW_NEW = false

interface Host extends ContentSyncOwnershipHost {
  gate: LegacyHumanGate
  workspaceDir(): string
  trash(path: string): Promise<void>
  cutoverEngine(): LegacyCutoverEngine
  cutoverConfigPaths?: LegacyRetirementFactsInput['configPaths']
}

/** Shared by desktop registration and the in-process migration test. */
export function createContentSyncHost(host: Host) {
  const { gate, dataDir, accountId, cutoverConfigPaths } = host
  const agentFiles = agentContentHooks(dataDir(), accountId)
  const cutover = createLegacyCutoverHost({
    call: tanguEngineCaller(host, () => host.cutoverEngine() === 'local'),
    allowNewTransactions: LEGACY_CUTOVER_ALLOW_NEW,
    engine: () => host.cutoverEngine(),
    releaseFence: (account, txId, commit) => verifyHumanReleaseFence(dataDir(), account, txId, commit),
  })
  return {
    ...gateLegacyContentSync(gate, readConfig, cfg =>
      contentSyncRoots(host.workspaceDir(), dataDir(), syncVaultRoot(cfg)), contentSyncOwnership(host)),
    ownership: contentSyncOwnershipV2({
      ...host,
      readV2: readSyncOwnershipV2,
      foldLegacyOwnership: foldLegacySyncOwnership,
      writeV2: writeSyncOwnershipV2,
      bumpHumanGeneration: bumpSyncOwnershipHumanGeneration,
      humanLocked: () => gate.blocked(),
      patchMirrorRetired: (account, patch, canCommit) => patchSyncOwnershipMirrorRetired(account, patch, canCommit, cloudVaultDir, contentSyncOwnedStrict),
      legacyOwned: contentSyncOwnedStrict,
      log: m => console.warn(m),
    }),
    merge: (path, ours, base, theirs) => mergeSyncContent(path, ours, base, theirs, dataDir()),
    mergeFamilies: CONTENT_MERGE_FAMILIES,
    libraryKinds: CONTENT_LIBRARY_KINDS,
    settingsPartition: CONTENT_SETTINGS_PARTITION,
    mirrorRetire: MIRROR_RETIRE,
    agentFiles,
    recoverRowsCapabilities: { expectSettingsIdentity: true },
    recoverRows: o => recoverHumanRows(dataDir, accountId, o),
    widgetPurgeIntents: () => agentFiles.widgetPurgeIntents(),
    retireLegacyHuman: o => gate.retire(o),
    withWriteLock: (path, commit) => withContentWriteLock(path, dataDir(), commit),
    trash: host.trash,
    legacyCutover: {
      protocol: 1,
      allowNewTransactions: LEGACY_CUTOVER_ALLOW_NEW,
      /** external = an external tangu-server owns the legacy engine: Extend does not begin (no offline handover yet). */
      get engine() { return cutover.engine() },
      reserve: cutover.reserve.bind(cutover),
      begin: cutover.begin.bind(cutover),
      pending: cutover.pending.bind(cutover),
      retirementFacts: cutoverConfigPaths && (async (txId: string, account: string) => {
        if (!validLegacyCutoverTxId(txId) || typeof account !== 'string' || !account || accountId() !== account) throw new Error(RETIREMENT_FACTS_UNREADABLE)
        const facts = await readLegacyRetirementFacts({ txId, accountId: account, workspaceDir: () => host.workspaceDir(), configPaths: cutoverConfigPaths })
        if (accountId() !== account) throw new Error(RETIREMENT_FACTS_UNREADABLE)
        return facts
      }),
      drain: cutover.drain.bind(cutover),
      commit: cutover.commit.bind(cutover),
      release: cutover.release.bind(cutover),
      read: cutover.read.bind(cutover),
      exitProof: cutover.exitProof.bind(cutover),
      revision: cutover.revision.bind(cutover),
    },
  } satisfies NonNullable<CloudHost['contentSync']>
}
