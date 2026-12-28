import type { IncomingMessage, ServerResponse } from 'node:http'

/** Body clients match on (plugins and the desktop app treat it as "the route is not there yet"). Keep it byte for byte. */
export const NO_ROUTE_BODY = '{"detail":"No active plugin route"}'

// No scripts or styles from anywhere: an empty href reloads this same address.
const NO_ROUTE_PAGE = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Forsion</title>' +
  '<p>暂时打不开这个页面，请稍后再试。<br>This page is not available right now. Please try again in a moment.</p>' +
  '<p><a href="">重新加载 / Reload</a></p>'

/** 404 for a path no active plugin serves (also every path while plugins reload). A browser opening the page
 *  gets something it can act on; every other caller keeps the JSON body. */
export function sendNoRoute(req: IncomingMessage, res: ServerResponse): void {
  if ((req.method === 'GET' || req.method === 'HEAD') && req.headers['sec-fetch-mode'] === 'navigate') {
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'", 'X-Content-Type-Options': 'nosniff' })
    res.end(req.method === 'HEAD' ? undefined : NO_ROUTE_PAGE)
    return
  }
  res.writeHead(404, { 'Content-Type': 'application/json' })
  res.end(NO_ROUTE_BODY)
}
