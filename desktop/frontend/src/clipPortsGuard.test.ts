// Guard: the Forsion Clip entrance ports are fixed.
//
// The Clip browser extension cannot be told where Forsion listens: it probes these four loopback ports
// (installed app first, then dev). Changing them, or swapping packaged and dev, disconnects every installed extension.
import { describe, expect, it } from 'vitest'
import { CLIP_ENTRANCE_PORTS } from '../../electron/unitWeb'
import { codeWithoutComments } from './repoScan.testutil'

const RULE = 'The Clip entrance ports are fixed (packaged 8791/8793, dev 8792/8794): the browser extension probes exactly these. Do not change them.'

describe('Clip entrance ports', () => {
  it('stay packaged 8791 / 8793 and dev 8792 / 8794', () => {
    expect(CLIP_ENTRANCE_PORTS, RULE).toEqual({ packaged: [8791, 8793], dev: [8792, 8794] })
  })

  it('the main process opens the packaged pair in the installed app and the dev pair otherwise', () => {
    const main = codeWithoutComments('desktop/electron/main.ts').replace(/\s+/g, ' ')
    expect(main, RULE).toContain('app.isPackaged ? CLIP_ENTRANCE_PORTS.packaged : CLIP_ENTRANCE_PORTS.dev')
  })
})
