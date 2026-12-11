// Guard: git's exec path is set only inside the bundled-git wrapper script.
//
// The bundled git (dugite-native) needs GIT_EXEC_PATH / GIT_TEMPLATE_DIR to find its own git-core. If the engine
// or the main process put them in their global env, every git the user runs from Forsion's terminals and tools,
// including their own system git, inherits them and loads this version's git-core. The wrapper script generated
// by desktop/build/fetch-git.cjs sets them for its own process only.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { GENESIS, codeMentioning } from './repoScan.testutil'

const RULE = 'Never set GIT_EXEC_PATH or GIT_TEMPLATE_DIR in the engine or main-process environment: the user\'s own git would '
  + 'inherit them. They are set only inside the bundled-git wrapper script (WRAPPER in desktop/build/fetch-git.cjs); '
  + 'engine and main-process code must not name them at all.'
// Case-insensitive: environment names are case-insensitive on Windows.
const NAMES = /\bGIT_(?:EXEC_PATH|TEMPLATE_DIR)\b/i

describe('bundled git env stays inside the wrapper', () => {
  it('the engine and the main process never name GIT_EXEC_PATH / GIT_TEMPLATE_DIR', () => {
    const hits = codeMentioning(['tangu-agent/src', 'desktop/electron', 'desktop/shared'], NAMES).map((f) => f.rel)
    expect(hits, RULE).toEqual([])
  })

  it('the wrapper sets them for its own process and keeps CDPATH= on its cd', () => {
    const { WRAPPER } = createRequire(__filename)(join(GENESIS, 'desktop/build/fetch-git.cjs')) as { WRAPPER: string }
    // Line-anchored, so a commented-out (#) statement does not count.
    expect(WRAPPER).toMatch(/^export GIT_EXEC_PATH GIT_TEMPLATE_DIR$/m)
    // A relative call (./git) with CDPATH set makes `cd` print the directory into $d, and git fails to start.
    expect(WRAPPER, 'The bundled-git wrapper must keep `CDPATH= cd --` when resolving its own directory.').toMatch(/^d="\$\(CDPATH= cd -- /m)
  })
})
