export interface BrowserControlEvent {
  id: string
  owner: string
  origin: string
  title?: string
  phase: 'observed' | 'open' | 'handoff' | 'resume' | 'closed'
}

export interface BrowserControlClient {
  onChange(cb: (event: BrowserControlEvent) => void): () => void
  attach(id: string, guestId: number): Promise<boolean>
  take(id: string): Promise<boolean>
  resume(id: string): Promise<boolean>
}

export const taskBrowserPartition = (id: string): string => 'forsion-browser-task-' + id
