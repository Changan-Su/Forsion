// Must precede the workspace stores. Both the locked Space and its storage keys
// are fixed when those modules load.
import { requestedWindowSpace, setWindowSpaceTarget } from '@lcl/engine/windowSpace'
import { resolveSpaceLanding } from './spaceLanding'

export const spaceWindowLanding = requestedWindowSpace ? resolveSpaceLanding(requestedWindowSpace) : null
if (spaceWindowLanding) setWindowSpaceTarget(spaceWindowLanding.id)
