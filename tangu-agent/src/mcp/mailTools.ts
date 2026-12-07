import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';
import type { NativeConnectorSession } from './oauth.js';
import { MailSignInRequired, refreshMail, type MailConnection } from './mailOAuth.js';

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
const OUTLOOK = 'https://graph.microsoft.com/v1.0/me/messages';
const MAX_RESULTS = 10;
const MAX_BODY = 20_000;
const ID = /^[a-zA-Z0-9_+=/-]{1,1024}$/;

const tools: Tool[] = [
  {
    name: 'search_mail',
    description: 'Search the connected mailbox for recent messages matching a query. Requires user approval to share matching subjects and senders with this conversation.',
    inputSchema: { type: 'object', properties: {
      query: { type: 'string', description: 'Search terms. Omit to list recent mail.', maxLength: 512 },
      limit: { type: 'integer', minimum: 1, maximum: MAX_RESULTS },
    }, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'read_mail',
    description: 'Read one message by its ID from this connector’s search results. Requires user approval to share the message body with this conversation.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', maxLength: 1024 } }, required: ['id'], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
];

interface GmailPart {
  filename?: string;
  headers?: Array<{ name: string; value: string }>;
  mimeType?: string;
  parts?: GmailPart[];
  body?: { data?: string };
}
interface GmailMessage {
  id: string;
  snippet?: string;
  payload?: GmailPart;
}
interface OutlookMessage {
  id: string;
  subject?: string;
  from?: { emailAddress?: { address?: string; name?: string } };
  receivedDateTime?: string;
  webLink?: string;
  body?: { contentType: string; content: string };
}

function gmailSummary(message: GmailMessage) {
  const header = (name: string) => message.payload?.headers?.find(h => h.name.toLowerCase() === name)?.value?.slice(0, 1024);
  return { id: message.id, subject: header('subject'), from: header('from'), received: header('date') };
}
function outlookSummary(message: OutlookMessage) {
  return {
    id: message.id, subject: message.subject?.slice(0, 1024), from: message.from?.emailAddress?.address,
    received: message.receivedDateTime, webUrl: message.webLink,
  };
}

function gmailBody(part: GmailPart | undefined, mime: string): string | undefined {
  if (!part || part.filename || part.mimeType === 'message/rfc822') return;
  if (part.mimeType === mime && part.body?.data) {
    // The API stores RFC 4648 base64url. Cap before decoding large inline messages.
    return Buffer.from(part.body.data.slice(0, 160_000), 'base64url').toString('utf8');
  }
  for (const child of part.parts ?? []) {
    const body = gmailBody(child, mime);
    if (body) return body;
  }
}

async function readJson<T>(response: Response): Promise<T> {
  const body = response.body;
  if (!body) throw new Error('Mail API returned no data.');
  const maxBytes = 8 * 1024 * 1024;
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error('The mail API response exceeded the preview size limit.');
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T;
}

function mailReader(connection: MailConnection, session: NativeConnectorSession, signal: AbortSignal) {
  return async <T>(endpoint: URL): Promise<T> => {
    const get = (token: string) => fetch(endpoint, {
      headers: {
        Authorization: `Bearer ${token}`,
        ...(connection.provider === 'outlook' ? { Prefer: 'outlook.body-content-type="text", IdType="ImmutableId"' } : {}),
      },
      redirect: 'error', signal,
    });
    const token = session.load()?.access_token;
    if (!token) throw new MailSignInRequired();
    let response = await get(token);
    if (response.status === 401) {
      await response.body?.cancel();
      await refreshMail(connection, session, token);
      const next = session.load()?.access_token;
      if (!next || next === token) throw new MailSignInRequired();
      response = await get(next);
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401) throw new MailSignInRequired();
      throw new Error(`The mail provider returned HTTP ${response.status}.`);
    }
    const data = await readJson<T>(response);
    if (!session.active()) throw new MailSignInRequired();
    return data;
  };
}

async function searchMail(connection: MailConnection, session: NativeConnectorSession, args: Record<string, unknown>, signal: AbortSignal) {
  const query = args.query ?? '';
  const limit = args.limit ?? 5;
  if (typeof query !== 'string' || query.length > 512 || typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MAX_RESULTS) {
    throw new Error('Enter a valid mail search and a result limit between 1 and 10.');
  }
  const get = mailReader(connection, session, signal);
  if (connection.provider === 'gmail') {
    const list = new URL(GMAIL);
    list.searchParams.set('maxResults', String(limit));
    if (query.trim()) list.searchParams.set('q', query.trim());
    const result = await get<{ messages?: Array<{ id: string }>; nextPageToken?: string }>(list);
    const messages = await Promise.all((result.messages ?? []).slice(0, limit).map(async ({ id }) => {
      const url = messageUrl(GMAIL, id);
      url.searchParams.set('format', 'metadata');
      for (const name of ['From', 'Subject', 'Date']) url.searchParams.append('metadataHeaders', name);
      return gmailSummary(await get<GmailMessage>(url));
    }));
    return { messages, hasMore: !!result.nextPageToken };
  }
  const url = new URL(OUTLOOK);
  url.searchParams.set('$top', String(limit));
  url.searchParams.set('$select', 'id,subject,from,receivedDateTime,webLink');
  if (query.trim()) url.searchParams.set('$search', `"${query.trim().replace(/["\\]/g, ' ')}"`);
  else url.searchParams.set('$orderby', 'receivedDateTime desc');
  const result = await get<{ value: OutlookMessage[]; '@odata.nextLink'?: string }>(url);
  return { messages: result.value.slice(0, limit).map(outlookSummary), hasMore: !!result['@odata.nextLink'] || result.value.length > limit };
}

function messageUrl(base: string, id: unknown): URL {
  if (typeof id !== 'string' || !ID.test(id)) throw new Error('Use a message ID returned by search_mail.');
  return new URL(`${base}/${encodeURIComponent(id)}`);
}

async function readMail(connection: MailConnection, session: NativeConnectorSession, args: Record<string, unknown>, signal: AbortSignal) {
  const get = mailReader(connection, session, signal);
  if (connection.provider === 'gmail') {
    const url = messageUrl(GMAIL, args.id);
    url.searchParams.set('format', 'full');
    const message = await get<GmailMessage>(url);
    let body = gmailBody(message.payload, 'text/plain');
    if (!body) {
      const html = gmailBody(message.payload, 'text/html');
      if (html) body = (await import('../tools/builtin/webFetch.js')).htmlToText(html);
    }
    const text = body || message.snippet || '';
    return { ...gmailSummary(message), body: text.slice(0, MAX_BODY), bodyTruncated: !body || text.length > MAX_BODY };
  }
  const url = messageUrl(OUTLOOK, args.id);
  url.searchParams.set('$select', 'id,subject,from,receivedDateTime,webLink,body');
  const message = await get<OutlookMessage>(url);
  const body = message.body?.content ?? '';
  const text = message.body?.contentType?.toLowerCase() === 'html'
    ? (await import('../tools/builtin/webFetch.js')).htmlToText(body)
    : body;
  return { ...outlookSummary(message), body: text.slice(0, MAX_BODY), bodyTruncated: text.length > MAX_BODY };
}

/** Use the existing tool bridge, result fencing and cancellation without opening a local port. */
export async function createMailTransport(connection: MailConnection, session: NativeConnectorSession, onSignInRequired: () => void): Promise<InMemoryTransport> {
  const [client, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new Server({ name: connection.provider, version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    try {
      const args = params.arguments ?? {};
      if (params.name !== 'search_mail' && params.name !== 'read_mail') throw new Error('Unknown mail tool.');
      const result = await (params.name === 'search_mail' ? searchMail : readMail)(connection, session, args, signal);
      if (!session.active()) throw new MailSignInRequired();
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    } catch (error) {
      if (error instanceof MailSignInRequired) onSignInRequired();
      // API errors can contain mail content or query strings. Only return errors generated above.
      const message = error instanceof MailSignInRequired ? error.message : 'Mail request failed. Check the query or try again.';
      return { isError: true, content: [{ type: 'text', text: message }] };
    }
  });
  await server.connect(serverTransport);
  return client;
}
