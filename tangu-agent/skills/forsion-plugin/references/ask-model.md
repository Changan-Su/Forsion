# Ask the model of the conversation: `ctx.askModel` (2026-12-27+)

When a tool needs a model to look at a picture, read text or make a judgement, use `ctx.askModel` (2026-12-27+). Declare `capabilities.hostModel: true` on the tool, and during execution it can run one completion with the model of the current conversation: `await ctx.askModel({ instructions, text, images, thinking: 'low', maxTokens, onText, signal })` returns `{ text }`, and `onText` receives it as it is written. The plugin configures no model or key and never sees them; the cost belongs to the conversation, under the same quota and cost limit. The conversation history and the Agent's prompts are not included (the thinking level and fast mode are those of the conversation), so put everything needed in `instructions` and `text`; `text` cannot be empty. Images are JPEG, PNG or WebP base64 data URLs, at most 4 per request. The default limit is 60 requests per tool call. With [live input](live-input.md) open, each final read renews the 60 requests, up to 600 per tool call. When the tool returns or stops, unfinished requests stop and `askModel` expires. It throws `model_has_no_vision` (images sent to a model that cannot read them), `images_always_transcribed` (the user set image recognition to "always", so pictures never go to the conversation's model), `token_quota_exceeded`, `run_cost_limit`, or the provider's error. Treat streamed text as provisional. A refusal or cut-off reply rejects the request. Concurrent requests reserve estimated costs until settlement. Older engines don't have it, so check `ctx.askModel` first. Images go to the provider of the conversation's model; say so in your setting's help text.

One entry of the `tools` array that the plugin's provider returns:

```js
{
  name: 'read_receipt', definition,
  capabilities: { hostModel: true },
  execute: async (args, ctx) => {
    if (!ctx.askModel) return 'Error: this Forsion version cannot lend its model to a tool.'
    const { text } = await ctx.askModel({ instructions: 'Reply with the total only.', text: 'Read the total on this receipt.', images: [args.image], thinking: 'low' })
    return text
  },
}
```
