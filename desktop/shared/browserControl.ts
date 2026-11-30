export interface BrowserControlEvent {
  id: string
  phase: 'open' | 'handoff' | 'resume'
}

export interface BrowserControlClient {
  onChange(cb: (event: BrowserControlEvent) => void): () => void
  attach(id: string, guestId: number): Promise<boolean>
  resume(id: string): Promise<boolean>
}

export const taskBrowserPartition = (id: string): string => 'forsion-browser-task-' + id
