export interface CloudFormPart {
  name: string
  filename?: string
  bytes: Uint8Array
  type?: string
}

export interface CloudRelayReply {
  status: number
  json: unknown
  headers: Record<string, string>
  accountGeneration?: string
  error?: string
}

/** The subset used by the shared stream parser. The desktop relay owns reconnection. */
export interface CloudEventSource {
  onopen: (() => void) | null
  onerror: (() => void) | null
  addEventListener(type: string, listener: (event: MessageEvent) => void): void
  close(): void
}

export interface CloudTransport {
  fetch(method: string, path: string, init: { query?: Record<string, string>; json?: unknown; clientId?: string }): Promise<CloudRelayReply>
  upload(path: string, parts: CloudFormPart[], clientId: string): Promise<CloudRelayReply>
  assetUrl(vaultId: string, ref: string): Promise<{ url: string; expiresAt: number }>
  events(vaultId: string): CloudEventSource
}
