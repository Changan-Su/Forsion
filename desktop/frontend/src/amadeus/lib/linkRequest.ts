/** The editor stays usable without a workspace. Only a host that can render the target
 *  cancels this event. Otherwise the caller keeps its existing navigation / system fallback. */
export interface LinkRequest {
  inner: string
  src?: string
  attachment?: boolean
  newTab?: boolean
  split?: boolean
}
export function requestLink(detail: LinkRequest): boolean {
  return !window.dispatchEvent(new CustomEvent('amadeus:follow-link', { detail, cancelable: true }))
}
