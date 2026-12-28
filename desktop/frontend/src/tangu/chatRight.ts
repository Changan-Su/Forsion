type Request = 'desk' | 'aside'
type Receiver = (sessionId: string, request: Request) => boolean
const receivers = new Set<Receiver>()

export function registerChatRight(receive: Receiver): () => void {
  receivers.add(receive)
  return () => { receivers.delete(receive) }
}

// Only explicit user actions reveal a hidden panel, plus the one time per chat a mode opens the Desk for the chat's first work
// (views/chat2/modeDesk.ts). Agent updates and restored state never do.
export function requestChatRight(sessionId: string, request: Request): void {
  for (const receive of [...receivers]) if (receive(sessionId, request)) break
}
