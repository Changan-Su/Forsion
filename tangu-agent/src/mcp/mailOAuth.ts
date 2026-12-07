import { createHash, randomBytes } from 'node:crypto';
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { isMailClientId, isMailConnectorProvider, type MailConnectorProvider } from '../contracts/mcpConfig.js';
import type { McpServerConfig } from './config.js';
import { authFetch, loopbackRedirect, nativeConnectorSession, withOAuthCallback, type NativeConnectorSession } from './oauth.js';

const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const OUTLOOK_SCOPE = 'https://graph.microsoft.com/Mail.Read';
const AUTH = {
  gmail: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: GMAIL_SCOPE,
    granted: GMAIL_SCOPE,
    parameters: { access_type: 'offline', prompt: 'consent select_account' },
  },
  outlook: {
    authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: `offline_access ${OUTLOOK_SCOPE}`,
    granted: 'mail.read',
    parameters: { prompt: 'select_account' },
  },
};

export interface MailConnection {
  provider: MailConnectorProvider;
  clientId: string;
  key: string;
}

export function mailConnection(config: McpServerConfig): MailConnection | undefined {
  const { mail: provider, connector, oauth, url, command } = config;
  if (!isMailConnectorProvider(provider) || connector !== provider || url || command || !isMailClientId(provider, oauth?.clientId)) return;
  const clientId = oauth.clientId;
  return { provider, clientId, key: `mail:${provider}:${clientId}` };
}

export class MailSignInRequired extends Error {
  constructor() { super('Sign in again in Settings → Connectors.'); }
}

export function configuredGmailClientId(): string | undefined {
  const clientId = process.env.FORSION_GMAIL_DESKTOP_CLIENT_ID;
  if (process.env.FORSION_GMAIL_DESKTOP_CLIENT_SECRET && isMailClientId('gmail', clientId)) return clientId;
}

function gmailClientSecret(connection: MailConnection): string {
  const secret = process.env.FORSION_GMAIL_DESKTOP_CLIENT_SECRET;
  if (!secret || configuredGmailClientId() !== connection.clientId) {
    throw new Error('The Gmail desktop OAuth client is not configured for this build.');
  }
  return secret;
}

async function requestTokens(connection: MailConnection, params: Record<string, string>, previous: OAuthTokens | undefined, signal: AbortSignal): Promise<OAuthTokens> {
  const settings = AUTH[connection.provider];
  const body = new URLSearchParams({ client_id: connection.clientId, ...params });
  if (connection.provider === 'gmail') {
    body.set('client_secret', gmailClientSecret(connection));
  } else {
    body.set('scope', settings.scope);
  }
  const response = await authFetch(signal)(settings.token, { method: 'POST', body });
  const data = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    if (data?.error === 'invalid_grant') throw new MailSignInRequired();
    throw new Error(`Mail sign-in failed (HTTP ${response.status}).`);
  }
  const scope = typeof data?.scope === 'string' ? data.scope : previous?.scope;
  if (scope && !scope.toLowerCase().split(/\s+/).some(s => s === settings.granted.toLowerCase() || (connection.provider === 'outlook' && s === OUTLOOK_SCOPE.toLowerCase()))) {
    throw new Error('The required read-only mail permission was not granted.');
  }
  if (typeof data?.access_token !== 'string' || !data.access_token || String(data.token_type).toLowerCase() !== 'bearer') {
    throw new Error('The sign-in response did not contain a usable token.');
  }
  const refresh = typeof data.refresh_token === 'string' ? data.refresh_token : previous?.refresh_token;
  return { access_token: data.access_token, token_type: 'Bearer', ...(refresh ? { refresh_token: refresh } : {}), ...(scope ? { scope } : {}) };
}

export async function loginMail(connection: MailConnection, onUrl: (url: string) => void, signal: AbortSignal): Promise<void> {
  if (connection.provider === 'gmail') gmailClientSecret(connection);
  const session = nativeConnectorSession(connection.key);
  const settings = AUTH[connection.provider];
  const state = randomBytes(24).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const redirectUri = loopbackRedirect();
  const url = new URL(settings.authorize);
  url.search = new URLSearchParams({
    client_id: connection.clientId, redirect_uri: redirectUri, response_type: 'code', scope: settings.scope,
    state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    ...settings.parameters,
  }).toString();
  await withOAuthCallback(state, signal, async (callback, loginSignal) => {
    loginSignal.throwIfAborted();
    onUrl(url.href);
    const q = await callback;
    const code = q.get('code');
    if (!code || q.has('error')) throw new Error('Mail sign-in was not completed.');
    const tokens = await requestTokens(connection, {
      grant_type: 'authorization_code', redirect_uri: redirectUri, code, code_verifier: verifier,
    }, undefined, loginSignal);
    loginSignal.throwIfAborted();
    if (!session.save(tokens)) throw new MailSignInRequired();
  });
}

const refreshes = new Map<string, Promise<void>>();

/** One refresh per client, with a generation guard against an in-flight logout. */
export async function refreshMail(connection: MailConnection, session: NativeConnectorSession, rejected: string): Promise<void> {
  let refresh = refreshes.get(connection.key);
  if (!refresh) {
    const current = session.load();
    if (!current) throw new MailSignInRequired();
    if (current.access_token !== rejected) return;
    if (!current.refresh_token) {
      session.save(undefined, rejected);
      throw new MailSignInRequired();
    }
    refresh = requestTokens(connection, { grant_type: 'refresh_token', refresh_token: current.refresh_token }, current, AbortSignal.timeout(30_000))
      .then(tokens => {
        session.save(tokens, rejected);
      })
      .catch(error => {
        if (error instanceof MailSignInRequired && !session.save(undefined, rejected) && session.load()?.access_token) return;
        throw error;
      })
      .finally(() => refreshes.delete(connection.key));
    refreshes.set(connection.key, refresh);
  }
  await refresh;
}
