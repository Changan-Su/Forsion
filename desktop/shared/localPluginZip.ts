/** Only host-derived metadata crosses IPC. No model-supplied id, destination or approval. */
export type LocalZipInstall =
  | { ok: false; code: 'unsupported' | 'busy' | 'declined' | 'expired' | 'conflict' | 'invalid_package' | 'io_error' }
  | { ok: true; id: string; version: string; digest: string; reused: boolean; enginePlugins: string[]; hasAgents: boolean }
