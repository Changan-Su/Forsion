import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { isMultiAccount } from '../../core/accountScope.js';
import { validateBrowserUrl } from '../../core/browserUrl.js';
import { forsionSharedDir } from '../../core/tanguHome.js';
import { fenceMcpText } from '../../mcp/toolBridge.js';
import { isPluginEnabledSync } from '../../plugins/settingsStore.js';
import { effectiveRemote } from '../../services/remoteOrigin.js';
import type { ToolProvider } from '../toolRegistry.js';
import type { ToolContext } from '../toolTypes.js';

const actions = ['open', 'observe', 'click', 'fill', 'handoff'];

function readBridge(): { url: URL; token: string } | null {
  try {
    const data = JSON.parse(readFileSync(path.join(forsionSharedDir(), 'desktop-bridge.json'), 'utf8'));
    if (data.browserControl !== true || typeof data.token !== 'string' || !data.token) return null;
    const url = new URL(data.url);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/mcp'
      || url.username || url.password || url.search || url.hash) return null;
    return { url, token: data.token };
  } catch { return null; }
}

const allowed = (ctx: ToolContext): boolean => !isMultiAccount() && ctx.localDesktopBrowser === true
  && !effectiveRemote(ctx) && !ctx.channelSession && !(ctx.subAgentDepth && ctx.subAgentDepth > 0)
  && isPluginEnabledSync('computer-use');

export const computerUseBrowserProvider: ToolProvider = {
  id: 'builtin:computer-use-browser',
  tools: () => [{
    name: 'computer_use_browser',
    mode: 'host',
    capabilities: { sideEffect: 'browser', concurrencyKey: 'builtin-browser', outputKind: 'data' },
    isEnabledFor: (profile, ctx) => !!profile.capabilities.hostExec && allowed(ctx) && !!readBridge(),
    definition: {
      type: 'function',
      function: {
        name: 'computer_use_browser',
        description: 'Operate an interactive site in a background Forsion desktop browser tab. Prefer this for checking live prices, applying a coupon, or working in a web form. Open the exact public product or article URL. Keep the returned tab for the cart, coupon, verification, and login. Click or fill using ref and state from the most recent observation. Click and fill return a fresh observation when possible. Use find to narrow long pages. This tool provides page text and controls. At sign-in, a challenge, or payment, hand off the same tab. After a handed_off response, report verified values, tell the user to select the Forsion tab marked Ready for you, and wait for them to click Return to assistant and ask you to continue. Never type credentials or perform payment. Opening and operating a tab do not raise Forsion or control the user’s Chrome.',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: actions },
            url: { type: 'string', description: 'Exact HTTP(S) URL for open.' },
            tab: { type: 'string', description: 'The task tab from your previous result.' },
            state: { type: 'string', description: 'Latest observation state for click/fill.' },
            ref: { type: 'string', description: 'Current control ref for click/fill.' },
            text: { type: 'string', description: 'Value to fill in a regular field, such as a coupon.' },
            find: { type: 'string', description: 'Optional text to filter the returned body and controls.' },
          },
          required: ['action'],
          additionalProperties: false,
        },
      },
    },
    execute: async (args, ctx) => {
      const bridge = allowed(ctx) && ctx.sessionId ? readBridge() : null;
      if (!bridge) return 'Error: Forsion built-in browser is unavailable to this run.';
      if (typeof args.action !== 'string' || !actions.includes(args.action)) return 'Error: Unknown browser operation.';
      const input: Record<string, string> = { owner: ctx.sessionId, action: args.action };
      for (const field of ['tab', 'state', 'ref', 'text', 'find']) {
        const value = args[field];
        if (typeof value === 'string') input[field] = value;
      }
      if (args.action === 'open') {
        try {
          const raw = new URL(String(args.url ?? ''));
          if (raw.username || raw.password) return 'Error: Browser URLs cannot contain credentials.';
          input.url = await validateBrowserUrl(raw.href);
        } catch { return 'Error: Open requires a valid public HTTP(S) URL.'; }
      }
      ctx.signal?.throwIfAborted();
      try {
        const {result,text}=await browserRequest(bridge,input,ctx.signal);
        return (result.isError ? 'Error: ' : '') + fenceMcpText('Forsion browser page', text, 32_000);
      } catch {
        ctx.signal?.throwIfAborted();
        return 'Error: Forsion browser did not confirm the action. Observe the same tab before retrying.';
      }
    },
  }],
};

async function browserRequest(bridge: NonNullable<ReturnType<typeof readBridge>>,input:Record<string,string>,signal?:AbortSignal) {
      const client = new Client({ name: 'tangu-browser', version: '1.0.0' });
      try {
        await client.connect(new StreamableHTTPClientTransport(bridge.url, {
          requestInit: { headers: { Authorization: `Bearer ${bridge.token}` }, signal: signal, redirect: 'error' },
        }));
        const result = await client.callTool({ name: 'computer_use_browser', arguments: input }, undefined,
          { timeout: 48_000, signal: signal });
        const text = Array.isArray(result.content) ? result.content.flatMap(part =>
          part.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('\n') : '';

        return {result,text};
      } finally { await client.close().catch(() => {}); }
}

// Separate owner-authorized research path. The model cannot choose a tab,
// send commands, navigate beyond a grant or reuse an interactive browser identity.
export async function observeResearchTab(url:string, signal:AbortSignal, granted:()=>boolean, agentSlug="" ) {
  if(isMultiAccount() || !isPluginEnabledSync('computer-use') || !granted())throw Error('Browser unavailable');
  const bridge=readBridge();
  if(!bridge || new URL(url).protocol!=='https:' || await validateBrowserUrl(url)!==url || !granted())throw Error('No grant');
  signal.throwIfAborted();
  const owner='research-'+randomUUID()+(agentSlug?'-'+agentSlug:'');
  const {result,text}=await browserRequest(bridge,{owner,action:'open',url},signal);
  if(result.isError || !granted())throw Error('Observation unavailable');
  const data=JSON.parse(text);
  if(data.status!=='ready' || data.origin!==new URL(url).origin || data.observedUrl!==url ||
    data.httpStatus!==200 || typeof data.text!=='string')throw Error('Not verified');
  return {title:String(data.title??'').slice(0,120),text:data.text};
}
