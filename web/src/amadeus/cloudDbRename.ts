import { rebaseRewrittenLines } from '@amadeus-shared/propagateNoteRenames'
import { rewriteDbRefs, type DbRenamePlan } from '@amadeus-shared/db/rewriteDbRefs'
export { renameDbMetadata } from '@amadeus-shared/db/renameMetadata'

/** On a CAS retry, carry concurrent edits across the original line replacements.
 * A newly typed reference may mean a different file after the move. */
export function rewriteCloudDbPage(path: string, plan: DbRenamePlan): (raw: string) => string {
  let original: string[] | undefined
  let rewritten: string[]
  return (raw) => {
    if (!original) {
      const next = rewriteDbRefs(raw, path, plan)
      original = raw.split('\n')
      rewritten = next.split('\n')
      return next
    }
    return rebaseRewrittenLines(original, rewritten, raw)
  }
}
