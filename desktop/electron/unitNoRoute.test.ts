import { describe, expect, it } from 'vitest'
import { NO_ROUTE_BODY, sendNoRoute } from '../../unit/noRoute'

function call(method: string, headers: Record<string, string>) {
  const out: { status?: number; headers?: Record<string, string>; body?: string } = {}
  const res = { writeHead(status: number, h: Record<string, string>) { out.status = status; out.headers = h; return res }, end(body?: string) { out.body = body } }
  sendNoRoute({ method, headers } as never, res as never)
  return out
}

describe('sendNoRoute', () => {
  it('API callers keep the exact JSON body they match on', () => {
    const variants: Array<Record<string, string>> = [{}, { 'sec-fetch-mode': 'cors' }, { accept: 'text/html' }]
    for (const headers of variants) {
      const r = call('GET', headers)
      expect([r.status, r.headers?.['Content-Type'], r.body]).toEqual([404, 'application/json', NO_ROUTE_BODY])
    }
    expect(call('POST', { 'sec-fetch-mode': 'navigate' }).body).toBe(NO_ROUTE_BODY)
    expect(NO_ROUTE_BODY).toBe('{"detail":"No active plugin route"}')
  })

  it('a page navigation gets a page with a reload link instead of raw JSON, still 404, no scripts', () => {
    const r = call('GET', { 'sec-fetch-mode': 'navigate' })
    expect(r.status).toBe(404)
    expect(r.headers?.['Content-Type']).toMatch(/^text\/html/)
    expect(r.headers?.['Content-Security-Policy']).toContain("default-src 'none'")
    expect(r.body).toContain('<a href="">')
    expect(r.body).not.toContain('No active plugin route')
    expect(r.body).not.toMatch(/<script/i)
  })
})
